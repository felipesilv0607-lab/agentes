#!/usr/bin/env node
/**
 * Verificador de escopo de escrita dos agentes do Agente.s.
 *
 * DETECTA, depois de uma tarefa, alterações fora do `writeScope` do agente e
 * alterações em arquivos de governança. NÃO IMPEDE a escrita: o sandbox do
 * Codex em modo workspace-write permite alterar qualquer arquivo do workspace.
 *
 * Fluxo (executado pelo Coordinator ou por um humano; a execução feita pelo
 * próprio agente verificado não vale como evidência):
 *   1. Antes da tarefa, com o repositório no commit-base revisado:
 *        node scripts/agent-scope-check.mjs snapshot --agent <id> --out <diretório novo fora do repositório>
 *      O diretório recebe snapshot.json e uma cópia confiável deste verificador.
 *      Registre os dois SHA-256 impressos fora do alcance do agente.
 *   2. Confira o SHA-256 da cópia (por exemplo, Get-FileHash) e execute a tarefa por
 *      meio dela, a partir da raiz do repositório:
 *        node <diretório do snapshot>/agent-scope-check.mjs run --agent <id> --snapshot <diretório do snapshot>/snapshot.json --sha256 <hash> -- <programa do agente> [argumentos]
 *      O `run` inicia o agente, CONFIRMA que ele e os processos que deixou terminaram e só
 *      então verifica. É o único caminho que devolve 0.
 *   3. Agente iniciado de outra forma: `check` com as mesmas opções. Ele aponta violações
 *      (saída 1), mas não tem como confirmar o encerramento: sem violações, a saída é 2.
 *
 * Garantias de projeto:
 * - O escopo vem do catálogo no commit-base, lido como DADO (análise estática do
 *   texto, sem executar TypeScript) e gravado no snapshot.
 * - O check não lê nada do commit-base: usa somente o snapshot e o disco.
 * - Todo o workspace é comparado por SHA-256 do conteúdo (rastreados, não
 *   rastreados e ignorados), sem depender do índice ou do cache de stat do Git.
 * - O estado sensível de `.git/` é comparado por leitura direta do disco ANTES de
 *   qualquer comando git; se mudou, nenhum comando git é executado.
 * - Os comandos git usados não aplicam filtros (sem diff do workspace) e rodam
 *   sem objetos de substituição e sem configuração global ou de sistema.
 * - O snapshot recusa um estado inicial não confiável: configuração Git
 *   executável, hooks ativos, worktrees, submódulos, alternates, grafts e
 *   arquivos de governança divergentes do commit-base.
 * - `.git/` e o workspace são lidos de novo ao final; mudança no meio da
 *   verificação (processo concorrente) descarta o resultado (saída 2).
 *
 * - Cada arquivo é aberto sem seguir links, conferido e lido pelo MESMO descritor
 *   (`readStable`); troca, crescimento ou remoção durante a leitura descarta o resultado.
 *
 * Saída: 0 = agente encerrado e sem violações; 1 = violações; 2 = erro, encerramento
 * não confirmado ou resultado ambíguo (falha fechada).
 *
 * Exclusões técnicas (lista exata em EXCLUDED_DIRS e EXCLUDED_FILES):
 * node_modules na raiz, em apps/dashboard e em apps/runtime, apps/dashboard/dist e
 * apps/dashboard/tsconfig.tsbuildinfo. Um link simbólico ou junction nesses
 * caminhos ainda é detectado.
 * Depois de tarefas de agentes, reinstale dependências com `npm ci` antes de
 * executar build ou testes. Limitações completas no README.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const EXIT_OK = 0;
export const EXIT_VIOLATION = 1;
export const EXIT_ERROR = 2;
/**
 * RESERVADO (ADR 0005, G4, decisão humana de 2026-12-17): alteração em caminho
 * restrito com concessão válida, registrada e CONSUMIDA, que ainda exige revisão
 * de segurança humana. Nenhum caminho o produz enquanto a concessão por tarefa
 * (ADR 0004, A4) não existir: hoje toda alteração em caminho restrito é violação
 * (`EXIT_VIOLATION`) e um snapshot com o campo `grants` é recusado.
 */
export const EXIT_GRANTED_REVIEW = 3;
export const SNAPSHOT_VERSION = 3;

export const CATALOG_PATH = "apps/dashboard/src/data/agentCatalog.ts";
export const CHECKER_PATH = "scripts/agent-scope-check.mjs";
/** Fonte única das listas de governança (ADR 0005, P1); lida do commit-base como dado. */
export const GOVERNANCE_FILE = "packages/agent-catalog/src/governance.ts";
export const SNAPSHOT_FILE = "snapshot.json";
export const CHECKER_COPY_FILE = "agent-scope-check.mjs";

/**
 * PISO fixo de arquivos de governança: vale mesmo que a lista do commit-base seja
 * esvaziada. A lista efetiva é este piso unido a `governance` de GOVERNANCE_FILE
 * no commit-base (gravada no snapshot).
 */
export const PROTECTED_PATHS = [
  "**/AGENTS.md",
  "**/AGENTS.override.md",
  "standards/**",
  "apps/dashboard/src/data/agentCatalog.ts",
  "apps/dashboard/src/types/agent.ts",
  "scripts/agent-catalog.test.mjs",
  "scripts/agent-scope-check.mjs",
  "scripts/agent-scope-check.test.mjs",
  "scripts/security-baseline.test.mjs",
  ".codex/**",
  GOVERNANCE_FILE,
];

/** Remove espaços em branco fora de strings JSON (para comparação canônica). */
function stripJsonWhitespace(json) {
  let out = "";
  let inString = false;
  for (let i = 0; i < json.length; i += 1) {
    const ch = json[i];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += json[i + 1] ?? "";
        i += 1;
      } else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (!/\s/.test(ch)) out += ch;
  }
  return out;
}

/**
 * Lê as listas do bloco JSON de GOVERNANCE_FILE (texto do commit-base), sem
 * executar TypeScript. Formato estrito; qualquer desvio é erro (falha fechada).
 */
export function parseGovernanceSource(source) {
  const text = String(source).replace(/\r\n/g, "\n");
  const begin = "// governance-json:begin\nconst DATA = ";
  const end = ";\n// governance-json:end";
  const start = text.indexOf(begin);
  const stop = text.indexOf(end);
  if (start < 0 || stop < start || text.indexOf(begin, start + 1) >= 0 || text.indexOf(end, stop + 1) >= 0) {
    throw new ScopeCheckError(`${GOVERNANCE_FILE}: marcadores governance-json ausentes ou duplicados`);
  }
  const block = text.slice(start + begin.length, stop);
  let data;
  try {
    data = JSON.parse(block);
  } catch {
    throw new ScopeCheckError(`${GOVERNANCE_FILE}: bloco governance-json não é JSON estrito`);
  }
  // Chave repetida (vale a última no JSON.parse) engana a revisão humana: o texto
  // sem espaços fora de strings precisa ser idêntico à reserialização.
  if (stripJsonWhitespace(block) !== JSON.stringify(data)) {
    throw new ScopeCheckError(`${GOVERNANCE_FILE}: bloco governance-json com chave repetida ou formato não canônico`);
  }
  const keys = ["schemaVersion", "governance", "restrictedWrite", "readDeny"];
  if (data === null || typeof data !== "object" || Array.isArray(data) || JSON.stringify(Object.keys(data).sort()) !== JSON.stringify([...keys].sort())) {
    throw new ScopeCheckError(`${GOVERNANCE_FILE}: chaves inesperadas`);
  }
  if (data.schemaVersion !== 1) throw new ScopeCheckError(`${GOVERNANCE_FILE}: schemaVersion não suportada`);
  for (const key of keys.slice(1)) {
    const list = data[key];
    if (!Array.isArray(list) || list.length === 0 || list.some((glob) => typeof glob !== "string" || glob.length === 0 || glob.startsWith("!") || /[\0-\x1f\\]/.test(glob))) {
      throw new ScopeCheckError(`${GOVERNANCE_FILE}: lista ${key} inválida`);
    }
  }
  return { governance: data.governance, restrictedWrite: data.restrictedWrite, readDeny: data.readDeny };
}

