/**
 * Rotas HTTP do chat da 5A (ADR 0003 rev. 6, seções 4.3, 5.1, 5.3 e 5.4).
 *
 * Este módulo é **inteiramente síncrono** (sem `await`, temporizador, promessa
 * nem E/S; verificado por teste estático): casamento de rota, cabeçalhos das
 * escritas (etapa 5), consulta e cursor (etapa 6), JSON do corpo já lido
 * (etapa 7, parte síncrona) e despacho ao ChatService (etapas 8 a 11). A única
 * etapa assíncrona, a leitura do corpo com limite, fica no servidor HTTP; depois
 * dela nada mais cede o laço de eventos (seção 4.2, condição 1).
 *
 * As rotas só existem com `AGENTES_RUNTIME_CHAT_ENABLED=true`; o servidor nem
 * consulta este módulo com o chat desligado.
 */

import type { IncomingMessage } from "node:http";
import {
  CONVERSATION_PAGE_LIMIT,
  isIdempotencyKey,
  MESSAGE_PAGE_LIMIT,
  TASK_PAGE_LIMIT,
  TASK_STATES,
} from "../../../../packages/contracts/src/chat.ts";
import type { PageDto } from "../../../../packages/contracts/src/chat.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { ChatService } from "./chatService.ts";
import type { CursorCodec, CursorPosition, CursorRoute, CursorScope } from "./cursor.ts";
import type { WriteKind } from "./rateLimit.ts";

/** Corpo máximo de uma escrita (seção 5.4). */
export const MAX_CHAT_BODY_BYTES = 32 * 1024;

export type ChatRouteId = "conversations" | "conversation" | "messages" | "tasks" | "task" | "plan" | "cancel" | "all-tasks";

export interface ChatRouteMatch {
  id: ChatRouteId;
  /** Segmentos brutos do caminho; o formato só é validado na etapa 9 (posse). */
  conversationId: string | null;
  taskId: string | null;
}

/** Métodos de cada rota (seção 5.1). `approve` não é rota de chat na 5A **[BLOQ]**. */
const ROUTE_METHODS: Readonly<Record<ChatRouteId, readonly ("GET" | "POST")[]>> = Object.freeze({
  conversations: ["GET", "POST"],
  conversation: ["GET"],
  messages: ["GET", "POST"],
  tasks: ["GET"],
  task: ["GET"],
  plan: ["GET"],
  cancel: ["POST"],
  "all-tasks": ["GET"],
});

const SEGMENT = "([^/]+)";
const ROUTES: readonly [RegExp, ChatRouteId][] = [
  [/^\/api\/conversations$/, "conversations"],
  [new RegExp(`^/api/conversations/${SEGMENT}$`), "conversation"],
  [new RegExp(`^/api/conversations/${SEGMENT}/messages$`), "messages"],
  [new RegExp(`^/api/conversations/${SEGMENT}/tasks$`), "tasks"],
  [new RegExp(`^/api/conversations/${SEGMENT}/tasks/${SEGMENT}$`), "task"],
  [new RegExp(`^/api/conversations/${SEGMENT}/tasks/${SEGMENT}/plan$`), "plan"],
  [new RegExp(`^/api/conversations/${SEGMENT}/tasks/${SEGMENT}/cancel$`), "cancel"],
  [/^\/api\/tasks$/, "all-tasks"],
];

/** Etapa 2: rota de chat da lista fechada, ou `null` (o caminho segue o pipeline atual). */
export function matchChatRoute(path: string): ChatRouteMatch | null {
  for (const [pattern, id] of ROUTES) {
    const match = pattern.exec(path);
    if (match) return { id, conversationId: match[1] ?? null, taskId: match[2] ?? null };
  }
  return null;
}

export function allowedMethods(route: ChatRouteMatch): readonly string[] {
  return ROUTE_METHODS[route.id];
}

/** Balde de rate limiting de cada escrita (seção 5.4). */
export function writeKind(route: ChatRouteMatch): WriteKind {
  if (route.id === "conversations") return "conversation";
  if (route.id === "messages") return "message";
  return "cancel";
}

export interface WriteHeaders {
  idempotencyKey: string;
  /** Só no cancelamento. */
  ifMatch: number | null;
}

