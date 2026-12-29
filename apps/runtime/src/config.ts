/**
 * Configuração do runtime, lida de variáveis de ambiente e validada antes de
 * qualquer recurso ser aberto (falha fechada).
 *
 * - AGENTES_RUNTIME_TOKEN            obrigatório; 32 a 512 caracteres visíveis (sem espaços)
 * - AGENTES_RUNTIME_HOST             127.0.0.1 (padrão) ou ::1; nesta etapa só loopback
 * - AGENTES_RUNTIME_PORT             1 a 65535 (padrão 8787); 0 só em testes
 * - AGENTES_RUNTIME_ALLOWED_ORIGINS  origens do navegador permitidas, separadas por vírgula
 *                                    (padrão http://127.0.0.1:5173); só http(s) em loopback
 * - AGENTES_RUNTIME_CHAT_ENABLED     `true` ou `false` (padrão `false`); lido só na inicialização.
 *                                    Desligado, o runtime se comporta exatamente como antes
 *                                    (API 1.0 somente leitura) e o token de escrita é ignorado
 * - AGENTES_RUNTIME_WRITE_TOKEN      obrigatório só com o chat ligado; mesma política de formato
 *                                    do token de leitura e obrigatoriamente diferente dele
 *                                    (ADR 0003, seção 5.5). Nunca registrado nem devolvido
 * - AGENTES_RUNTIME_EXECUTION_ENABLED `true` ou `false` (padrão `false`); só com o chat ligado.
 *                                    Monta as rotas de PREPARAÇÃO, consulta, aprovação e
 *                                    cancelamento de execuções (ADR 0004 rev. 2, SR-1). NÃO
 *                                    libera execução real: o portão da S20 é um literal do
 *                                    código (`execution/gate.ts`), fechado, e não é configurável
 * - AGENTES_RUNTIME_DATA_DIR         opcional (Bloco 7, ADR 0007): diretório ABSOLUTO do journal
 *                                    SQLite (`runtime.sqlite`), fora do repositório. Ausente =
 *                                    só memória (comportamento anterior). Ex.: %LOCALAPPDATA%\agentes\data
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { Secret } from "./models/secret.ts";

export const DEFAULT_PORT = 8787;
export const DEFAULT_ALLOWED_ORIGINS = ["http://127.0.0.1:5173"];
export const LOOPBACK_HOSTS = ["127.0.0.1", "::1"] as const;
export const MIN_TOKEN_LENGTH = 32;
export const MAX_TOKEN_LENGTH = 512;

export type LoopbackHost = (typeof LOOPBACK_HOSTS)[number];

export interface RuntimeConfig {
  /** Raiz do repositório, de onde o catálogo neutro é lido (somente leitura). */
  repoRoot: string;
  host: LoopbackHost;
  port: number;
  /**
   * Token de leitura. Nunca registrar nem devolver em respostas. Guardado em `Secret`
   * (RV-A-I3): serialização e `console.log` mostram `[redacted]`; o valor só sai por `reveal()`.
   */
  token: Secret;
  allowedOrigins: readonly string[];
  /** Isolamento (Arquitetura B). Sempre desativado nesta etapa: não é configurável por ambiente. */
  isolationEnabled: false;
  heartbeatMs: number;
  maxSseClients: number;
  maxEvents: number;
  /** Conexões TCP simultâneas (inclui não autenticadas). */
  maxConnections: number;
  /** Chat da 5A (`AGENTES_RUNTIME_CHAT_ENABLED`). Falso por padrão; desligado, nenhuma rota de chat é montada (ADR 0003, seção 4.3). */
  chatEnabled: boolean;
  /**
   * Token de escrita do chat: `null` com o chat desligado (o valor do ambiente nem é
   * lido). Guardado em `Secret`: serialização e `console.log` mostram `[redacted]`.
   */
  writeToken: Secret | null;
  /** Rotas de execução do 5B (`AGENTES_RUNTIME_EXECUTION_ENABLED`); exige o chat. Não abre o portão da S20. */
  executionEnabled: boolean;
  /** Bloco 7: diretório absoluto do journal, fora de `repoRoot`; `null` = só memória. */
  dataDir: string | null;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Política de formato comum aos dois tokens. As mensagens nunca contêm o valor. */
