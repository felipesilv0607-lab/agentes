#!/usr/bin/env node
/**
 * Varredura de segredos (CI e local), sem dependências e sem rede (2026-12-23).
 *
 * Uso (na raiz do repositório):
 *   node scripts/secret-scan.mjs            conteúdo do índice do Git (arquivos rastreados)
 *   node scripts/secret-scan.mjs --history  também todo o histórico alcançável (git log -p)
 *
 * Saída: só o arquivo (ou commit), a linha, o NOME da regra e 12 dígitos da impressão digital;
 * o valor nunca é impresso (o log do CI é público). Código de saída: 0 limpo, 1 achado,
 * 2 erro (falha fechada: blob ilegível, git indisponível, lista de permissões inválida).
 *
 * Leitura: blobs pelo id do objeto (`git ls-files -s` + `git cat-file --batch`), nunca pelo
 * nome (nomes como `1:x.env` seriam interpretados como estágio). UTF-16 (com ou sem BOM) é
 * decodificado; NUL isolado é removido antes da busca; só é pulado o binário de fato (mais
 * de 30% de bytes NUL sem padrão UTF-16). Linhas longas (minificados, locks) também são varridas.
 *
 * Permissões: `scripts/secret-scan-allow.sha256` lista o SHA-256 EXATO de cada valor fictício
 * usado nos testes dos detectores de vazamento, com a regra correspondente (nunca caminhos
 * nem padrões): uma credencial real no mesmo arquivo continua sendo encontrada.
 *
 * Limites (documentados, não cobertos): segredo codificado (base64, hex), quebrado em várias
 * linhas ou sem formato reconhecível (senha comum). Complementa a varredura e a proteção de
 * push do GitHub, ativas no repositório.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Formatos de credenciais conhecidos. Nomes estáveis: aparecem no relatório. */
export const RULES = Object.freeze([
  // Qualquer tipo de cabeçalho PEM, PGP e SSH2, além de PuTTY e age (auditoria de 2026-12-28; antes, lista fechada).
  ["private-key", /-{4,5} ?BEGIN (?:[A-Z0-9]+ ){0,5}PRIVATE KEY(?: BLOCK)? ?-{4,5}|\bPuTTY-User-Key-File-\d|\bAGE-SECRET-KEY-1[A-Z0-9]{20,}/],
  ["aws-access-key-id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["github-token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/],
  ["github-fine-grained-token", /\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ["gitlab-token", /\bglpat-[A-Za-z0-9_-]{20,}/],
  ["anthropic-api-key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["openai-api-key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/],
  ["huggingface-token", /\bhf_[A-Za-z0-9]{30,}\b/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["slack-token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["slack-webhook", /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/],
  ["sendgrid-api-key", /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/],
  ["stripe-live-key", /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["azure-storage-key", /AccountKey=[A-Za-z0-9+/]{80,}={0,2}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["url-with-password", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s/@]{6,}@[^\s/]+/i],
]);
const RULE_NAMES = new Set(RULES.map(([name]) => name));

export const fingerprint = (value) => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * Procura segredos num texto; devolve [{ line, rule, fingerprint }] sem o valor.
 * `allowed`: Map impressão digital → conjunto de regras (a permissão só vale para essas regras).
 */
export function scanText(text, allowed = new Map()) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    for (const [rule, pattern] of RULES) {
      for (const match of line.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
        const print = fingerprint(match[0]);
        if (!allowed.get(print)?.has(rule)) findings.push({ line: index + 1, rule, fingerprint: print });
      }
    }
  }
  return findings;
}

/** Bytes → texto para varredura, ou null se for binário de fato. */
export function decodeForScan(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.subarray(2).toString("utf16le");
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2, buffer.length - (buffer.length % 2)));
    swapped.swap16();
    return swapped.toString("utf16le");
  }
  let nul = 0;
  let oddNul = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] === 0) {
      nul += 1;
      if (i % 2 === 1) oddNul += 1;
    }
  }
  if (buffer.length > 0 && nul / buffer.length > 0.3) {
    // UTF-16LE sem BOM (texto ASCII com NUL nas posições ímpares): decodifica; outro binário: pula.
    return oddNul >= Math.floor(buffer.length / 2) * 0.9 ? buffer.toString("utf16le") : null;
  }
  return nul === 0 ? buffer.toString("utf8") : buffer.filter((byte) => byte !== 0).toString("utf8");
}

function fail(message) {
  process.stderr.write(`secret-scan: ${message} (falha fechada)\n`);
  process.exit(2);
}