/** Cabeçalhos que o Node descartaria ou juntaria em silêncio se repetidos (K8). */
const SINGLE_WRITE_HEADERS = new Set(["content-type", "idempotency-key", "if-match"]);
const JSON_MEDIA_TYPE = /^application\/json(\s*;\s*charset="?utf-8"?)?$/i;
const IF_MATCH = /^"([1-9][0-9]{0,15})"$/;
const CONTENT_LENGTH = /^[0-9]{1,9}$/;

/** Etapa 5 (só POST), na ordem da seção 4.3. Lança `ChatError`. */
export function checkWriteHeaders(req: IncomingMessage, route: ChatRouteMatch, hasQuery: boolean): WriteHeaders & { contentLength: number } {
  const seen = new Set<string>();
  for (let index = 0; index < req.rawHeaders.length; index += 2) {
    const name = (req.rawHeaders[index] as string).toLowerCase();
    if (!SINGLE_WRITE_HEADERS.has(name)) continue;
    if (seen.has(name)) throw new ChatError("duplicate-header", 400);
    seen.add(name);
  }
  const contentType = req.headers["content-type"];
  if (typeof contentType !== "string" || !JSON_MEDIA_TYPE.test(contentType.trim())) throw new ChatError("unsupported-media-type", 415);
  if (req.headers["transfer-encoding"] !== undefined) throw new ChatError("invalid-header", 400);
  const rawLength = req.headers["content-length"];
  if (typeof rawLength !== "string" || !CONTENT_LENGTH.test(rawLength)) throw new ChatError("invalid-header", 400);
  const contentLength = Number(rawLength);
  if (contentLength > MAX_CHAT_BODY_BYTES) throw new ChatError("payload-too-large", 413);
  const key = req.headers["idempotency-key"];
  if (key === undefined) throw new ChatError("idempotency-key-required", 400);
  if (!isIdempotencyKey(key)) throw new ChatError("invalid-header", 400);
  let ifMatch: number | null = null;
  if (route.id === "cancel") {
    const raw = req.headers["if-match"];
    if (raw === undefined) throw new ChatError("version-required", 428);
    const match = IF_MATCH.exec(raw);
    const version = match ? Number(match[1]) : Number.NaN;
    if (!Number.isSafeInteger(version)) throw new ChatError("invalid-header", 400);
    ifMatch = version;
  }
  // Escritas não têm parâmetros de consulta.
  if (hasQuery) throw new ChatError("invalid-query", 400);
  return { idempotencyKey: key, ifMatch, contentLength };
}

export interface ListQuery {
  limit: number;
  position: CursorPosition | null;
  state: string | null;
  scope: CursorScope;
}

const LIST_ROUTES: Readonly<Partial<Record<ChatRouteId, { cursor: CursorRoute; limits: { min: number; max: number; default: number }; state: boolean }>>> = Object.freeze({
  conversations: { cursor: "conversations", limits: CONVERSATION_PAGE_LIMIT, state: false },
  messages: { cursor: "messages", limits: MESSAGE_PAGE_LIMIT, state: false },
  tasks: { cursor: "tasks", limits: TASK_PAGE_LIMIT, state: true },
  "all-tasks": { cursor: "all-tasks", limits: TASK_PAGE_LIMIT, state: true },
});

const LIMIT = /^[1-9][0-9]{0,2}$/;

/**
 * Etapa 6 (só GET): parâmetros, `limit` e cursor. Sem ajuste silencioso: valor
 * fora da faixa, repetido ou desconhecido → `400 invalid-query`. Devolve `null`
 * para rotas que não são listagens (e que não aceitam consulta).
 */
