/**
 * Guarda do proxy local `/runtime-api` (somente `npm run dev:local`).
 *
 * O proxy injeta tokens do runtime; por isso ele não pode aceitar pedidos de
 * outras páginas abertas no navegador (revisão S-01/S-02; ADR 0003, seções 4.1,
 * 5.5 e V19):
 * - observabilidade: somente GET, cabeçalho próprio `x-agentes-dashboard: 1`,
 *   `Origin` (se presente) igual à própria origem e `Sec-Fetch-Site` (se presente)
 *   `same-origin`; injeta o token de LEITURA;
 * - stream SSE: idem, com o token de ESCRITA quando o chat está ligado (eventos de chat);
 * - chat (só com o chat ligado no processo do Vite): lista fechada de rotas e métodos
 *   (IDs no formato do contrato), `Host` e `Origin` fixos (K9: `http://127.0.0.1:<porta>`
 *   do próprio servidor, não derivados do `Host` recebido), em POST `Origin` e
 *   `Sec-Fetch-Site: same-origin` obrigatórios, `Content-Type: application/json`,
 *   `Content-Length` ≤ 32 KiB e sem `Transfer-Encoding`; injeta o token de ESCRITA.
 * - execução (5B.7; ADR 0004 rev. 2 aceita em 2026-12-23): só com o chat E
 *   `executionEnabled` (flag próprio, `AGENTES_RUNTIME_EXECUTION_ENABLED=true` no
 *   processo do Vite; ausente = desligado). Lista fechada (preparar/ler por tarefa, ler,
 *   aprovar, cancelar), mesmas regras do POST de chat e corpo ≤ 4 KiB. O espaço
 *   `/api/executions` é reservado: fora da lista ou com o flag desligado, recusado (nunca
 *   vira observabilidade com o token de leitura). Aprovar exige o código de uso único
 *   mostrado SÓ no terminal do runtime (Z22): uma página não consegue aprovar sozinha.
 * O token de escrita nunca vai para rotas de observabilidade; o de leitura nunca vai
 * para rotas de chat nem de execução.
 * Processos locais (ex.: curl) continuam podendo forjar os cabeçalhos: risco
 * aceito no modelo de máquina de um único usuário (ADR 0003, H2/M8).
 */

import { isConversationId, isTaskId } from "../../packages/contracts/src/chat.ts";

export const DASHBOARD_REQUEST_HEADER = "x-agentes-dashboard";
export const LOCAL_PROXY_PREFIX = "/runtime-api";
/** Mesmo limite do runtime (ADR 0003, seção 5.4). */
export const MAX_CHAT_BODY_BYTES = 32 * 1024;
/** Mesmo limite das rotas de execução do runtime (`executionRoutes.ts`). */
export const MAX_EXECUTION_BODY_BYTES = 4 * 1024;

export interface ProxyRequestLike {
  method?: string | undefined;
  url?: string | undefined;
  headers: Record<string, string | string[] | undefined>;
}

export interface ProxyGuardOptions {
  /** Chat ligado no processo do Vite (`AGENTES_RUNTIME_CHAT_ENABLED=true` e token de escrita presente). */
  chatEnabled: boolean;
  /** Porta em que o servidor de desenvolvimento escuta (K9); `undefined` recusa o chat. */
  port: number | undefined;
  /** Rotas de execução do 5B (exige também `chatEnabled`). Ausente = desligado. */
  executionEnabled?: boolean;
}

export type ProxyDecision = { allowed: false } | { allowed: true; token: "read" | "write"; chat: boolean };

const DENY: ProxyDecision = { allowed: false };
const single = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? undefined : value);

type ChatMethod = "GET" | "POST";

