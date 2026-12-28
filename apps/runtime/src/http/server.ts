/**
 * API local do runtime: REST + SSE. Somente leitura com o chat desligado (padrão).
 *
 * Com `AGENTES_RUNTIME_CHAT_ENABLED=true` (ADR 0003 rev. 6, seções 4.3 e 5.1),
 * as rotas de chat da lista fechada (`../chat/chatRoutes.ts`) passam a existir,
 * exigem o token de escrita e seguem a ordem de processamento da seção 4.3;
 * o stream SSE aberto com o token de escrita recebe também `chat.message` e
 * `task.updated`; `/api/status` passa a 2.0. Desligado, nada disso existe e o
 * pipeline abaixo é exatamente o anterior (K1).
 *
 * Defesas (ordem de aplicação):
 * 1. cabeçalhos de segurança em todas as respostas;
 * 2. `Host` precisa ser o endereço de loopback da porta em uso (anti DNS rebinding);
 * 3. `Origin`, quando presente, precisa estar na lista configurada (CORS só para ela);
 * 4. somente GET (e OPTIONS de preflight); corpo de requisição é recusado;
 * 5. token Bearer obrigatório (comparação em tempo constante), exceto em /health;
 * 6. consulta (query) só onde documentada, com validação estrita.
 *
 * Rotas:
 *   GET /health                     sem autenticação; não revela dados
 *   GET /api/agents                 metadados públicos do catálogo (sem instruções)
 *   GET /api/agents/:id             idem, um agente
 *   GET /api/state                  AgentsSnapshotDto (packages/contracts)
 *   GET /api/status                 RuntimeStatusDto: saúde, capacidade e postura de segurança
 *   GET /api/events?after=&limit=   eventos gravados no Event Store
 *   GET /api/events/stream          SSE: `agents.snapshot` e `heartbeat`
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  AGENT_STATUSES,
  API_SCHEMA_VERSION,
  SCHEMA_VERSION,
  SECURITY_POSTURE,
  SECURITY_POSTURE_V2,
  SSE_EVENT_NAMES,
  STATUS_SCHEMA_VERSION,
  STATUS_V2_SCHEMA_VERSION,
  parseRuntimeStatus,
  parseRuntimeStatusV2,
} from "../../../../packages/contracts/src/index.ts";
import type { AgentStatus, ModelGatewayStatusDto, RuntimeStatusDto, RuntimeStatusV2Dto } from "../../../../packages/contracts/src/index.ts";
import type { RuntimeCatalog } from "../catalog.ts";
import { allowedMethods, checkWriteHeaders, handleGet, handlePost, matchChatRoute, MAX_CHAT_BODY_BYTES, parseListQuery, writeKind } from "../chat/chatRoutes.ts";
import type { ChatResponse, ChatRouteMatch } from "../chat/chatRoutes.ts";
import { ExecutionError } from "../execution/coordinator.ts";
import type { ExecutionCoordinator } from "../execution/coordinator.ts";
import { checkExecutionWriteHeaders, executionMethods, handleExecutionGet, handleExecutionPost, matchExecutionRoute } from "../execution/executionRoutes.ts";
import type { ExecutionRouteMatch } from "../execution/executionRoutes.ts";
import type { ChatService } from "../chat/chatService.ts";
import { MAX_CONVERSATIONS, MAX_TEXT_BYTES_TOTAL } from "../chat/conversationStore.ts";
import type { ConversationStore } from "../chat/conversationStore.ts";
import type { CursorCodec } from "../chat/cursor.ts";
import { MAX_IDEMPOTENCY_ENTRIES } from "../chat/idempotency.ts";
import type { IdempotencyStore } from "../chat/idempotency.ts";
import { createExecutionRateLimiter } from "../chat/rateLimit.ts";
import type { RateLimiter } from "../chat/rateLimit.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { UnitOfWork } from "../storage/unitOfWork.ts";
import type { RuntimeConfig } from "../config.ts";
import type { EventStore } from "../events/eventStore.ts";
import { MAX_EVENT_BYTES, MAX_LIST_LIMIT } from "../events/eventStore.ts";
import type { AgentStateStore } from "../state/agentState.ts";
import { RUNTIME_VERSION } from "../version.ts";

export interface HttpDependencies {
  config: RuntimeConfig;
  catalog: RuntimeCatalog;
  events: EventStore;
  state: AgentStateStore;
  /** Momento em que o runtime iniciou (para `startedAt` e `uptimeSeconds`). */
  startedAt: Date;
  /** Estado do Model Gateway (sem credenciais). */
  modelGateway: { status(): ModelGatewayStatusDto };
  now?: () => Date;
  /** Componentes do chat; presentes só com `AGENTES_RUNTIME_CHAT_ENABLED=true`. */
  chat?: ChatHttpDependencies | null;
  /** Coordinator do 5B; presente só com o chat E `AGENTES_RUNTIME_EXECUTION_ENABLED=true`. */
  execution?: ExecutionCoordinator | null;
}