export function parseListQuery(route: ChatRouteMatch, search: URLSearchParams, cursors: CursorCodec): ListQuery | null {
  const spec = LIST_ROUTES[route.id];
  const keys = [...search.keys()];
  if (!spec) {
    if (keys.length > 0) throw new ChatError("invalid-query", 400);
    return null;
  }
  if (keys.length !== new Set(keys).size) throw new ChatError("invalid-query", 400);
  let limit = spec.limits.default;
  let state: string | null = null;
  let cursor: string | null = null;
  for (const [name, value] of search) {
    if (name === "limit") {
      if (!LIMIT.test(value) || Number(value) < spec.limits.min || Number(value) > spec.limits.max) throw new ChatError("invalid-query", 400);
      limit = Number(value);
    } else if (name === "state" && spec.state) {
      if (!(TASK_STATES as readonly string[]).includes(value)) throw new ChatError("invalid-query", 400);
      state = value;
    } else if (name === "cursor") {
      cursor = value;
    } else {
      throw new ChatError("invalid-query", 400);
    }
  }
  const scope: CursorScope = { route: spec.cursor, conversationId: route.conversationId, state };
  let position: CursorPosition | null = null;
  if (cursor !== null) {
    position = cursors.decode(scope, cursor);
    if (position === null) throw new ChatError("invalid-query", 400);
  }
  return { limit, position, state, scope };
}

export interface ChatResponse {
  status: number;
  body: unknown;
}

type TimeItem = { createdAt: string; id: string };

/** Depois da posição na ordem `createdAt` decrescente, desempate por `id` decrescente. */
const afterTime = (item: TimeItem, position: CursorPosition): boolean =>
  "createdAt" in position && (item.createdAt < position.createdAt || (item.createdAt === position.createdAt && item.id < position.id));

function page<T>(items: readonly T[], query: ListQuery, cursors: CursorCodec, positionOf: (item: T) => CursorPosition, after: (item: T, position: CursorPosition) => boolean): PageDto<T> {
  const remaining = query.position === null ? items : items.filter((item) => after(item, query.position!));
  const pageItems = remaining.slice(0, query.limit);
  const last = pageItems[pageItems.length - 1];
  const nextCursor = remaining.length > query.limit && last !== undefined ? cursors.encode(query.scope, positionOf(last)) : null;
  return { schemaVersion: "1.0", items: pageItems, nextCursor };
}

/** Etapas 9 a 11 das leituras. */
export function handleGet(service: ChatService, route: ChatRouteMatch, query: ListQuery | null, cursors: CursorCodec): ChatResponse {
  const cid = route.conversationId ?? "";
  const tid = route.taskId ?? "";
  const timePosition = (item: TimeItem): CursorPosition => ({ createdAt: item.createdAt, id: item.id });
  const byState = <T extends { state: string }>(items: T[]): T[] => (query?.state ? items.filter((item) => item.state === query.state) : items);
  switch (route.id) {
    case "conversations":
      return { status: 200, body: page(service.listConversations(), query!, cursors, timePosition, afterTime) };
    case "conversation":
      return { status: 200, body: service.getConversation(cid) };
    case "messages":
      return {
        status: 200,
        body: page(service.listMessages(cid), query!, cursors, (item) => ({ seq: item.seq }), (item, position) => "seq" in position && item.seq > position.seq),
      };
    case "tasks":
      return { status: 200, body: page(byState(service.listTasks(cid)), query!, cursors, timePosition, afterTime) };
    case "all-tasks":
      return { status: 200, body: page(byState(service.listAllTasks()), query!, cursors, timePosition, afterTime) };
    case "task":
      return { status: 200, body: service.getTask(cid, tid) };
    case "plan":
      return { status: 200, body: service.getPlan(cid, tid) };
    default:
      throw new ChatError("method-not-allowed", 405);
  }
}

/** Etapa 7 (parte síncrona): UTF-8 estrito e JSON. */
export function parseJsonBody(body: Buffer): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new ChatError("invalid-json", 400);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ChatError("invalid-json", 400);
  }
}

/** Etapas 7 (JSON) a 11 das escritas: o corpo já foi lido; daqui até a resposta nada é assíncrono. */
export function handlePost(service: ChatService, route: ChatRouteMatch, headers: WriteHeaders, body: Buffer): ChatResponse {
  const json = parseJsonBody(body);
  const cid = route.conversationId ?? "";
  switch (route.id) {
    case "conversations":
      return { status: 201, body: service.createConversation(json, headers.idempotencyKey) };
    case "messages":
      return { status: 201, body: service.sendMessage(cid, json, headers.idempotencyKey) };
    case "cancel":
      return { status: 200, body: service.cancelTask(cid, route.taskId ?? "", headers.ifMatch ?? 0, json, headers.idempotencyKey) };
    default:
      throw new ChatError("method-not-allowed", 405);
  }
}