function git(args, input) {
  const result = spawnSync("git", args, { encoding: "buffer", input, maxBuffer: 2 * 1024 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) fail(`git ${args[0]} falhou`);
  return result.stdout;
}

/** Lista de permissões: linhas "<sha256> <regra> <motivo>"; # comenta. null = fora do formato. */
export function parseAllowList(text) {
  const allowed = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([0-9a-f]{64}) ([a-z0-9-]+) (.{10,})$/.exec(line);
    if (match === null || !RULE_NAMES.has(match[2]) || allowed.get(match[1])?.has(match[2])) return null;
    // A regra private-key casa SÓ o cabeçalho: qualquer impressão dela é a de um cabeçalho genérico e
    // liberaria toda chave daquele tipo (revisão da PR #3, A1). Proibida na lista geral; valor fictício
    // já enviado usa a lista do HISTÓRICO (por commit e contagem).
    if (match[2] === "private-key") return null;
    allowed.set(match[1], new Set([...(allowed.get(match[1]) ?? []), match[2]]));
  }
  return allowed;
}

/**
 * Exceções do HISTÓRICO (imutável): "<commit 40 hex> <sha256> <regra> <máximo> <motivo>".
 * Valem só no modo --history, só para aquele commit, aquela impressão digital e aquela
 * regra, e no máximo <máximo> ocorrências. Servem a um valor fictício que entrou num
 * commit já enviado (sem force push) e saiu da árvore depois; a árvore nunca as usa.
 * Chave: "<commit>:<sha256>:<regra>" → máximo. null = fora do formato.
 */
export function parseHistoryAllowList(text) {
  const allowed = new Map();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const match = /^([0-9a-f]{40}) ([0-9a-f]{64}) ([a-z0-9-]+) ([1-9]) (.{10,})$/.exec(line);
    if (match === null || !RULE_NAMES.has(match[3])) return null;
    const key = `${match[1]}:${match[2]}:${match[3]}`;
    if (allowed.has(key)) return null;
    allowed.set(key, Number(match[4]));
  }
  return allowed;
}

function loadHistoryAllowed() {
  let text;
  try {
    text = readFileSync(new URL("./secret-scan-history-allow.sha256", import.meta.url), "utf8");
  } catch {
    return fail("secret-scan-history-allow.sha256 ausente");
  }
  return parseHistoryAllowList(text) ?? fail("secret-scan-history-allow.sha256 fora do formato");
}

function loadAllowed() {
  let text;
  try {
    text = readFileSync(new URL("./secret-scan-allow.sha256", import.meta.url), "utf8");
  } catch {
    return fail("secret-scan-allow.sha256 ausente");
  }
  return parseAllowList(text) ?? fail("secret-scan-allow.sha256 fora do formato");
}

/** Conteúdo do índice: [{ path, buffer }], lido pelo id do objeto. */
function indexBlobs() {
  const entries = git(["ls-files", "-s", "-z"]).toString("utf8").split("\0").filter(Boolean).map((record) => {
    const match = /^(\d{6}) ([0-9a-f]{40,64}) (\d)\t([\s\S]+)$/.exec(record);
    if (match === null) fail("saída inesperada de git ls-files -s");
    return { mode: match[1], sha: match[2], path: match[4] };
  }).filter((entry) => entry.mode !== "160000"); // submódulos não têm blob
  if (entries.length === 0) return [];
  const out = git(["cat-file", "--batch"], Buffer.from(`${entries.map((entry) => entry.sha).join("\n")}\n`, "utf8"));
  const blobs = [];
  let offset = 0;
  for (const entry of entries) {
    const headerEnd = out.indexOf(0x0a, offset);
    const match = headerEnd < 0 ? null : /^([0-9a-f]{40,64}) blob (\d+)$/.exec(out.subarray(offset, headerEnd).toString("utf8"));
    if (match === null || match[1] !== entry.sha) fail(`blob ilegível: ${entry.path}`);
    const size = Number(match[2]);
    if (headerEnd + 1 + size > out.length) fail(`blob truncado: ${entry.path}`);
    blobs.push({ path: entry.path, sha: entry.sha, buffer: out.subarray(headerEnd + 1, headerEnd + 1 + size) });
    offset = headerEnd + 1 + size + 1;
  }
  return blobs;
}