export interface ChatHttpDependencies {
  service: ChatService;
  limiter: RateLimiter;
  cursors: CursorCodec;
  unitOfWork: UnitOfWork;
  conversations: ConversationStore;
  idempotency: IdempotencyStore;
  /** Valor do token de escrita (só para o digest; nunca registrado nem devolvido). */
  writeToken: string;
}

type TokenKind = "read" | "write" | null;

/** Timestamp UTC sem frações de segundo (formato exigido pelo contrato de status). */
export function isoSeconds(date: Date): string {
  return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

export interface RuntimeHttpServer {
  server: Server;
  /** Encerra streams SSE e conexões abertas. */
  closeStreams(): void;
  activeStreams(): number;
}

const MAX_URL_LENGTH = 2048;
const MAX_AUTH_HEADER_LENGTH = 1024;
/** Máximo de cabeçalhos aceitos; acima disso a requisição é recusada com 431. */
export const MAX_HEADER_COUNT = 64;
/** Cabeçalhos que não podem aparecer repetidos (o Node manteria só o primeiro). */
const SINGLE_HEADERS = new Set(["host", "origin", "authorization", "content-length", "transfer-encoding"]);
/** Limite do buffer de saída de um stream SSE antes de encerrá-lo (cliente lento ou parado). */
export const MAX_SSE_BUFFER_BYTES = 1024 * 1024;
const AGENT_ROUTE = /^\/api\/agents\/([a-z][a-z0-9-]{0,63})$/;

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-site",
  "Cache-Control": "no-store",
};

/**
 * R-05: a resposta saiu antes de o corpo anunciado ser lido (recusa antecipada). A conexão é
 * fechada depois da resposta, em vez de esperar o restante do corpo até o `requestTimeout`.
 */
function hasUnreadBody(req: IncomingMessage | undefined): boolean {
  if (req === undefined || req.complete) return false;
  const length = req.headers["content-length"];
  return (length !== undefined && length !== "0") || req.headers["transfer-encoding"] !== undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...(hasUnreadBody(res.req) ? { Connection: "close" } : {}),
    ...extraHeaders,
  });
  res.end(payload);
}

const sendError = (res: ServerResponse, status: number, error: string, extraHeaders: Record<string, string> = {}): void =>
  sendJson(res, status, { error }, extraHeaders);

function publicAgent(agent: RuntimeCatalog["agents"][number]) {
  const { instructions: _instructions, ...metadata } = agent;
  return metadata;
}

function parseEventQuery(search: URLSearchParams): { after: number; limit: number } | null {
  let after = 0;
  let limit = 100;
  for (const [key, value] of search) {
    if (!/^\d{1,9}$/.test(value)) return null;
    if (key === "after") after = Number(value);
    else if (key === "limit" && Number(value) >= 1 && Number(value) <= MAX_LIST_LIMIT) limit = Number(value);
    else return null;
  }
  if ([...search.keys()].length !== new Set(search.keys()).size) return null;
  return { after, limit };
}