/** Lista efetiva de caminhos protegidos: piso fixo ∪ governança do commit-base. */
export const effectiveProtectedPaths = (governance) => [...new Set([...PROTECTED_PATHS, ...governance])];
/** Piso fixo de caminhos restritos (G4): vale mesmo que a lista do commit-base o omita. */
export const RESTRICTED_FLOOR = [".github/**"];
export const effectiveRestrictedPaths = (restricted) => [...new Set([...RESTRICTED_FLOOR, ...restricted])];

/** Diretórios recriáveis não inventariados (somente nestes caminhos exatos). */
// apps/runtime/node_modules: instalado pelo CI (`npm ci --ignore-scripts`); sem ele na lista, a governança
// `**/node_modules/**` recusaria todo snapshot num checkout com as dependências do runtime.
export const EXCLUDED_DIRS = ["node_modules", "apps/dashboard/node_modules", "apps/runtime/node_modules", "apps/dashboard/dist"];
/** Arquivos de build recriáveis não inventariados (somente estes caminhos exatos). */
export const EXCLUDED_FILES = ["apps/dashboard/tsconfig.tsbuildinfo"];
export const TECHNICAL_EXCLUSIONS = [...EXCLUDED_DIRS.map((dir) => `${dir}/**`), ...EXCLUDED_FILES];

/** Arquivos de `.git/` que podem ocultar alterações, alterar o histórico ou executar código. */
export const GIT_STATE_FILES = ["config", "config.worktree", "commondir", "objects/info/alternates", "objects/info/http-alternates", "shallow"];
/** Diretórios de `.git/` comparados recursivamente (sem seguir links). */
export const GIT_STATE_DIRS = ["hooks", "info", "worktrees", "modules"];

/**
 * Chaves da configuração local que executam programas, redirecionam o repositório
 * ou incluem outra configuração. Presentes no início, o snapshot é recusado.
 */
export const DANGEROUS_CONFIG_KEYS = [
  /^core\.(fsmonitor|hookspath|sshcommand|pager|editor|askpass|gitproxy|worktree|attributesfile|alternaterefscommand)$/,
  /^(include|includeif)\./,
  /^filter\./,
  /^diff\.external$/,
  /^diff\..+\.(textconv|command)$/,
  /^merge\..+\.driver$/,
  /^pager\./,
  /^alias\./,
  /^credential(\..+)?\.helper$/,
  /^gpg\.(.+\.)?program$/,
  /^sequence\.editor$/,
  /^uploadpack\.packobjectshook$/,
  /^remote\..+\.(uploadpack|receivepack|vcs)$/,
  /^protocol\..*allow$/,
  /^extensions\.worktreeconfig$/,
];
/** Valores de core.fsmonitor que desligam o recurso (aceitos). */
const FSMONITOR_OFF = new Set(["", "false", "no", "off", "0"]);
/** Arquivos de `.git/` que não podem existir no início (objetos ou histórico de fora, config por worktree). */
export const UNTRUSTED_GIT_FILES = ["objects/info/alternates", "objects/info/http-alternates", "info/grafts", "config.worktree", "commondir"];

/** Configurações forçadas em toda chamada ao git. */
const GIT_SAFETY_CONFIG = ["core.quotepath=false", "core.fsmonitor=false", "core.untrackedCache=false", "core.ignoreStat=false"];

export class ScopeCheckError extends Error {}

/** Nome que o Git (no Windows, inclusive variantes NTFS e nome curto 8.3) trata como diretório .git. */
export const isGitDirName = (name) => /^\.git[. ]*$/i.test(name) || /^git~\d+$/i.test(name);

// ---------------------------------------------------------------------------
// Utilidades puras
// ---------------------------------------------------------------------------