function parseToken(raw: string | undefined, name = "AGENTES_RUNTIME_TOKEN"): string {
  if (raw === undefined || raw.length === 0) {
    throw new ConfigError(`${name} é obrigatório (gere com: node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")`);
  }
  if (raw.length < MIN_TOKEN_LENGTH || raw.length > MAX_TOKEN_LENGTH) {
    throw new ConfigError(`${name} precisa ter entre ${MIN_TOKEN_LENGTH} e ${MAX_TOKEN_LENGTH} caracteres`);
  }
  if (!/^[\x21-\x7e]+$/.test(raw)) throw new ConfigError(`${name} só pode conter caracteres ASCII visíveis, sem espaços`);
  if (new Set(raw).size < 8) throw new ConfigError(`${name} tem pouca variedade de caracteres`);
  return raw;
}

/**
 * `child` é `parent` ou está abaixo dele (só texto: não resolve links). Fonte única do runtime.
 * Auditoria de 2026-12-28: três cópias usavam `startsWith("..")` e tratavam um diretório chamado
 * `..dados`, DENTRO do pai, como se estivesse fora.
 */
export function isInsideDir(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  // Sai do pai só quem começa pelo SEGMENTO `..` (path.relative usa o separador da plataforma).
  return relative.split(process.platform === "win32" ? "\\" : "/")[0] !== ".." && !path.isAbsolute(relative);
}

/**
 * Bloco 7: diretório do journal. Absoluto, sem caractere de controle, e FORA da
 * raiz do repositório (o banco guarda o texto das conversas; dentro do repositório
 * ele seria legível por agentes e poderia ir para um commit).
 */
function parseDataDir(raw: string | undefined, repoRoot: string): string | null {
  if (raw === undefined || raw === "") return null;
  // UNC, `\\?\` e `\\.\` recusados; a comparação pelo caminho real (junções, 8.3) é feita na
  // abertura do journal, depois de o diretório existir (revisão adversarial de 2026-12-23).
  if (raw.length > 512 || /[\u0000-\u001f\u007f]/.test(raw) || !path.isAbsolute(raw) || /^[\\/]{2}/.test(raw)) throw new ConfigError("AGENTES_RUNTIME_DATA_DIR precisa ser um caminho absoluto válido");
  const resolved = path.resolve(raw);
  const fold = (value: string): string => (process.platform === "win32" ? value.toLowerCase() : value);
  if (isInsideDir(fold(resolved), fold(path.resolve(repoRoot)))) throw new ConfigError("AGENTES_RUNTIME_DATA_DIR não pode ficar dentro do repositório");
  return resolved;
}

function parseFlag(raw: string | undefined, name: string): boolean {
  if (raw === undefined || raw === "false") return false;
  if (raw === "true") return true;
  throw new ConfigError(`${name} precisa ser true ou false`);
}

/** Só os literais `true` e `false` (falha fechada: `1`, `yes` ou `TRUE` impedem o início). */
function parseChatEnabled(raw: string | undefined): boolean {
  if (raw === undefined || raw === "false") return false;
  if (raw === "true") return true;
  throw new ConfigError("AGENTES_RUNTIME_CHAT_ENABLED precisa ser true ou false");
}

/**
 * Token de escrita: lido somente com o chat ligado. Precisa ser diferente do token
 * de leitura, para que o portador do token de leitura (proxy de observabilidade,
 * Publisher) nunca alcance as rotas de chat.
 */
