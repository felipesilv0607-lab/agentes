/**
 * Rotas HTTP de execução do 5B (ADR 0004 rev. 2, SR-1; 5B.7). Só existem com
 * `AGENTES_RUNTIME_CHAT_ENABLED=true` E `AGENTES_RUNTIME_EXECUTION_ENABLED=true`, e
 * passam pelo mesmo pipeline das rotas de chat no servidor: Host e Origin conferidos,
 * só o token de escrita, limite de taxa, cabeçalhos e corpo limitado.
 *
 *   GET  /api/conversations/:cid/tasks/:tid/executions   execução mais recente da tarefa
 *   POST /api/conversations/:cid/tasks/:tid/executions   { agentId } → prepara (awaiting-approval)
 *   GET  /api/executions/:eid                            estado atual
 *   POST /api/executions/:eid/approve                    { bindingHash, code } (Z22)
 *   POST /api/executions/:eid/cancel                     {}
 *
 * O aprovador é a SESSÃO (token de escrita + código mostrado só no terminal), nunca um
 * campo do corpo. Com o portão da S20 fechado, `approve` responde 423
 * `execution-gate-closed` e nada executa.
 *
 * Módulo síncrono: nenhuma E/S, temporizador nem promessa.
 */

import type { IncomingMessage } from "node:http";

import { isExecutionId } from "../../../../packages/contracts/src/execution.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { ExecutionCoordinator } from "./coordinator.ts";

/** Corpo máximo das escritas de execução (só ids, hash e código). */
export const MAX_EXECUTION_BODY_BYTES = 4 * 1024;

export type ExecutionRouteId = "task-executions" | "execution" | "approve" | "cancel";

export interface ExecutionRouteMatch {
  readonly id: ExecutionRouteId;
  readonly conversationId: string | null;
  readonly taskId: string | null;
  readonly executionId: string | null;
}

const SEGMENT = "([^/]+)";
const ROUTES: readonly [RegExp, ExecutionRouteId][] = [
  [new RegExp(`^/api/conversations/${SEGMENT}/tasks/${SEGMENT}/executions$`), "task-executions"],
  [new RegExp(`^/api/executions/${SEGMENT}$`), "execution"],
  [new RegExp(`^/api/executions/${SEGMENT}/approve$`), "approve"],
  [new RegExp(`^/api/executions/${SEGMENT}/cancel$`), "cancel"],
];

const METHODS: Readonly<Record<ExecutionRouteId, readonly string[]>> = Object.freeze({
  "task-executions": ["GET", "POST"],
  execution: ["GET"],
  approve: ["POST"],
  cancel: ["POST"],
});

export function matchExecutionRoute(path: string): ExecutionRouteMatch | null {
  for (const [pattern, id] of ROUTES) {
    const match = pattern.exec(path);
    if (match === null) continue;
    return id === "task-executions"
      ? { id, conversationId: match[1] ?? null, taskId: match[2] ?? null, executionId: null }
      : { id, conversationId: null, taskId: null, executionId: match[1] ?? null };
  }
  return null;
}

export const executionMethods = (route: ExecutionRouteMatch): readonly string[] => METHODS[route.id];

const JSON_MEDIA_TYPE = /^application\/json(\s*;\s*charset="?utf-8"?)?$/i;
const CONTENT_LENGTH = /^[0-9]{1,9}$/;

/** Cabeçalhos das escritas; devolve o tamanho do corpo. Lança `ChatError`. */
export function checkExecutionWriteHeaders(req: IncomingMessage, hasQuery: boolean): number {
  let contentTypes = 0;
  for (let index = 0; index < req.rawHeaders.length; index += 2) if ((req.rawHeaders[index] as string).toLowerCase() === "content-type") contentTypes += 1;
  if (contentTypes > 1) throw new ChatError("duplicate-header", 400);
  const contentType = req.headers["content-type"];
  if (typeof contentType !== "string" || !JSON_MEDIA_TYPE.test(contentType.trim())) throw new ChatError("unsupported-media-type", 415);
  if (req.headers["transfer-encoding"] !== undefined) throw new ChatError("invalid-header", 400);
  const raw = req.headers["content-length"];
  if (typeof raw !== "string" || !CONTENT_LENGTH.test(raw)) throw new ChatError("invalid-header", 400);
  const length = Number(raw);
  if (length > MAX_EXECUTION_BODY_BYTES) throw new ChatError("payload-too-large", 413);
  if (hasQuery) throw new ChatError("invalid-query", 400);
  return length;
}

export interface ExecutionResponse {
  readonly status: number;
  readonly body: unknown;
}

const id = (route: ExecutionRouteMatch): string => {
  if (!isExecutionId(route.executionId)) throw new ChatError("not-found", 404);
  return route.executionId;
};

export function handleExecutionGet(coordinator: ExecutionCoordinator, route: ExecutionRouteMatch, hasQuery: boolean): ExecutionResponse {
  if (hasQuery) throw new ChatError("invalid-query", 400);
  if (route.id === "execution") return { status: 200, body: coordinator.get(id(route)) };
  const latest = coordinator.latestForTask(route.conversationId ?? "", route.taskId ?? "");
  if (latest === null) throw new ChatError("not-found", 404);
  return { status: 200, body: latest };
}

function parseBody(body: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    throw new ChatError("invalid-json", 400);
  }
}

export function handleExecutionPost(coordinator: ExecutionCoordinator, route: ExecutionRouteMatch, body: Buffer): ExecutionResponse {
  const json = parseBody(body);
  const record = json !== null && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  if (record === null) throw new ChatError("invalid-request", 400);
  switch (route.id) {
    case "task-executions": {
      if (Object.keys(record).join(",") !== "agentId" || typeof record.agentId !== "string") throw new ChatError("invalid-request", 400);
      return { status: 201, body: coordinator.prepare(route.conversationId ?? "", route.taskId ?? "", record.agentId) };
    }
    case "approve":
      return { status: 200, body: coordinator.approve(id(route), record) };
    case "cancel":
      if (Object.keys(record).length !== 0) throw new ChatError("invalid-request", 400);
      return { status: 200, body: coordinator.cancel(id(route)) };
    default:
      throw new ChatError("method-not-allowed", 405);
  }
}