/** Lista fechada das rotas de chat (ADR 0003, seção 5.1). Sem `approve`, sem execução. */
function chatRouteMethods(path: string): readonly ChatMethod[] | null {
  if (path === "/api/conversations") return ["GET", "POST"];
  if (path === "/api/tasks") return ["GET"];
  const parts = path.split("/");
  // ["", "api", "conversations", cid, ...]
  if (parts.length < 4 || parts[1] !== "api" || parts[2] !== "conversations" || !isConversationId(parts[3] ?? "")) return null;
  const rest = parts.slice(4);
  if (rest.length === 0) return ["GET"];
  if (rest.length === 1 && rest[0] === "messages") return ["GET", "POST"];
  if (rest.length === 1 && rest[0] === "tasks") return ["GET"];
  if (rest[0] !== "tasks" || !isTaskId(rest[1] ?? "")) return null;
  if (rest.length === 2) return ["GET"];
  if (rest.length === 3 && rest[2] === "plan") return ["GET"];
  if (rest.length === 3 && rest[2] === "cancel") return ["POST"];
  return null;
}

const EXECUTION_ID = /^exec_[0-9a-f]{32}$/;

/** Lista fechada das rotas de execução (5B.7). */
function executionRouteMethods(path: string): readonly ChatMethod[] | null {
  const parts = path.split("/");
  if (parts[1] !== "api") return null;
  // /api/conversations/:cid/tasks/:tid/executions
  if (parts.length === 7 && parts[2] === "conversations" && isConversationId(parts[3] ?? "") && parts[4] === "tasks" && isTaskId(parts[5] ?? "") && parts[6] === "executions") return ["GET", "POST"];
  if (parts[2] !== "executions" || !EXECUTION_ID.test(parts[3] ?? "")) return null;
  if (parts.length === 4) return ["GET"];
  if (parts.length === 5 && (parts[4] === "approve" || parts[4] === "cancel")) return ["POST"];
  return null;
}

/**
 * Caminho do runtime (sem o prefixo e sem consulta), ou `null` se o prefixo não for exato.
 * Caminho não canônico também é `null` (B-1): o http-proxy do Vite normaliza `//` e `\`
 * antes de encaminhar, então a guarda precisa decidir sobre o caminho que o runtime vai ver.
 */