function parseWriteToken(raw: string | undefined, readToken: string, chatEnabled: boolean): Secret | null {
  if (!chatEnabled) return null;
  const token = parseToken(raw, "AGENTES_RUNTIME_WRITE_TOKEN");
  if (token === readToken) throw new ConfigError("AGENTES_RUNTIME_WRITE_TOKEN precisa ser diferente de AGENTES_RUNTIME_TOKEN");
  return new Secret(token);
}

function parseHost(raw: string | undefined): LoopbackHost {
  const host = raw ?? "127.0.0.1";
  if (!(LOOPBACK_HOSTS as readonly string[]).includes(host)) {
    throw new ConfigError(`AGENTES_RUNTIME_HOST precisa ser loopback (${LOOPBACK_HOSTS.join(" ou ")}); exposição em rede exige etapa própria (VPS)`);
  }
  return host as LoopbackHost;
}

function parsePort(raw: string | undefined, allowEphemeral: boolean): number {
  if (raw === undefined) return DEFAULT_PORT;
  if (!/^\d{1,5}$/.test(raw)) throw new ConfigError("AGENTES_RUNTIME_PORT inválida");
  const port = Number(raw);
  if (port > 65535 || (port === 0 && !allowEphemeral)) throw new ConfigError("AGENTES_RUNTIME_PORT fora do intervalo 1-65535");
  return port;
}

/** Origem exata `http(s)://<loopback>:<porta>`, sem caminho, credenciais, consulta ou curinga. */
export function parseOrigin(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`origem inválida: ${raw}`);
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    !loopback ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "") ||
    url.origin !== raw
  ) {
    throw new ConfigError(`origem não permitida (somente http(s) em loopback, sem caminho): ${raw}`);
  }
  return url.origin;
}

function parseOrigins(raw: string | undefined): string[] {
  if (raw === undefined) return [...DEFAULT_ALLOWED_ORIGINS];
  const entries = raw.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  return [...new Set(entries.map(parseOrigin))];
}

export interface LoadConfigOptions {
  repoRoot?: string;
  /** Permite porta 0 (efêmera). Usado somente pelos testes. */
  allowEphemeralPort?: boolean;
  heartbeatMs?: number;
  maxSseClients?: number;
  maxConnections?: number;
  maxEvents?: number;
}

export function loadConfig(env: Readonly<Record<string, string | undefined>>, options: LoadConfigOptions = {}): RuntimeConfig {
  const token = parseToken(env.AGENTES_RUNTIME_TOKEN);
  const chatEnabled = parseChatEnabled(env.AGENTES_RUNTIME_CHAT_ENABLED);
  const executionEnabled = parseFlag(env.AGENTES_RUNTIME_EXECUTION_ENABLED, "AGENTES_RUNTIME_EXECUTION_ENABLED");
  if (executionEnabled && !chatEnabled) throw new ConfigError("AGENTES_RUNTIME_EXECUTION_ENABLED exige AGENTES_RUNTIME_CHAT_ENABLED=true");
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  return Object.freeze({
    repoRoot,
    host: parseHost(env.AGENTES_RUNTIME_HOST),
    port: parsePort(env.AGENTES_RUNTIME_PORT, options.allowEphemeralPort === true),
    token: new Secret(token),
    allowedOrigins: Object.freeze(parseOrigins(env.AGENTES_RUNTIME_ALLOWED_ORIGINS)),
    isolationEnabled: false as const,
    heartbeatMs: options.heartbeatMs ?? 15_000,
    maxSseClients: options.maxSseClients ?? 16,
    maxConnections: options.maxConnections ?? 128,
    maxEvents: options.maxEvents ?? 10_000,
    chatEnabled,
    executionEnabled,
    writeToken: parseWriteToken(env.AGENTES_RUNTIME_WRITE_TOKEN, token, chatEnabled),
    dataDir: parseDataDir(env.AGENTES_RUNTIME_DATA_DIR, repoRoot),
  });
}