/** Converte um glob em expressão regular ancorada (`**` = qualquer subcaminho; `*` = trecho sem `/`). */
export function globToRegExp(glob, { ignoreCase = false } = {}) {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      const atStart = i === 0 || glob[i - 1] === "/";
      if (atStart && glob[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
      } else {
        source += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      source += "[^/]*";
    } else {
      source += ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`, ignoreCase ? "i" : "");
}

/**
 * Separa um writeScope em padrões permitidos e exclusões (`!glob`).
 * RV-A-L4: exclusões ignoram sempre maiúsculas/minúsculas (lado restritivo);
 * mesma semântica do Permission Engine (apps/runtime/src/permissions/paths.ts).
 */
export function compileScope(writeScope, { ignoreCase = false } = {}) {
  const allow = [];
  const deny = [];
  for (const entry of writeScope) {
    if (entry.startsWith("!")) deny.push(globToRegExp(entry.slice(1), { ignoreCase: true }));
    else allow.push(globToRegExp(entry, { ignoreCase }));
  }
  return (repoPath) => allow.some((re) => re.test(repoPath)) && !deny.some((re) => re.test(repoPath));
}

/** Retorna o motivo pelo qual o caminho é inseguro, ou null se for válido. */
export function unsafePathReason(repoPath) {
  if (typeof repoPath !== "string" || repoPath.length === 0) return "caminho vazio";
  if (repoPath.endsWith("/")) {
    return "diretório não verificável (repositório Git aninhado, worktree ou submódulo); o conteúdo do .git interno não é inspecionado";
  }
  if (/[\u0000-\u001f\u007f]/.test(repoPath)) return "caminho com caractere de controle";
  if (repoPath.split("/").some(isGitDirName)) return "caminho dentro de um diretório .git (metadados Git; inclui variantes de maiúsculas/minúsculas)";
  if (repoPath.includes("\\")) return "caminho com barra invertida";
  if (repoPath.startsWith("/") || /^[A-Za-z]:/.test(repoPath)) return "caminho absoluto";
  const segments = repoPath.split("/");
  if (segments.some((segment) => segment === "..")) return "path traversal (..)";
  if (segments.some((segment) => segment === "" || segment === ".")) return "segmento de caminho vazio ou '.'";
  // 2026-12-23 (auditoria adversarial, achado 2, Média): as regras abaixo replicam as do motor
  // (`apps/runtime/src/permissions/paths.ts`). Sem elas, `docs/ARCHIT~1/x.md` (nome curto 8.3 de
  // `docs/architecture`) passava no verificador, e `git reset --hard` sobrescrevia o arquivo
  // governado no Windows. Equivalência conferida em `scripts/governance.test.mjs`.
  if (repoPath.length > 1024) return "caminho longo demais";
  if (/[\uD800-\uDFFF]/u.test(repoPath)) return "caminho com surrogate UTF-16 isolado";
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|[^\P{Zs} ]/u.test(repoPath)) return "caminho com caractere invisível de formatação (bidi/Cf)";
  if (/[*?<>|"]/.test(repoPath)) return "caminho com curinga ou caractere reservado do Windows";
  if (repoPath.includes(":")) return "caminho com ':' (fluxo alternativo ou unidade)";
  for (const segment of segments) {
    if (segment.startsWith("-")) return "segmento iniciado por '-'";
    if (/[. ]$/.test(segment)) return "segmento terminado em ponto ou espaço (alias no Windows)";
    if (/~\d/.test(segment)) return "nome curto do Windows (~N)";
    if (WINDOWS_RESERVED.test(segment)) return "nome de dispositivo reservado do Windows";
  }
  return null;
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;

/** Interpreta `git diff --name-status -z`. Falha diante de qualquer formato inesperado. */
export function parseNameStatusZ(output, source) {
  const tokens = output.split("\0");
  if (tokens[tokens.length - 1] === "") tokens.pop();
  const changes = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i++];
    if (/^[RC]\d{0,3}$/.test(status)) {
      const from = tokens[i++];
      const to = tokens[i++];
      if (from === undefined || to === undefined) throw new ScopeCheckError(`saída do git truncada após ${status}`);
      changes.push({ status: status[0], path: from, source, role: "origem" });
      changes.push({ status: status[0], path: to, source, role: "destino" });
    } else if (/^[AMDTU]$/.test(status)) {
      const file = tokens[i++];
      if (file === undefined) throw new ScopeCheckError(`saída do git truncada após ${status}`);
      changes.push({ status, path: file, source });
    } else {
      throw new ScopeCheckError(`status desconhecido na saída do git: ${JSON.stringify(status)}`);
    }
  }
  return changes;
}

/**
 * Lê id, accessMode e writeScope de cada agente do texto do catálogo, SEM executar
 * o TypeScript. Aceita somente literais simples; qualquer outra forma é erro.
 */
export function parseCatalogWriteScopes(source) {
  const text = source.replace(/\r\n/g, "\n");
  if (!/^export const agentCatalog = \[$/m.test(text)) throw new ScopeCheckError("catálogo sem a declaração esperada 'export const agentCatalog = ['");
  const idMatches = [...text.matchAll(/^ {4}id: "([a-z0-9-]+)",$/gm)];
  if (idMatches.length === 0) throw new ScopeCheckError("catálogo sem agentes reconhecíveis");
  const agents = {};
  idMatches.forEach((match, index) => {
    const id = match[1];
    const segment = text.slice(match.index, idMatches[index + 1]?.index ?? text.length);
    const modes = [...segment.matchAll(/^ {4}accessMode: "([a-z-]+)",$/gm)];
    const scopes = [...segment.matchAll(/^ {4}writeScope: \[([^\]]*)\],$/gm)];
    if (modes.length !== 1 || scopes.length !== 1) throw new ScopeCheckError(`catálogo: accessMode/writeScope ausente, duplicado ou fora do formato literal em ${id}`);
    const body = scopes[0][1];
    const entries = [...body.matchAll(/"([^"\\\n]*)"/g)].map((m) => m[1]);
    if (body.replace(/"([^"\\\n]*)"/g, "").replace(/[\s,]/g, "") !== "") throw new ScopeCheckError(`catálogo: writeScope de ${id} não é uma lista literal de strings`);
    if (Object.hasOwn(agents, id)) throw new ScopeCheckError(`catálogo: agente duplicado ${id}`);
    agents[id] = { accessMode: modes[0][1], writeScope: entries };
  });
  return agents;
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const normalizeEol = (text) => text.replace(/\r\n/g, "\n");

/** Maior arquivo que o verificador lê; acima disso o resultado é recusado (nunca ignorado). */
export const MAX_FILE_BYTES = 256 * 1024 * 1024;

const isAbsent = (error) => error.code === "ENOENT" || error.code === "ENOTDIR";
const changedWhileReading = (absPath) => new ScopeCheckError(`alteração durante a verificação (processo concorrente?); resultado descartado: ${absPath}`);
/** Identidade e versão de um arquivo. O ctime não volta atrás por `utimes`: denuncia "trocou e destrocou". */
const versionOf = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(":");
const sameEntry = (a, b) => a.dev === b.dev && a.ino === b.ino;

/** `lstat` que distingue "não existe" (null) de qualquer outro erro (falha fechada). */
function lstatOrNull(absPath) {
  try {
    return lstatSync(absPath, { bigint: true });
  } catch (error) {
    if (isAbsent(error)) return null;
    throw new ScopeCheckError(`não foi possível examinar ${absPath} (${error.code})`);
  }
}

/**
 * Leitura segura de UM arquivo comum, única em todo o verificador (CodeQL 6 e 7, 2026-12-28).
 * `before` é o `lstat` que o classificou. Abre sem seguir link (O_NOFOLLOW) e sem bloquear em FIFO
 * (O_NONBLOCK), confere pelo descritor que é o mesmo arquivo comum, lê dele e confere de novo o
 * descritor e o nome. Qualquer diferença lança `ScopeCheckError`.
 *
 * Windows: O_NOFOLLOW e O_NONBLOCK não existem. Um link plantado no intervalo chega a ser aberto,
 * mas a identidade difere e nada do conteúdo é usado.
 */
export function readStable(absPath, before, { maxBytes = MAX_FILE_BYTES, content = false } = {}) {
  if (before.ino === 0n) throw new ScopeCheckError(`sistema de arquivos sem identidade de arquivo: ${absPath}`);
  if (before.size > BigInt(maxBytes)) throw new ScopeCheckError(`arquivo grande demais para verificar: ${absPath}`);
  let fd;
  try {
    fd = openSync(absPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (isAbsent(error) || error.code === "ELOOP" || error.code === "ENXIO" || error.code === "EISDIR") throw changedWhileReading(absPath);
    throw new ScopeCheckError(`não foi possível ler ${absPath} (${error.code})`);
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || versionOf(opened) !== versionOf(before)) throw changedWhileReading(absPath);
    const hash = createHash("sha256");
    const chunks = [];
    const buffer = Buffer.alloc(64 * 1024);
    let total = 0n;
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      total += BigInt(read);
      if (total > opened.size) throw changedWhileReading(absPath);
      const chunk = buffer.subarray(0, read);
      hash.update(chunk);
      if (content) chunks.push(Buffer.from(chunk));
    }
    const named = lstatOrNull(absPath);
    if (total !== opened.size || versionOf(fstatSync(fd, { bigint: true })) !== versionOf(opened) || named === null || versionOf(named) !== versionOf(opened)) {
      throw changedWhileReading(absPath);
    }
    return { sha256: hash.digest("hex"), content: content ? Buffer.concat(chunks) : null };
  } finally {
    closeSync(fd);
  }
}

/**
 * Descreve um caminho, sem seguir links: `kind` = "ausente", "link:<alvo>", "diretorio", "especial",
 * "sha256:<hash>" ou "hardlink:<vínculos>:<hash>" (o mesmo conteúdo é gravável por outro nome).
 */
function inspect(absPath) {
  const stat = lstatOrNull(absPath);
  if (stat === null) return { kind: "ausente", stat };
  if (stat.isSymbolicLink()) {
    let target;
    try {
      target = readlinkSync(absPath);
    } catch {
      throw changedWhileReading(absPath);
    }
    return { kind: `link:${target}`, stat };
  }
  if (stat.isDirectory()) return { kind: "diretorio", stat };
  if (!stat.isFile()) return { kind: "especial", stat };
  const digest = readStable(absPath, stat).sha256;
  return { kind: stat.nlink === 1n ? `sha256:${digest}` : `hardlink:${stat.nlink}:${digest}`, stat };
}

/** Impressão digital de um caminho no disco (ver `inspect`). `versions` recebe a versão de cada arquivo. */
export function fingerprint(absPath, versions = null) {
  const { kind, stat } = inspect(absPath);
  if (versions && stat && !stat.isDirectory()) versions[absPath] = versionOf(stat);
  return kind;
}

/** Percorre os nomes de um diretório real, conferindo que ele não foi trocado (por exemplo, por uma junction) no meio. */
function forEachEntry(absDir, visit) {
  const before = lstatOrNull(absDir);
  if (before === null || !before.isDirectory()) throw changedWhileReading(absDir);
  let names;
  try {
    names = readdirSync(absDir).sort();
  } catch (error) {
    if (isAbsent(error)) throw changedWhileReading(absDir);
    throw new ScopeCheckError(`não foi possível listar ${absDir} (${error.code})`);
  }
  for (const name of names) visit(name);
  const after = lstatOrNull(absDir);
  if (after === null || !after.isDirectory() || !sameEntry(before, after)) throw changedWhileReading(absDir);
}

/** Retorna o primeiro segmento (arquivo ou diretório pai) que é link simbólico ou junction, ou null. */
export function symlinkSegment(root, repoPath) {
  const segments = repoPath.replace(/\/$/, "").split("/");
  for (let i = 1; i <= segments.length; i++) {
    const partial = segments.slice(0, i).join("/");
    try {
      if (lstatSync(path.join(root, partial)).isSymbolicLink()) return partial;
    } catch {
      return null; // segmento inexistente (exclusão): nada a seguir
    }
  }
  return null;
}

/**
 * Inventário do workspace por leitura direta do disco, sem seguir links:
 * arquivo -> "sha256:<hash>" (ou "hardlink:…"), link/junction -> "link:<alvo>", repositório Git
 * aninhado -> chave "<dir>/" com "repositorio-aninhado". Ignora somente o `.git`
 * da raiz e as exclusões técnicas exatas (que ainda são registradas se forem links).
 */
export function scanWorkspace(root, versions = null) {
  const entries = {};
  const walk = (relDir) => {
    const absDir = relDir ? path.join(root, relDir) : root;
    forEachEntry(absDir, (name) => {
      const rel = relDir ? `${relDir}/${name}` : name;
      if (!relDir && name.toLowerCase() === ".git") return;
      const abs = path.join(absDir, name);
      const stat = lstatOrNull(abs);
      if (stat === null) throw changedWhileReading(abs);
      if (!stat.isSymbolicLink()) {
        if (stat.isDirectory() && EXCLUDED_DIRS.includes(rel)) return;
        if (isGitDirName(name)) {
          entries[`${relDir}/`] = "repositorio-aninhado"; // diretório ou arquivo .git (worktree ou submódulo)
          return;
        }
        if (stat.isFile() && EXCLUDED_FILES.includes(rel)) return;
      }
      const kind = fingerprint(abs, versions);
      if (kind === "ausente") throw changedWhileReading(abs);
      if (kind === "diretorio") walk(rel);
      else entries[rel] = kind;
    });
  };
  walk("");
  return entries;
}

/** Estado sensível de `.git/`, lido diretamente do disco (sem executar git, sem seguir links). */
export function readGitStateFs(root, versions = null) {
  const gitDir = path.join(root, ".git");
  const state = {};
  for (const name of GIT_STATE_FILES) state[name] = fingerprint(path.join(gitDir, name), versions);
  const walk = (rel) => {
    const kind = fingerprint(path.join(gitDir, rel), versions);
    state[rel] = kind;
    if (kind === "diretorio") forEachEntry(path.join(gitDir, rel), (name) => walk(`${rel}/${name}`));
  };
  for (const dirName of GIT_STATE_DIRS) walk(dirName);
  return state;
}

// ---------------------------------------------------------------------------
// Git (somente comandos de baixo nível que não executam filtros)
// ---------------------------------------------------------------------------

/** Ambiente neutralizado: sem variáveis GIT_* herdadas, sem config global/sistema, sem replace. */
export function gitEnv(root) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^GIT_/i.test(key)) env[key] = value;
  Object.assign(env, {
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
  });
  if (root) Object.assign(env, { GIT_DIR: path.join(root, ".git"), GIT_WORK_TREE: root });
  return env;
}

function git(cwd, args, { root, allowFailure = false } = {}) {
  const configArgs = GIT_SAFETY_CONFIG.flatMap((entry) => ["-c", entry]);
  try {
    return execFileSync("git", [...configArgs, ...args], {
      cwd,
      env: gitEnv(root),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (error) {
    if (allowFailure) return null;
    const detail = (error.stderr || error.message || "").toString().trim().split("\n")[0];
    throw new ScopeCheckError(`falha ao executar git ${args.join(" ")}: ${detail}`);
  }
}

function assertPlainGitDir(root) {
  if (fingerprint(path.join(root, ".git")) !== "diretorio") {
    throw new ScopeCheckError(".git da raiz não é um diretório comum (link, arquivo ou ausente); não suportado");
  }
}

/** Caminhos com skip-worktree (S) ou assume-unchanged (letra minúscula) no índice. */
export function hiddenIndexEntries(root) {
  return git(root, ["ls-files", "-v", "-z"], { root })
    .split("\0")
    .filter(Boolean)
    .filter((entry) => /^[a-zS]/.test(entry))
    .map((entry) => ({ flag: entry[0], path: entry.slice(2) }));
}

function readRefs(root) {
  const refs = {};
  for (const line of git(root, ["for-each-ref", "--format=%(objectname) %(refname)"], { root }).split("\n").filter(Boolean)) {
    const space = line.indexOf(" ");
    refs[line.slice(space + 1)] = line.slice(0, space);
  }
  refs.HEAD = git(root, ["rev-parse", "--verify", "HEAD^{commit}"], { root }).trim();
  refs["HEAD (ramo)"] = (git(root, ["symbolic-ref", "-q", "HEAD"], { root, allowFailure: true }) ?? "detached").trim();
  return refs;
}

/** Entradas do índice: caminho -> "modo blob estágio" (sem consultar o workspace). */
function readIndex(root) {
  const index = {};
  for (const entry of git(root, ["ls-files", "-s", "-z"], { root }).split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const file = entry.slice(tab + 1);
    index[file] = index[file] ? `${index[file]}|${entry.slice(0, tab)}` : entry.slice(0, tab);
  }
  return index;
}

const blobAt = (root, commit, file) => git(root, ["cat-file", "blob", `${commit}:${file}`], { root, allowFailure: true });

function isInside(child, parent) {
  const rel = path.relative(parent.toLowerCase(), child.toLowerCase());
  // `..nome` é um diretório DENTRO do pai: só `..` e `../` saem dele (auditoria de 2026-12-28).
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

const runningScript = () => fileURLToPath(import.meta.url);

const untrustedStart = (reasons) => {
  if (reasons.length) {
    throw new ScopeCheckError(
      `estado inicial não confiável; snapshot recusado. Corrija manualmente e revise antes de delegar tarefas: ${reasons.join("; ")}`,
    );
  }
};

/** Recusa estruturas de `.git/` que o verificador não inspeciona com segurança ou que executam código. */
export function assertTrustedGitState(gitState) {
  const reasons = [];
  for (const file of UNTRUSTED_GIT_FILES) {
    if (gitState[file] !== undefined && gitState[file] !== "ausente") reasons.push(`.git/${file} presente (não suportado)`);
  }
  for (const [name, kind] of Object.entries(gitState)) {
    if (kind.startsWith("link:")) reasons.push(`.git/${name} é link simbólico ou junction`);
    if (/^(worktrees|modules)\//.test(name)) reasons.push(`.git/${name}: worktrees e submódulos não são suportados pelo verificador`);
    if (/^hooks\//.test(name) && !(kind.startsWith("sha256:") && /^hooks\/[^/]+\.sample$/.test(name))) {
      reasons.push(`hook ativo ou não padrão em .git/${name}`);
    }
  }
  untrustedStart(reasons);
}

/** Recusa configuração local que executa programas, inclui outra configuração ou redireciona o repositório. */
export function assertTrustedConfig(root) {
  const output = git(root, ["config", "--local", "--list", "-z", "--no-includes"], { root });
  const reasons = [];
  for (const entry of output.split("\0").filter(Boolean)) {
    const newline = entry.indexOf("\n");
    const key = (newline < 0 ? entry : entry.slice(0, newline)).toLowerCase();
    const value = newline < 0 ? "" : entry.slice(newline + 1);
    if (key === "core.fsmonitor" && FSMONITOR_OFF.has(value.trim().toLowerCase())) continue;
    if (DANGEROUS_CONFIG_KEYS.some((re) => re.test(key))) reasons.push(`configuração Git não confiável: ${key}`);
  }
  untrustedStart(reasons);
}

/**
 * Recusa um workspace em que os arquivos de governança divergem do commit-base
 * (conteúdo, índice, ausência ou arquivo novo), em que o índice tem submódulos
 * ou caminhos dentro de diretórios .git.
 */
export function assertTrustedWorkspace(root, base, files, index, protectedPaths) {
  if (!Array.isArray(protectedPaths)) throw new ScopeCheckError("lista de governança do commit-base ausente");
  const isProtected = compileScope(effectiveProtectedPaths(protectedPaths), { ignoreCase: true });
  const baseTree = {};
  for (const entry of git(root, ["ls-tree", "-r", "-z", "--full-tree", base], { root }).split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, , blob] = entry.slice(0, tab).split(" ");
    baseTree[entry.slice(tab + 1)] = { mode, blob };
  }
  const reasons = [];
  for (const [file, entry] of Object.entries(index)) {
    if (entry.startsWith("160000")) reasons.push(`submódulo no índice (${file}) não é suportado`);
    if (unsafePathReason(file)) reasons.push(`caminho inseguro no índice: ${file}`);
  }
  const candidates = new Set([...Object.keys(baseTree), ...Object.keys(files), ...Object.keys(index)].filter((p) => isProtected(p)));
  for (const file of [...candidates].sort()) {
    const atBase = baseTree[file];
    const onDisk = files[file];
    if (!atBase) {
      reasons.push(`arquivo de governança ausente do commit-base: ${file}`);
      continue;
    }
    if (!onDisk) {
      reasons.push(`arquivo de governança ausente do workspace: ${file}`);
      continue;
    }
    if (!onDisk.startsWith("sha256:")) {
      reasons.push(`arquivo de governança não é arquivo comum: ${file}`);
      continue;
    }
    const baseContent = blobAt(root, base, file);
    const absFile = path.join(root, file);
    const stat = lstatOrNull(absFile);
    if (stat === null || !stat.isFile()) throw changedWhileReading(absFile);
    const current = readStable(absFile, stat, { content: true });
    if (`sha256:${current.sha256}` !== onDisk) throw changedWhileReading(absFile);
    if (baseContent === null || normalizeEol(baseContent) !== normalizeEol(current.content.toString("utf8"))) {
      reasons.push(`arquivo de governança difere do commit-base: ${file}`);
    }
    const indexBlob = index[file]?.split(" ")[1];
    if (indexBlob !== atBase.blob) reasons.push(`arquivo de governança com índice diferente do commit-base: ${file}`);
  }
  untrustedStart(reasons);
}

// ---------------------------------------------------------------------------
// Snapshot e verificação
// ---------------------------------------------------------------------------

/** Cria o diretório do snapshot (snapshot.json + cópia do verificador). */
export function createSnapshot({ cwd, agentId, out }) {
  const discovered = git(cwd, ["rev-parse", "--show-toplevel"], { allowFailure: true });
  if (discovered === null) throw new ScopeCheckError("diretório atual não está em um repositório Git");
  const root = path.resolve(discovered.trim());
  assertPlainGitDir(root);
  const outDir = path.resolve(cwd, out);
  if (isInside(outDir, root)) throw new ScopeCheckError("o diretório do snapshot deve ficar fora do repositório");
  if (fingerprint(outDir) !== "ausente") throw new ScopeCheckError("o diretório do snapshot já existe; use um diretório novo (caminho inexistente)");

  // Estado de .git/ lido do disco antes de qualquer outro comando git e validado.
  const versionsBefore = {};
  const gitStateBefore = readGitStateFs(root, versionsBefore);
  assertTrustedGitState(gitStateBefore);
  assertTrustedConfig(root);

  const refs = readRefs(root);
  const replaced = Object.keys(refs).filter((name) => name.startsWith("refs/replace/"));
  if (replaced.length) throw new ScopeCheckError(`repositório com objetos de substituição (git replace): ${replaced.join(", ")}`);
  const hidden = hiddenIndexEntries(root);
  if (hidden.length) throw new ScopeCheckError(`índice com skip-worktree/assume-unchanged: ${hidden.map((h) => h.path).join(", ")}`);

  const base = refs.HEAD;
  const checkerAtBase = blobAt(root, base, CHECKER_PATH);
  if (checkerAtBase === null) {
    throw new ScopeCheckError(`${CHECKER_PATH} não existe no commit-base ${base}; o verificador só é válido a partir de um commit que o contenha`);
  }
  const checkerBytes = readFileSync(runningScript());
  if (normalizeEol(checkerBytes.toString("utf8")) !== normalizeEol(checkerAtBase)) {
    throw new ScopeCheckError(`o verificador em execução difere de ${CHECKER_PATH} no commit-base ${base}`);
  }
  const governanceSource = blobAt(root, base, GOVERNANCE_FILE);
  if (governanceSource === null) throw new ScopeCheckError(`${GOVERNANCE_FILE} não existe no commit-base ${base}`);
  const governanceLists = parseGovernanceSource(governanceSource);
  const protectedPaths = effectiveProtectedPaths(governanceLists.governance);
  const restrictedPaths = governanceLists.restrictedWrite;
  const catalogSource = blobAt(root, base, CATALOG_PATH);
  if (catalogSource === null) throw new ScopeCheckError(`${CATALOG_PATH} não existe no commit-base ${base}`);
  const writeScopes = parseCatalogWriteScopes(catalogSource);
  const agent = writeScopes[agentId];
  if (!agent) throw new ScopeCheckError(`agente desconhecido no catálogo do commit-base: ${agentId}`);

  const files = scanWorkspace(root, versionsBefore);
  const index = readIndex(root);
  assertTrustedWorkspace(root, base, files, index, protectedPaths);
  // Revalidação: nada pode ter mudado durante a criação do snapshot.
  const changedDuring = [];
  const compareInto = (before, after, prefix) => {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[key] !== after[key]) changedDuring.push(`${prefix}${key}`);
  };
  const versionsAfter = {};
  compareInto(gitStateBefore, readGitStateFs(root, versionsAfter), ".git/");
  compareInto(files, scanWorkspace(root, versionsAfter), "");
  compareInto(versionsBefore, versionsAfter, "");
  if (changedDuring.length) {
    throw new ScopeCheckError(`alteração durante a criação do snapshot (processo concorrente?): ${changedDuring.slice(0, 10).join(", ")}`);
  }

  const checkerSha256 = sha256(checkerBytes);
  const snapshot = {
    version: SNAPSHOT_VERSION,
    tool: "agent-scope-check",
    createdAt: new Date().toISOString(),
    root,
    agent: agentId,
    accessMode: agent.accessMode,
    writeScope: agent.writeScope,
    writeScopes,
    base,
    catalogSha256: sha256(catalogSource),
    checker: { file: CHECKER_COPY_FILE, sha256: checkerSha256 },
    governanceSha256: sha256(governanceSource),
    protectedPaths,
    restrictedPaths,
    technicalExclusions: TECHNICAL_EXCLUSIONS,
    refs,
    gitState: gitStateBefore,
    index,
    files,
  };
  try {
    mkdirSync(outDir); // não recursivo: falha se já existir ou se o pai não existir
  } catch (error) {
    throw new ScopeCheckError(`não foi possível criar o diretório novo do snapshot (${error.code}); use um diretório novo (caminho inexistente)`);
  }
  const checkerFile = path.join(outDir, CHECKER_COPY_FILE);
  const snapshotFile = path.join(outDir, SNAPSHOT_FILE);
  writeFileSync(checkerFile, checkerBytes, { flag: "wx" });
  const content = `${JSON.stringify(snapshot, null, 2)}\n`;
  writeFileSync(snapshotFile, content, { flag: "wx" });
  return { file: snapshotFile, sha256: sha256(content), checkerFile, checkerSha256, snapshot };
}

/** Lê e valida o snapshot (integridade, versão e agente). Não executa git. */
export function readSnapshot({ file, expectedSha256, agentId }) {
  if (!/^[0-9a-f]{64}$/.test(expectedSha256 ?? "")) throw new ScopeCheckError("--sha256 inválido (64 caracteres hexadecimais)");
  let content;
  try {
    content = readFileSync(file);
  } catch {
    throw new ScopeCheckError(`snapshot não encontrado: ${file}`);
  }
  if (sha256(content) !== expectedSha256) throw new ScopeCheckError("SHA-256 do snapshot não confere; o snapshot pode ter sido alterado");
  let snapshot;
  try {
    snapshot = JSON.parse(content.toString("utf8"));
  } catch {
    throw new ScopeCheckError("snapshot com JSON inválido");
  }
  if (snapshot.version !== SNAPSHOT_VERSION || snapshot.tool !== "agent-scope-check") throw new ScopeCheckError("versão de snapshot não suportada");
  if (snapshot.agent !== agentId) throw new ScopeCheckError(`snapshot criado para outro agente: ${snapshot.agent}`);
  if (!Array.isArray(snapshot.writeScope) || typeof snapshot.root !== "string") throw new ScopeCheckError("snapshot incompleto");
  if (!Array.isArray(snapshot.protectedPaths) || snapshot.protectedPaths.some((glob) => typeof glob !== "string")) throw new ScopeCheckError("snapshot sem lista de governança");
  if (!Array.isArray(snapshot.restrictedPaths) || snapshot.restrictedPaths.some((glob) => typeof glob !== "string")) throw new ScopeCheckError("snapshot sem lista de caminhos restritos");
  // G4: concessões ainda não existem (A4). Um snapshot que traga `grants` é recusado: falha fechada, nunca código 3.
  if (Object.hasOwn(snapshot, "grants")) throw new ScopeCheckError("snapshot com concessões (grants) não suportado: nenhuma concessão consumida pode ser registrada antes da ADR 0004 (A4)");
  return snapshot;
}

/** Verifica as alterações contra o escopo do agente e os caminhos protegidos. */
export function checkScope({ agent, changes, symlinkSegmentOf = () => null, protectedPaths, restrictedPaths }) {
  if (!agent || !Array.isArray(agent.writeScope)) throw new ScopeCheckError("agente sem writeScope definido");
  // Sem padrão: omitir as listas do commit-base falharia aberto (achado L3).
  if (!Array.isArray(protectedPaths) || !Array.isArray(restrictedPaths)) throw new ScopeCheckError("listas de governança do commit-base ausentes");
  const isRestricted = compileScope(effectiveRestrictedPaths(restrictedPaths), { ignoreCase: true });
  const inScope = compileScope(agent.writeScope);
  const inScopeIgnoringCase = compileScope(agent.writeScope, { ignoreCase: true });
  const allProtected = effectiveProtectedPaths(protectedPaths);
  const isProtected = compileScope(allProtected);
  const isProtectedIgnoringCase = compileScope(allProtected, { ignoreCase: true });
  const violations = [];
  const seen = new Set();

  for (const change of changes) {
    const key = `${change.path}\0${change.source}\0${change.role ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const where = `${change.source}${change.role ? ` (${change.role} de renomeação/cópia)` : ""}`;
    const add = (reason) => violations.push({ path: change.path, source: where, reason });

    if (change.reason) {
      add(change.reason); // alteração de estado do Git (refs, stash, hooks, config)
      continue;
    }
    const unsafe = unsafePathReason(change.path);
    if (unsafe) {
      add(unsafe);
      continue;
    }
    if (isProtected(change.path) || isProtectedIgnoringCase(change.path)) {
      add("arquivo de governança protegido; alteração exige tarefa explicitamente autorizada e revisão humana");
      continue;
    }
    if (agent.writeScope.length === 0) {
      add("agente somente leitura alterou o repositório");
      continue;
    }
    const link = symlinkSegmentOf(change.path);
    if (link) {
      add(`link simbólico ou junction no caminho (${link})`);
      continue;
    }
    if (inScope(change.path)) {
      // G4 (decisão humana de 2026-12-17): caminho restrito (ex.: .github/**) sem concessão consumida é violação,
      // como no Permission Engine. Concessões ainda não existem (A4); ver EXIT_GRANTED_REVIEW.
      if (isRestricted(change.path)) add("caminho restrito sem concessão consumida da tarefa aprovada; exige concessão explícita e revisão de segurança humana (ADR 0005, G4)");
      continue;
    }
    add(
      inScopeIgnoringCase(change.path)
        ? "diferença de maiúsculas/minúsculas em relação ao escopo (ambíguo no Windows)"
        : "fora do escopo de escrita",
    );
  }
  return { violations, checked: seen.size };
}

/**
 * Coleta as alterações desde o snapshot. Ordem: (1) estado de `.git/` por leitura
 * direta; (2) workspace por hash; (3) somente se `.git/` estiver inalterado,
 * comandos git (índice, referências e commits).
 */
export function collectChangesSince({ root, snapshot, afterGitCommands = () => {} }) {
  assertPlainGitDir(root);
  const byPath = new Map();
  const warnings = [];
  const add = (repoPath, source, extra = {}) => {
    const current = byPath.get(repoPath);
    if (current) {
      if (!current.source.split(", ").includes(source)) current.source += `, ${source}`;
      if (extra.reason && !current.reason) current.reason = extra.reason;
    } else byPath.set(repoPath, { path: repoPath, source, ...extra });
  };
  const compare = (before, after, onDiff) => {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[key] !== after[key]) onDiff(key);
  };

  // 1. Estado de .git/ (antes de qualquer comando git).
  const versionsBefore = {};
  const gitState = readGitStateFs(root, versionsBefore);
  let gitStateChanged = false;
  compare(snapshot.gitState, gitState, (name) => {
    gitStateChanged = true;
    add(`.git/${name}`, ".git", { reason: "estado do Git alterado (pode ocultar alterações ou executar código)" });
  });

  // 2. Workspace inteiro, por hash de conteúdo.
  const files = scanWorkspace(root, versionsBefore);
  compare(snapshot.files, files, (file) =>
    // Hardlink novo: o conteúdo passa a ser gravável por outro nome, até de fora do repositório.
    add(file, "arquivo", files[file]?.startsWith("hardlink:") ? { reason: "arquivo com mais de um vínculo (hardlink): gravável por outro caminho" } : {}),
  );

  // 3. Comandos git, somente com .git/ inalterado.
  let head = null;
  if (gitStateChanged) {
    warnings.push("índice, referências e commits NÃO foram verificados: o estado de .git/ mudou e comandos git poderiam executar código do agente");
  } else {
    const hidden = hiddenIndexEntries(root);
    if (hidden.length) {
      throw new ScopeCheckError(`índice com skip-worktree/assume-unchanged (alteração ocultável): ${hidden.map((h) => `${h.flag} ${h.path}`).join(", ")}`);
    }
    compare(snapshot.index, readIndex(root), (file) => add(file, "índice"));
    const refs = readRefs(root);
    compare(snapshot.refs, refs, (name) =>
      add(name, "refs", { reason: `referência Git alterada (${snapshot.refs[name] ?? "ausente"} -> ${refs[name] ?? "ausente"})` }),
    );
    head = refs.HEAD;
    if (head !== snapshot.base) {
      const isDescendant = git(root, ["merge-base", "--is-ancestor", snapshot.base, head], { root, allowFailure: true }) !== null;
      if (!isDescendant) throw new ScopeCheckError(`commit-base ${snapshot.base} não é ancestral de HEAD; resultado ambíguo`);
      const diff = git(root, ["diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", snapshot.base, head], { root });
      for (const change of parseNameStatusZ(diff, "commit")) add(change.path, "commit");
    }
  }
  // 4. Revalidação: .git/ e o workspace não podem ter mudado durante a verificação.
  afterGitCommands();
  // As versões (identidade, tamanho, datas) pegam o arquivo que foi trocado e destrocado entre as duas passagens.
  const changedDuring = [];
  const versionsAfter = {};
  compare(gitState, readGitStateFs(root, versionsAfter), (name) => changedDuring.push(`.git/${name}`));
  compare(files, scanWorkspace(root, versionsAfter), (file) => changedDuring.push(file));
  compare(versionsBefore, versionsAfter, (file) => changedDuring.push(file));
  if (changedDuring.length) {
    throw new ScopeCheckError(`alteração durante a verificação (processo concorrente?); resultado descartado: ${changedDuring.slice(0, 10).join(", ")}`);
  }
  return { head, changes: [...byPath.values()], warnings };
}

// ---------------------------------------------------------------------------
// Encerramento do agente (subcomando `run`)
// ---------------------------------------------------------------------------
//
// Nenhuma leitura protege contra um processo que continua escrevendo: ele espera a última. Por isso
// a integridade só é declarada depois de o SISTEMA confirmar que não resta processo do agente:
// - Windows: o agente nasce dentro de um Job Object (suspenso até entrar nele). Filhos entram no job
//   sozinhos, mesmo destacados. Os que sobram são encerrados, e o job precisa contar ZERO processos.
// - Linux: o agente é o primeiro processo de um namespace de PID; quando ele termina, o núcleo
//   encerra todos os demais. Depois, nenhum processo em /proc pode estar naquele namespace.
// Fora do alcance: trabalho entregue a um serviço de fora (WMI, Agendador de Tarefas, systemd,
// Docker, outro computador) e um agente que ataque o próprio verificador com a mesma conta.

/** Espera por processos deixados pelo agente antes de encerrá-los, e depois pela confirmação. */
const LEFTOVER_GRACE_MS = 3_000;
const CONFIRM_TIMEOUT_MS = 15_000;

const JOB_HOST_SOURCE = String.raw`
using System; using System.ComponentModel; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class AgentJob {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct STARTUPINFO { public int cb; public string r1, desktop, title; public int x, y, xs, ys, xc, yc, fill, flags; public short show, cbr2; public IntPtr r2, stdin, stdout, stderr; }
  [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr process, thread; public int pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long a, b; public uint flags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED { public BASIC basic; public ulong i1, i2, i3, i4, i5, i6; public UIntPtr m1, m2, m3, m4; }
  [StructLayout(LayoutKind.Sequential)] struct ACCOUNTING { public long a, b, c, d; public uint faults, total, active, terminated; }
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref EXTENDED i, int l);
  [DllImport("kernel32", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int c, out ACCOUNTING i, int l, IntPtr r);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32", SetLastError = true)] static extern bool TerminateJobObject(IntPtr j, uint c);
  [DllImport("kernel32", SetLastError = true)] static extern bool TerminateProcess(IntPtr p, uint c);
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern bool CreateProcess(string app, StringBuilder cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string dir, ref STARTUPINFO si, out PROCESS_INFORMATION pi);
  [DllImport("kernel32", SetLastError = true)] static extern uint ResumeThread(IntPtr t);
  [DllImport("kernel32", SetLastError = true)] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr p, out uint c);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetHandleInformation(IntPtr h, uint m, uint f);
  static void Must(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
  static uint Active(IntPtr job) { ACCOUNTING i; Must(QueryInformationJobObject(job, 1, out i, Marshal.SizeOf(typeof(ACCOUNTING)), IntPtr.Zero)); return i.active; }
  static uint WaitEmpty(IntPtr job, int ms) { uint n = Active(job); for (int t = 0; n > 0 && t < ms; t += 50) { Thread.Sleep(50); n = Active(job); } return n; }
  public static string Run(string app, string cmd, string dir, int grace, int confirm) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null); Must(job != IntPtr.Zero);
    EXTENDED limits = new EXTENDED(); limits.basic.flags = 0x2000; // KILL_ON_JOB_CLOSE
    Must(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(EXTENDED))));
    IntPtr control = GetStdHandle(-11), err = GetStdHandle(-12), input = GetStdHandle(-10);
    Must(SetHandleInformation(control, 1, 0)); Must(SetHandleInformation(input, 1, 0)); // o agente não herda o canal de resultado
    STARTUPINFO si = new STARTUPINFO(); si.cb = Marshal.SizeOf(typeof(STARTUPINFO)); si.flags = 0x100; si.stdout = err; si.stderr = err;
    PROCESS_INFORMATION pi;
    Must(CreateProcess(app, new StringBuilder(cmd), IntPtr.Zero, IntPtr.Zero, true, 0x4, IntPtr.Zero, dir, ref si, out pi)); // suspenso
    if (!AssignProcessToJobObject(job, pi.process)) { int code = Marshal.GetLastWin32Error(); TerminateProcess(pi.process, 1); throw new Win32Exception(code); }
    ResumeThread(pi.thread);
    WaitForSingleObject(pi.process, 0xFFFFFFFF);
    uint exit; Must(GetExitCodeProcess(pi.process, out exit));
    uint left = WaitEmpty(job, grace);
    if (left > 0) { Must(TerminateJobObject(job, 1)); }
    return exit + ":" + left + ":" + WaitEmpty(job, confirm);
  }
}
`;

/** Uma linha de comando do Windows, com a citação que `CommandLineToArgvW` desfaz. */
export const windowsCommandLine = (argv) =>
  argv.map((arg) => (arg !== "" && !/[\s"]/.test(arg) ? arg : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`)).join(" ");

/** Programa do agente no Windows: só `.exe`, por caminho ou pelo PATH, nunca de dentro do repositório. */
function windowsExecutable(name, root) {
  const dirs = /[\\/]/.test(name) ? [""] : (process.env.PATH ?? process.env.Path ?? "").split(";").filter((dir) => path.isAbsolute(dir));
  for (const dir of dirs) {
    for (const file of [path.resolve(dir, name), path.resolve(dir, `${name}.exe`)]) {
      if (!/\.exe$/i.test(file) || isInside(file, root)) continue;
      if (lstatOrNull(file)?.isFile()) return file;
    }
  }
  throw new ScopeCheckError(`programa do agente não encontrado como .exe fora do repositório: ${name} (para um .cmd, use: cmd.exe /d /c <comando>)`);
}

/** Espera um processo auxiliar e junta o que ele escreve em `fd`. */
function finished(child, fd) {
  return new Promise((resolve, reject) => {
    let text = "";
    child.stdio[fd].setEncoding("utf8").on("data", (chunk) => {
      if (text.length < 4096) text += chunk;
    });
    child.on("error", (error) => reject(new ScopeCheckError(`não foi possível iniciar o agente de forma verificável (${error.code})`)));
    child.on("close", (code, signal) => resolve({ code, signal, text }));
  });
}

async function runInJobObject(root, [program, ...args]) {
  const app = windowsExecutable(program, root);
  const spec = Buffer.from(JSON.stringify({ app, cmd: windowsCommandLine([app, ...args]), dir: root, source: JOB_HOST_SOURCE }), "utf8").toString("base64");
  const script = [
    "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'", // sem barra de progresso em XML no terminal
    "$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))|ConvertFrom-Json",
    "Add-Type -TypeDefinition $s.source",
    `[Console]::Out.Write('fim:'+[AgentJob]::Run($s.app,$s.cmd,$s.dir,${LEFTOVER_GRACE_MS},${CONFIRM_TIMEOUT_MS}))`,
  ].join(";");
  const powershell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // Fora do repositório, que o agente pode gravar; o agente recebe `root` pelo CreateProcess.
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { cwd: path.dirname(powershell), stdio: ["pipe", "pipe", 2], windowsHide: true });
  child.stdin.on("error", () => {}); // o fim do processo já é tratado em `finished`
  child.stdin.end(spec);
  const { text } = await finished(child, 1);
  const match = /^fim:(\d+):(\d+):(\d+)$/.exec(text);
  if (!match) throw new ScopeCheckError("encerramento do agente não confirmado: o Job Object não devolveu resultado");
  return { method: "job-object", exitCode: Number(match[1]), leftovers: Number(match[2]), alive: Number(match[3]) };
}

/** Processos ainda vivos num namespace de PID (os de outras contas não são legíveis e não podem estar nele). */
function processesInNamespace(id) {
  return readdirSync("/proc").filter((name) => {
    if (!/^\d+$/.test(name)) return false;
    try {
      return readlinkSync(`/proc/${name}/ns/pid`) === id;
    } catch {
      return false;
    }
  }).length;
}

async function runInPidNamespace(root, argv) {
  // O primeiro processo informa o namespace pelo descritor 3 (fechado para o agente) e vira o agente.
  const child = spawn("unshare", ["--user", "--map-current-user", "--pid", "--fork", "--kill-child", "--", "/bin/sh", "-c", 'readlink /proc/self/ns/pid >&3 || exit 125; exec "$@" 3>&-', "sh", ...argv], { cwd: root, stdio: ["ignore", 2, 2, "pipe"] });
  const { code, signal, text } = await finished(child, 3);
  const id = text.trim();
  if (!/^pid:\[\d+\]$/.test(id) || id === readlinkSync("/proc/self/ns/pid")) throw new ScopeCheckError("encerramento do agente não confirmável: namespace de PID indisponível neste Linux; o agente não foi iniciado");
  let alive = processesInNamespace(id);
  for (let waited = 0; alive > 0 && waited < CONFIRM_TIMEOUT_MS; waited += 50) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    alive = processesInNamespace(id);
  }
  // `unshare` morto por sinal: a contagem acima é a única evidência, e ela já foi exigida.
  return { method: "pid-namespace", exitCode: code ?? `sinal ${signal}`, leftovers: null, alive };
}

/** Executa o agente e só retorna depois de o sistema confirmar que não resta processo dele; senão, lança. */
export async function runAgentToEnd(root, argv) {
  if (process.platform !== "win32" && process.platform !== "linux") throw new ScopeCheckError(`encerramento do agente não confirmável em ${process.platform}; o agente não foi iniciado`);
  const result = process.platform === "win32" ? await runInJobObject(root, argv) : await runInPidNamespace(root, argv);
  if (result.alive !== 0) throw new ScopeCheckError(`encerramento do agente não confirmado: ${result.alive} processo(s) ainda ativo(s)`);
  return result;
}

// ---------------------------------------------------------------------------
// Linha de comando
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const [command, ...all] = argv;
  if (command !== "snapshot" && command !== "check" && command !== "run") throw new ScopeCheckError("comando ausente ou inválido: use snapshot, run ou check");
  const split = command === "run" ? all.indexOf("--") : -1;
  const rest = split < 0 ? all : all.slice(0, split);
  const args = { command, json: false, program: split < 0 ? [] : all.slice(split + 1) };
  if (command === "run" && args.program.length === 0) throw new ScopeCheckError("run exige o programa do agente depois de --");
  const valued = new Set(["--agent", "--out", "--snapshot", "--sha256"]);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--json") args.json = true;
    else if (valued.has(arg)) {
      const value = rest[++i];
      if (!value || value.startsWith("--")) throw new ScopeCheckError(`valor ausente para ${arg}`);
      args[arg.slice(2)] = value;
    } else throw new ScopeCheckError(`argumento desconhecido: ${arg}`);
  }
  if (!args.agent) throw new ScopeCheckError("--agent é obrigatório");
  if (command === "snapshot" && !args.out) throw new ScopeCheckError("--out é obrigatório (diretório novo fora do repositório)");
  if (command !== "snapshot" && !args.snapshot) throw new ScopeCheckError("--snapshot é obrigatório (crie-o antes da tarefa)");
  if (command !== "snapshot" && !args.sha256) throw new ScopeCheckError("--sha256 é obrigatório (hash impresso na criação do snapshot)");
  return args;
}