function main(argv) {
  const allowed = loadAllowed();
  const findings = [];
  let skippedBinary = 0;
  const blobs = indexBlobs();
  for (const blob of blobs) {
    // O nome do arquivo também é público; se for ele o segredo, a saída mostra só o id do blob.
    for (const hit of scanText(blob.path, allowed)) findings.push(`nome de arquivo (blob ${blob.sha.slice(0, 12)}): ${hit.rule} [${hit.fingerprint.slice(0, 12)}]`);
    const text = decodeForScan(blob.buffer);
    if (text === null) {
      skippedBinary += 1;
      continue;
    }
    const shown = scanText(blob.path, allowed).length > 0 ? `blob ${blob.sha.slice(0, 12)}` : blob.path;
    for (const hit of scanText(text, allowed)) findings.push(`${shown}:${hit.line}: ${hit.rule} [${hit.fingerprint.slice(0, 12)}]`);
  }
  if (argv.includes("--history")) {
    const historyAllowed = loadHistoryAllowed();
    const used = new Map();
    // Configuração local não pode esconder conteúdo: sem textconv, sem refs/replace e com o commit raiz.
    // Revisão da PR #3, B3: --cc mostra também o conteúdo que só a RESOLUÇÃO de um merge introduz
    // (antes, merges não tinham diff). Num diff combinado o prefixo tem uma coluna por pai; linha
    // nova em relação a TODOS os pais = todas as colunas "+" (o que veio de um dos lados já foi
    // visto no commit de origem). O cabeçalho vai de "diff " até o primeiro "@@": fora dele,
    // "+++..." é conteúdo, não o cabeçalho do arquivo.
    const log = git(["--no-replace-objects", "-c", "log.showRoot=true", "log", "--all", "-p", "--cc", "--no-color", "--no-ext-diff", "--no-textconv", "--text", "--format=commit %H %P"]).toString("utf8");
    const report = (where, text, lineLabel) => {
      for (const hit of scanText(text.replace(/\0/g, ""), allowed)) {
        const key = `${where}:${hit.fingerprint}:${hit.rule}`;
        const max = historyAllowed.get(key) ?? 0;
        const count = (used.get(key) ?? 0) + 1;
        used.set(key, count);
        if (count <= max) continue;
        findings.push(`histórico ${where.slice(0, 12)} (${lineLabel}): ${hit.rule} [${hit.fingerprint.slice(0, 12)}]`);
      }
    };
    let commit = "?";
    let parents = 1;
    let header = false;
    let line = 0;
    for (const raw of log.split("\n")) {
      line += 1;
      if (raw.startsWith("commit ")) {
        const [hash = "?", ...rest] = raw.slice(7).trim().split(" ");
        commit = hash;
        parents = Math.max(1, rest.filter(Boolean).length);
        header = false;
        continue;
      }
      if (raw.startsWith("diff ")) {
        // Revisão cruzada, L-1: nomes de arquivo (inclusive o antigo de um rename) também são vistos.
        report(commit, raw, `caminho, linha ${line} do log`);
        header = true;
        continue;
      }
      if (raw.startsWith("@@")) {
        header = false;
        continue;
      }
      if (header || raw.length < parents || raw.slice(0, parents) !== "+".repeat(parents)) continue;
      report(commit, raw.slice(parents), `linha ${line} do log`);
    }
    // Revisão cruzada, L-1: mensagens de commit e de tags anotadas também vão para o histórico
    // público. Registros separados por NUL (o texto da mensagem não tem NUL).
    const messages = git(["--no-replace-objects", "log", "--all", "--no-color", "--format=%H%x00%B%x00"]).toString("utf8").split("\0");
    for (let index = 0; index + 1 < messages.length; index += 2) report(messages[index].trim(), messages[index + 1], "mensagem do commit");
    const tags = git(["for-each-ref", "refs/tags", "--format=%(objectname)%00%(contents)%00"]).toString("utf8").split("\0");
    for (let index = 0; index + 1 < tags.length; index += 2) report(tags[index].trim(), tags[index + 1], "mensagem da tag");
  }
  if (findings.length > 0) {
    process.stderr.write(`secret-scan: ${findings.length} possível(is) segredo(s) (valores omitidos):\n${findings.join("\n")}\n`);
    return 1;
  }
  process.stdout.write(`secret-scan ok: ${blobs.length} arquivos rastreados (${skippedBinary} binários pulados)${argv.includes("--history") ? " e histórico" : ""}, nenhum formato de credencial conhecido.\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let code;
  try {
    code = main(process.argv.slice(2));
  } catch {
    fail("erro inesperado");
  }
  process.exit(code);
}