function runtimePath(url: string | undefined): { path: string; hasQuery: boolean } | null {
  if (url === undefined || !url.startsWith(`${LOCAL_PROXY_PREFIX}/`)) return null;
  const rest = url.slice(LOCAL_PROXY_PREFIX.length);
  const cut = rest.search(/[?#]/);
  const path = cut < 0 ? rest : rest.slice(0, cut);
  if (!/^(\/[A-Za-z0-9_.-]+)+$/.test(path) || path.split("/").some((segment) => segment === "." || segment === "..")) return null;
  return { path, hasQuery: cut >= 0 };
}

/** Prefixos reservados ao chat: fora da lista fechada, são recusados (nunca observabilidade). */
function isChatNamespace(path: string): boolean {
  return path === "/api/conversations" || path.startsWith("/api/conversations/") || path === "/api/tasks" || path.startsWith("/api/tasks/") || path === "/api/executions" || path.startsWith("/api/executions/");
}

function isJsonContentType(value: string | undefined): boolean {
  return value !== undefined && /^application\/json(\s*;\s*charset="?utf-8"?)?$/i.test(value);
}

/**
 * Decide se o pedido pode passar pelo proxy e qual token o proxy injeta.
 * Usada pelo middleware (antes do proxy) e pelo `bypass` do próprio proxy.
 */
export function classifyProxyRequest(req: ProxyRequestLike, options: ProxyGuardOptions): ProxyDecision {
  const headers = req.headers;
  const host = single(headers.host);
  const origin = headers.origin;
  const site = headers["sec-fetch-site"];
  if (!host || single(headers[DASHBOARD_REQUEST_HEADER]) !== "1") return DENY;

  const target = runtimePath(req.url);
  // Caminho não canônico ou fora do prefixo: recusado (nem leitura).
  if (target === null) return DENY;
  const executionMethods = options.executionEnabled === true ? executionRouteMethods(target.path) : null;
  const chatMethods = executionMethods ?? chatRouteMethods(target.path);
  const maxBody = executionMethods !== null ? MAX_EXECUTION_BODY_BYTES : MAX_CHAT_BODY_BYTES;
  const expectedHost = options.port === undefined ? null : `127.0.0.1:${options.port}`;
  const expectedOrigin = expectedHost === null ? null : `http://${expectedHost}`;
  if (chatMethods === null) {
    // Espaço de nomes do chat fora da lista fechada (ID malformado, sufixo desconhecido,
    // `approve`...): recusado, para o token de leitura nunca ir a rota de chat (B-1).
    if (isChatNamespace(target.path)) return DENY;
    // Observabilidade (comportamento anterior): somente GET; origem derivada do Host,
    // que o `hostCheck` do Vite já restringe a loopback.
    if (req.method !== "GET") return DENY;
    if (origin !== undefined && single(origin) !== `http://${host}`) return DENY;
    if (site !== undefined && single(site) !== "same-origin") return DENY;
    // Stream com eventos de chat (token de escrita) só com a origem fixa do K9 (M-1);
    // fora dela, o stream continua aberto com o token de leitura (sem eventos de chat).
    const chatStream =
      target.path === "/api/events/stream" &&
      options.chatEnabled &&
      host === expectedHost &&
      (origin === undefined || single(origin) === expectedOrigin);
    return { allowed: true, token: chatStream ? "write" : "read", chat: false };
  }

  // Chat: só com o chat ligado e com a origem fixa conhecida (K9).
  if (!options.chatEnabled || expectedHost === null || expectedOrigin === null) return DENY;
  const method = req.method;
  if (method !== "GET" && method !== "POST") return DENY;
  if (!chatMethods.includes(method)) return DENY;
  if (host !== expectedHost) return DENY;
  if (method === "GET") {
    if (origin !== undefined && single(origin) !== expectedOrigin) return DENY;
    if (site !== undefined && single(site) !== "same-origin") return DENY;
    return { allowed: true, token: "write", chat: true };
  }
  // POST: Origin e Sec-Fetch-Site obrigatórios (K9), corpo JSON limitado.
  if (single(origin) !== expectedOrigin || single(site) !== "same-origin") return DENY;
  if (!isJsonContentType(single(headers["content-type"]))) return DENY;
  if (headers["transfer-encoding"] !== undefined) return DENY;
  const length = single(headers["content-length"]);
  if (length === undefined || !/^(0|[1-9][0-9]{0,5})$/.test(length) || Number(length) > maxBody) return DENY;
  if (target.hasQuery) return DENY;
  return { allowed: true, token: "write", chat: true };
}

/** Compatibilidade: regra das rotas de observabilidade (chat desligado). */
export function isAllowedProxyRequest(req: ProxyRequestLike): boolean {
  return classifyProxyRequest(req, { chatEnabled: false, port: undefined }).allowed;
}

export interface LoggerLike {
  error(msg: string, options?: unknown): void;
  warn(msg: string, options?: unknown): void;
  warnOnce(msg: string, options?: unknown): void;
}

/** Linha fixa que substitui os erros de proxy do Vite (K11). */
export const PROXY_ERROR_LINE = "[agentes] erro no proxy do runtime (detalhes omitidos)";
/** Cobre `http proxy error`, `ws proxy error`, `ws proxy socket error` e `ws proxy bypass error` (I-1). */
const PROXY_ERROR = /proxy (socket |bypass )?error/i;

/**
 * K11: o Vite registra erros de proxy com a URL do pedido (IDs de conversa e de
 * tarefa) e a pilha. No modo LOCAL, essas linhas viram um texto fixo, sem URL,
 * sem pilha e sem o objeto do erro. As demais mensagens passam inalteradas.
 */
export function withRedactedProxyErrors<T extends LoggerLike>(logger: T): T {
  const redact =
    (original: (msg: string, options?: unknown) => void) =>
    (msg: string, options?: unknown): void => {
      if (typeof msg === "string" && PROXY_ERROR.test(msg)) return original.call(logger, PROXY_ERROR_LINE, { timestamp: true });
      original.call(logger, msg, options);
    };
  logger.error = redact(logger.error);
  logger.warn = redact(logger.warn);
  logger.warnOnce = redact(logger.warnOnce);
  return logger;
}