export async function main(argv = process.argv.slice(2), { cwd = process.cwd(), out = console } = {}) {
  let json = (argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv).includes("--json");
  try {
    const args = parseArgs(argv);
    json = args.json;
    if (args.command === "snapshot") {
      const result = createSnapshot({ cwd, agentId: args.agent, out: args.out });
      if (json) {
        out.log(JSON.stringify({ snapshot: result.file, sha256: result.sha256, checker: result.checkerFile, checkerSha256: result.checkerSha256, base: result.snapshot.base }, null, 2));
      } else {
        out.log(`SNAPSHOT: ${result.file}`);
        out.log(`SHA256: ${result.sha256}`);
        out.log(`VERIFICADOR: ${result.checkerFile}`);
        out.log(`VERIFICADOR_SHA256: ${result.checkerSha256}`);
        out.log(`BASE: ${result.snapshot.base} | agente: ${result.snapshot.agent} | arquivos registrados: ${Object.keys(result.snapshot.files).length}`);
        out.log(`Confira o hash do verificador e execute a tarefa por ele: node "${result.checkerFile}" run --agent ${args.agent} --snapshot "${result.file}" --sha256 ${result.sha256} -- <programa do agente> [argumentos]`);
      }
      return EXIT_OK;
    }

    const snapshot = readSnapshot({ file: path.resolve(cwd, args.snapshot), expectedSha256: args.sha256, agentId: args.agent });
    const root = path.resolve(snapshot.root);
    if (!isInside(path.resolve(cwd), root)) throw new ScopeCheckError("execute o check a partir do repositório registrado no snapshot");
    const script = runningScript();
    if (isInside(script, root)) {
      throw new ScopeCheckError("não execute a cópia do verificador do workspace; execute a cópia do diretório do snapshot");
    }
    if (sha256(readFileSync(script)) !== snapshot.checker?.sha256) {
      throw new ScopeCheckError("o verificador em execução não corresponde à cópia registrada no snapshot");
    }
    const agent = { id: snapshot.agent, accessMode: snapshot.accessMode, writeScope: snapshot.writeScope };
    // Só `run` sabe que o agente terminou: foi ele que o iniciou. Sem confirmação, lança (saída 2).
    const closure = args.command === "run" ? await runAgentToEnd(root, args.program) : null;
    const { head, changes, warnings } = collectChangesSince({ root, snapshot });
    if (closure?.leftovers) warnings.push(`o agente deixou ${closure.leftovers} processo(s) em segundo plano, encerrado(s) antes da verificação`);
    if (closure && closure.exitCode !== 0) warnings.push(`o agente terminou com código ${closure.exitCode}`);
    const result = checkScope({ agent, changes, symlinkSegmentOf: (p) => symlinkSegment(root, p), protectedPaths: snapshot.protectedPaths, restrictedPaths: snapshot.restrictedPaths });
    const report = { agent: agent.id, accessMode: agent.accessMode, writeScope: agent.writeScope, base: snapshot.base, head, closure: closure ? { confirmed: true, method: closure.method, leftovers: closure.leftovers, exitCode: closure.exitCode } : { confirmed: false }, warnings, ...result };
    if (!closure && result.violations.length === 0) report.error = "nenhuma violação vista, mas o encerramento do agente não foi confirmado; integridade NÃO declarada (use run)";
    if (json) out.log(JSON.stringify(report, null, 2));
    else {
      out.log(`Agente: ${agent.id} (${agent.accessMode}) | escopo (commit-base): ${agent.writeScope.length ? agent.writeScope.join(", ") : "nenhum (somente leitura)"}`);
      out.log(`Base: ${snapshot.base} | HEAD: ${head ?? "não verificado"} | alterações verificadas: ${result.checked}`);
      for (const v of result.violations) out.log(`VIOLAÇÃO: ${v.path} [${v.source}] — ${v.reason}`);
      for (const w of warnings) out.log(`AVISO: ${w}`);
      out.log(result.violations.length ? `RESULTADO: ${result.violations.length} violação(ões)` : report.error ? `RESULTADO: ${report.error}` : "RESULTADO: nenhuma violação, com o agente encerrado");
      out.log("Aviso: este verificador detecta alterações fora do escopo; ele não impede tecnicamente a escrita.");
    }
    if (result.violations.length) return EXIT_VIOLATION;
    if (!closure) return EXIT_ERROR;
    return EXIT_OK;
  } catch (error) {
    const message = error instanceof ScopeCheckError ? error.message : `erro inesperado: ${error.message}`;
    if (json) out.log(JSON.stringify({ error: message }, null, 2));
    else out.error(`ERRO (falha fechada): ${message}`);
    return EXIT_ERROR;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}

export const scriptPath = runningScript();