export function createRuntimeHttpServer(deps: HttpDependencies): RuntimeHttpServer {
  const { config, catalog, events, state, startedAt, modelGateway } = deps;
  const chat = deps.chat ?? null;
  const execution = chat === null ? null : (deps.execution ?? null);
  const now = deps.now ?? (() => new Date());
  /** Recusas desde o início (somente para /api/status local; nunca publicadas). */
  const rejected = { unauthorized: 0, hostNotAllowed: 0, originNotAllowed: 0, tooManyStreams: 0 };
  /** Recusas exclusivas do chat; só aparecem no status 2.0. */
  const chatRejected = { writeForbidden: 0, rateLimited: 0 };
  const tokenDigest = createHash("sha256").update(config.token.reveal(), "utf8").digest();
  const writeDigest = chat ? createHash("sha256").update(chat.writeToken, "utf8").digest() : null;
  const streams = new Set<() => void>();
  // R-05: `connectionsCheckingInterval` padrão do Node é 30 s; com 2 s, `headersTimeout` e
  // `requestTimeout` passam a valer perto do valor nominal (conexões lentas liberam a vaga antes).
  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 15_000, headersTimeout: 10_000, connectionsCheckingInterval: 2_000 });
  // O Node trunca cabeçalhos acima de maxHeadersCount; com o dobro do limite
  // aceito, um excesso fica visível em rawHeaders e é recusado (431).
  server.maxHeadersCount = MAX_HEADER_COUNT * 2;
  // Conexões além do limite são encerradas pelo Node ao serem aceitas (sem resposta HTTP).
  server.maxConnections = config.maxConnections;

  function allowedHosts(): Set<string> {
    const port = (server.address() as AddressInfo | null)?.port;
    return new Set(["127.0.0.1", "localhost", "[::1]"].map((host) => `${host}:${port}`));
  }

  /**
   * Tipo do token apresentado (seção 5.5): cada rota aceita um único tipo, exceto
   * o stream SSE. Sem chat não existe token de escrita e o resultado é só
   * `read` ou `null`, como antes. Comparações em tempo constante.
   */
  function tokenKind(header: string | undefined): TokenKind {
    if (typeof header !== "string" || header.length > MAX_AUTH_HEADER_LENGTH) return null;
    const match = /^Bearer ([\x21-\x7e]+)$/i.exec(header);
    if (!match) return null;
    const candidate = createHash("sha256").update(match[1] as string, "utf8").digest();
    const isRead = timingSafeEqual(candidate, tokenDigest);
    const isWrite = writeDigest !== null && timingSafeEqual(candidate, writeDigest);
    return isRead ? "read" : isWrite ? "write" : null;
  }

  function openStream(req: IncomingMessage, res: ServerResponse, kind: TokenKind): void {
    if (streams.size >= config.maxSseClients) {
      rejected.tooManyStreams += 1;
      return sendError(res, 503, "too-many-streams", { "Retry-After": "5" });
    }
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (event: string, data: unknown): void => {
      if (closed) return;
      // Cliente que não lê: o buffer de saída não cresce sem limite; o stream é encerrado.
      if (res.writableLength > MAX_SSE_BUFFER_BYTES) return close(true);
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    let closed = false;
    res.write("retry: 5000\n\n");
    send(SSE_EVENT_NAMES.agentsSnapshot, state.snapshot());
    const unsubscribeState = state.subscribe((snapshot) => send(SSE_EVENT_NAMES.agentsSnapshot, snapshot));
    // Eventos de chat só para streams abertos com o token de escrita (seção 5.1);
    // o ChatService os emite só na fase 4, depois da publicação integral.
    const unsubscribeChat = chat !== null && kind === "write" ? chat.service.subscribe((event) => send(event.name, event.data)) : () => {};
    // 5B: estado das execuções (metadados; nada de conteúdo) só para o token de escrita.
    const unsubscribeExecution = execution !== null && kind === "write" ? execution.subscribe((dto) => send(SSE_EVENT_NAMES.executionUpdated, dto)) : () => {};
    const unsubscribe = (): void => {
      unsubscribeState();
      unsubscribeChat();
      unsubscribeExecution();
    };
    const heartbeat = setInterval(() => send(SSE_EVENT_NAMES.heartbeat, { at: new Date().toISOString() }), config.heartbeatMs);
    heartbeat.unref();
    function close(destroy = false): void {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(closeStream);
      // Cliente parado: o buffer pendente não pode ficar retido; a conexão é destruída.
      if (destroy) res.destroy();
      else if (!res.writableEnded) res.end();
    }
    const closeStream = (): void => close(false);
    streams.add(closeStream);
    req.on("close", closeStream);
    res.on("error", () => close(true));
  }

  function buildStatus(openConnections: number): RuntimeStatusDto | RuntimeStatusV2Dto {
    const current = now();
    const snapshot = state.snapshot();
    const byStatus = Object.fromEntries(AGENT_STATUSES.map((status) => [status, 0])) as Record<AgentStatus, number>;
    for (const agent of snapshot.agents) byStatus[agent.status] += 1;
    const common = {
      runtime: {
        version: RUNTIME_VERSION,
        apiSchemaVersion: API_SCHEMA_VERSION,
        eventSchemaVersion: SCHEMA_VERSION,
        startedAt: isoSeconds(startedAt),
        now: isoSeconds(current),
        uptimeSeconds: Math.max(0, Math.floor((current.getTime() - startedAt.getTime()) / 1000)),
      },
      agents: { total: snapshot.agents.length, byStatus },
      events: { stored: events.size(), capacity: config.maxEvents, maxEventBytes: MAX_EVENT_BYTES },
      streams: { active: streams.size, max: config.maxSseClients },
      connections: { open: openConnections, max: config.maxConnections },
      modelGateway: modelGateway.status(),
    };
    // O runtime nunca emite um status que o próprio contrato rejeitaria (por
    // exemplo, uma postura de segurança diferente da que a versão admite).
    if (chat === null) {
      return parseRuntimeStatus({
        schemaVersion: STATUS_SCHEMA_VERSION,
        ...common,
        rejected: { ...rejected },
        security: { ...SECURITY_POSTURE, isolation: config.isolationEnabled ? "enabled" : "disabled" },
      });
    }
    // Status 2.0 (seção 12.2): só contagens do chat; nenhum texto, título ou ID.
    const usage = chat.conversations.usage();
    return parseRuntimeStatusV2({
      schemaVersion: STATUS_V2_SCHEMA_VERSION,
      ...common,
      rejected: { ...rejected, ...chatRejected },
      security: { ...SECURITY_POSTURE_V2 },
      chat: {
        mode: chat.unitOfWork.failClosedReason() === null ? "normal" : "fail-closed",
        conversations: { stored: usage.conversations, capacity: MAX_CONVERSATIONS },
        textBytes: { stored: usage.textBytes, capacity: MAX_TEXT_BYTES_TOTAL },
        idempotency: { stored: chat.idempotency.size(), capacity: MAX_IDEMPOTENCY_ENTRIES },
      },
    });
  }

  function sendChatError(res: ServerResponse, error: unknown): void {
    if (res.headersSent) return void res.destroy();
    // Só o código estável do domínio; nada de texto, pilha ou valores recebidos.
    if (error instanceof ChatError) return sendError(res, error.status, error.code);
    sendError(res, 500, "internal-error");
  }

  const respond = (res: ServerResponse, result: ChatResponse): void => sendJson(res, result.status, result.body);

  /** Etapa 7: leitura do corpo com limite (a única etapa assíncrona; seção 4.2, condição 1). */
  function readBody(req: IncomingMessage, expected: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > expected || size > MAX_CHAT_BODY_BYTES) return reject(new ChatError("payload-too-large", 413));
        chunks.push(chunk);
      });
      req.on("end", () => (size === expected ? resolve(Buffer.concat(chunks)) : reject(new ChatError("invalid-json", 400))));
      req.on("error", reject);
    });
  }

  function sendExecutionError(res: ServerResponse, error: unknown): void {
    if (res.headersSent) return void res.destroy();
    if (error instanceof ExecutionError) return sendError(res, error.status, error.code);
    sendChatError(res, error);
  }

  const executionLimiter = createExecutionRateLimiter();

  /** Rotas de execução do 5B: mesmo pipeline das rotas de chat (método, só token de escrita, falha fechada, limite de taxa, cabeçalhos, corpo). */
  function routeExecution(req: IncomingMessage, res: ServerResponse, chatDeps: ChatHttpDependencies, coordinator: ExecutionCoordinator, match: ExecutionRouteMatch, hasQuery: boolean): void {
    const methods = executionMethods(match);
    if (!methods.includes(req.method ?? "")) return sendError(res, 405, "method-not-allowed", { Allow: methods.join(", ") });
    const isPost = req.method === "POST";
    if (!isPost) {
      const contentLength = req.headers["content-length"];
      if ((contentLength !== undefined && contentLength !== "0") || req.headers["transfer-encoding"] !== undefined) return sendError(res, 400, "body-not-allowed");
    }
    const kind = tokenKind(req.headers.authorization);
    if (kind === null) {
      rejected.unauthorized += 1;
      return sendError(res, 401, "unauthorized", { "WWW-Authenticate": 'Bearer realm="agentes-runtime"' });
    }
    if (kind !== "write") {
      chatRejected.writeForbidden += 1;
      return sendError(res, 403, "write-forbidden");
    }
    // Falha fechada do chat: nada novo é preparado, aprovado nem lido. Cancelar continua possível:
    // só PARA trabalho e não usa os armazenamentos do chat (auditoria de 2026-12-28; antes, uma
    // execução ativa só parava encerrando o runtime).
    if (match.id !== "cancel" && chatDeps.unitOfWork.failClosedReason() !== null) return sendError(res, 503, "storage-inconsistent");
    try {
      if (!isPost) return respond(res, handleExecutionGet(coordinator, match, hasQuery));
      // Cancelar tem cota própria: nenhuma outra escrita impede de parar uma execução (PD-10).
      const decision = executionLimiter.take(match.id === "cancel" ? "cancel" : "start", now().getTime());
      if (!decision.ok) {
        chatRejected.rateLimited += 1;
        return sendError(res, 429, "rate-limited", { "Retry-After": String(decision.retryAfterSeconds) });
      }
      const contentLength = checkExecutionWriteHeaders(req, hasQuery);
      readBody(req, contentLength).then(
        (body) => {
          if (res.writableEnded || res.destroyed) return;
          try {
            respond(res, handleExecutionPost(coordinator, match, body));
          } catch (error) {
            sendExecutionError(res, error);
          }
        },
        (error: unknown) => {
          if (!res.writableEnded && !res.destroyed) sendExecutionError(res, error);
        },
      );
    } catch (error) {
      sendExecutionError(res, error);
    }
  }

  /** Rotas de chat: etapas 2 a 11 da seção 4.3 (a etapa 1 já foi aplicada). */
  function routeChat(req: IncomingMessage, res: ServerResponse, chatDeps: ChatHttpDependencies, match: ChatRouteMatch, url: URL, hasQuery: boolean): void {
    // Etapa 2: método.
    const methods = allowedMethods(match);
    if (!methods.includes(req.method ?? "")) return sendError(res, 405, "method-not-allowed", { Allow: methods.join(", ") });
    const isPost = req.method === "POST";
    if (!isPost) {
      const contentLength = req.headers["content-length"];
      if ((contentLength !== undefined && contentLength !== "0") || req.headers["transfer-encoding"] !== undefined) return sendError(res, 400, "body-not-allowed");
    }
    // Etapa 3: autenticação; só o token de escrita.
    const kind = tokenKind(req.headers.authorization);
    if (kind === null) {
      rejected.unauthorized += 1;
      return sendError(res, 401, "unauthorized", { "WWW-Authenticate": 'Bearer realm="agentes-runtime"' });
    }
    if (kind !== "write") {
      chatRejected.writeForbidden += 1;
      return sendError(res, 403, "write-forbidden");
    }
    // Falha fechada do chat (seção 4.2): toda rota de chat → 503, antes do rate limit e das demais validações.
    if (chatDeps.unitOfWork.failClosedReason() !== null) return sendError(res, 503, "storage-inconsistent");
    try {
      if (!isPost) {
        // Etapa 6, depois 9 a 11.
        const query = parseListQuery(match, url.searchParams, chatDeps.cursors);
        return respond(res, handleGet(chatDeps.service, match, query, chatDeps.cursors));
      }
      // Etapa 4: rate limit antes de ler o corpo.
      const decision = chatDeps.limiter.take(writeKind(match), now().getTime());
      if (!decision.ok) {
        chatRejected.rateLimited += 1;
        return sendError(res, 429, "rate-limited", { "Retry-After": String(decision.retryAfterSeconds) });
      }
      // Etapa 5: cabeçalhos.
      const headers = checkWriteHeaders(req, match, hasQuery);
      // Etapa 7 (leitura); daqui em diante, tudo síncrono até a resposta.
      readBody(req, headers.contentLength).then(
        (body) => {
          if (res.writableEnded || res.destroyed) return;
          try {
            respond(res, handlePost(chatDeps.service, match, headers, body));
          } catch (error) {
            sendChatError(res, error);
          }
        },
        (error: unknown) => {
          if (!res.writableEnded && !res.destroyed) sendChatError(res, error);
        },
      );
    } catch (error) {
      sendChatError(res, error);
    }
  }

  function sendStatus(res: ServerResponse): void {
    server.getConnections((error, open) => {
      if (res.writableEnded || res.destroyed) return;
      try {
        if (error) throw error;
        sendJson(res, 200, buildStatus(open));
      } catch {
        // Sem detalhes na resposta.
        if (!res.headersSent) sendError(res, 500, "internal-error");
        else res.destroy();
      }
    });
  }

  function route(req: IncomingMessage, res: ServerResponse): void {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

    if (req.rawHeaders.length / 2 > MAX_HEADER_COUNT) return sendError(res, 431, "too-many-headers");
    const seen = new Set<string>();
    for (let index = 0; index < req.rawHeaders.length; index += 2) {
      const name = (req.rawHeaders[index] as string).toLowerCase();
      if (SINGLE_HEADERS.has(name)) {
        if (seen.has(name)) return sendError(res, 400, "duplicate-header");
        seen.add(name);
      }
    }

    const host = req.headers.host?.toLowerCase();
    if (!host || !allowedHosts().has(host)) {
      rejected.hostNotAllowed += 1;
      return sendError(res, 403, "host-not-allowed");
    }

    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!config.allowedOrigins.includes(origin)) {
        rejected.originNotAllowed += 1;
        return sendError(res, 403, "origin-not-allowed");
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }

    const rawUrl = req.url ?? "";
    if (rawUrl.length > MAX_URL_LENGTH) return sendError(res, 414, "url-too-long");
    if (!rawUrl.startsWith("/")) return sendError(res, 400, "invalid-request-target");
    let url: URL;
    try {
      url = new URL(rawUrl, "http://runtime.invalid");
    } catch {
      return sendError(res, 400, "invalid-request-target");
    }
    const path = url.pathname;
    // Recusa caminhos não canônicos (`/../x`, `/a/./b`, `%2e%2e`, `//x`): o caminho
    // recebido precisa ser exatamente o caminho normalizado. Vale também para OPTIONS.
    const rawPath = rawUrl.split(/[?#]/, 1)[0];
    if (rawPath !== path || /%2e|%2f|%5c/i.test(rawPath) || path.includes("//")) return sendError(res, 400, "non-canonical-path");
    const hasQuery = url.search.length > 0;

    if (req.method === "OPTIONS") {
      if (origin === undefined || req.headers["access-control-request-method"] !== "GET") return sendError(res, 403, "preflight-not-allowed");
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET",
        "Access-Control-Allow-Headers": "Authorization",
        "Access-Control-Max-Age": "600",
      });
      return void res.end();
    }
    // Etapa 2 (só com o chat ligado): rota de chat da lista fechada. Qualquer outro
    // caminho, inclusive `/api/chat` e `.../approve`, segue o pipeline atual.
    // 5B: rotas de execução, só com o chat e o flag de execução ligados.
    const executionRoute = execution !== null ? matchExecutionRoute(path) : null;
    if (chat !== null && execution !== null && executionRoute !== null) return routeExecution(req, res, chat, execution, executionRoute, hasQuery);
    const chatRoute = chat !== null ? matchChatRoute(path) : null;
    if (chat !== null && chatRoute !== null) return routeChat(req, res, chat, chatRoute, url, hasQuery);
    if (req.method !== "GET") return sendError(res, 405, "method-not-allowed", { Allow: "GET, OPTIONS" });

    const contentLength = req.headers["content-length"];
    if ((contentLength !== undefined && contentLength !== "0") || req.headers["transfer-encoding"] !== undefined) {
      return sendError(res, 400, "body-not-allowed");
    }

    if (path === "/health") {
      if (hasQuery) return sendError(res, 400, "query-not-allowed");
      return sendJson(res, 200, { status: "ok" });
    }

    // Rotas de observabilidade: só o token de leitura. O stream aceita também o de escrita.
    const kind = tokenKind(req.headers.authorization);
    if (kind !== "read" && !(kind === "write" && path === "/api/events/stream")) {
      rejected.unauthorized += 1;
      return sendError(res, 401, "unauthorized", { "WWW-Authenticate": 'Bearer realm="agentes-runtime"' });
    }

    if (path === "/api/events") {
      const query = parseEventQuery(url.searchParams);
      if (!query) return sendError(res, 400, "invalid-query");
      return sendJson(res, 200, { total: events.size(), events: events.list(query) });
    }
    if (hasQuery) return sendError(res, 400, "query-not-allowed");

    if (path === "/api/agents") return sendJson(res, 200, { agents: catalog.agents.map(publicAgent) });
    if (path === "/api/state") return sendJson(res, 200, state.snapshot());
    if (path === "/api/status") return sendStatus(res);
    if (path === "/api/events/stream") return openStream(req, res, kind);

    const agentMatch = AGENT_ROUTE.exec(path);
    if (agentMatch) {
      const agent = catalog.get(agentMatch[1] as string);
      return agent ? sendJson(res, 200, { agent: publicAgent(agent) }) : sendError(res, 404, "agent-not-found");
    }
    return sendError(res, 404, "not-found");
  }

  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    try {
      route(req, res);
    } catch {
      // Sem detalhes na resposta: nada de pilha, caminhos ou configuração.
      if (!res.headersSent) sendError(res, 500, "internal-error");
      else res.destroy();
    }
  });
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    else socket.destroy();
  });

  return {
    server,
    closeStreams(): void {
      for (const close of [...streams]) close();
    },
    activeStreams: () => streams.size,
  };
}
