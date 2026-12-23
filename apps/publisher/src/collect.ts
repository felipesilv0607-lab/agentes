/**
 * Coleta somente das rotas autorizadas do runtime local (todas GET):
 * `/health`, `/api/agents`, `/api/state`, `/api/status` e `/api/events`.
 * Cada resposta é tratada como NÃO CONFIÁVEL: limite de tamanho, tempo-limite
 * e validação pelo parser do contrato antes de qualquer uso.
 */

import { MAX_EVENTS_PAGE, parseAgentsSnapshot, parseEventsPage, parseRuntimeStatus } from "../../../packages/contracts/src/index.ts";
import type { AgentsSnapshotDto, RuntimeStatusDto, StoredEventDto } from "../../../packages/contracts/src/index.ts";
import { PublisherError } from "./config.ts";
import type { PublisherConfig } from "./config.ts";

export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Teto de eventos lidos (igual à capacidade padrão do Event Store). */
export const MAX_COLLECTED_EVENTS = 10_000;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** Origem dos eventos de planejamento do chat (5A; runtime: `tasks/taskManager.ts`). */
export const PLANNING_EVENT_SOURCE = "agentes://runtime/planning";
/**
 * Esquema reservado às origens internas do runtime (planejamento, execução,
 * conversas). SR-6 / 5B-1 (2026-12-23): a recusa deixou de ser só da origem
 * `planning` e passou a cobrir TODO o espaço `agentes:` (sem caixa). Uma origem
 * nova do runtime (ex.: `agentes://runtime/execution`) nasce recusada; liberar
 * alguma exige mudar esta função e o teste de regressão.
 */
export function isInternalRuntimeSource(source: string): boolean {
  return source.slice(0, 8).toLowerCase() === "agentes:";
}
/** Mensagem da falha fechada (ADR 0003 rev. 6, seção 12.2). */
export const PLANNING_UNAVAILABLE =
  "publicação indisponível com o chat ativo ou com eventos de planejamento; reinicie o runtime sem `AGENTES_RUNTIME_CHAT_ENABLED`";

export interface CollectedData {
  catalogIds: string[];
  state: AgentsSnapshotDto;
  status: RuntimeStatusDto;
  events: StoredEventDto[];
}

async function getJson(config: PublisherConfig, fetchImpl: FetchLike, route: string, authenticated = true): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(`${config.runtimeUrl}${route}`, {
      method: "GET",
      headers: authenticated ? { authorization: `Bearer ${config.token}`, accept: "application/json" } : { accept: "application/json" },
      signal: AbortSignal.timeout(config.timeoutMs),
      redirect: "error",
    });
  } catch {
    throw new PublisherError(`runtime indisponível em ${route} (o runtime precisa estar em execução)`);
  }
  if (response.status === 401) throw new PublisherError("token recusado pelo runtime (AGENTES_RUNTIME_TOKEN)");
  if (response.status !== 200) throw new PublisherError(`resposta inesperada do runtime em ${route}: HTTP ${response.status}`);
  const reader = response.body?.getReader();
  if (!reader) throw new PublisherError(`resposta vazia em ${route}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new PublisherError(`resposta grande demais em ${route}`);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new PublisherError(`resposta não é JSON em ${route}`);
  }
}

function validated<T>(route: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new PublisherError(`resposta de ${route} rejeitada pelo contrato: ${error instanceof Error ? error.message : "erro"}`);
  }
}

export async function collect(config: PublisherConfig, fetchImpl: FetchLike = (input, init) => fetch(input, init)): Promise<CollectedData> {
  const health = await getJson(config, fetchImpl, "/health", false);
  if (JSON.stringify(health) !== '{"status":"ok"}') throw new PublisherError("runtime não está saudável (/health)");

  const agentsRaw = await getJson(config, fetchImpl, "/api/agents");
  const catalogIds = validated("/api/agents", () => {
    if (!agentsRaw || typeof agentsRaw !== "object" || !Array.isArray((agentsRaw as { agents?: unknown }).agents)) throw new Error("agents ausente");
    const ids = (agentsRaw as { agents: unknown[] }).agents.map((agent) => (agent && typeof agent === "object" ? (agent as { id?: unknown }).id : undefined));
    if (ids.length === 0 || ids.length > 64 || !ids.every((id): id is string => typeof id === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(id))) throw new Error("ids inválidos");
    if (new Set(ids).size !== ids.length) throw new Error("ids duplicados");
    return ids;
  });

  const stateRaw = await getJson(config, fetchImpl, "/api/state");
  const state = validated("/api/state", () => parseAgentsSnapshot(stateRaw, catalogIds));
  if (state.agents.map((agent) => agent.id).join(",") !== catalogIds.join(",")) throw new PublisherError("estado e catálogo do runtime divergem");

  const statusRaw = await getJson(config, fetchImpl, "/api/status");
  // Seção 12.2 (V21): status 2.0 = chat ativo no runtime; falha fechada com a mensagem fixa.
  if (statusRaw && typeof statusRaw === "object" && (statusRaw as { schemaVersion?: unknown }).schemaVersion === "2.0") throw new PublisherError(PLANNING_UNAVAILABLE);
  const status = validated("/api/status", () => parseRuntimeStatus(statusRaw));

  const events: StoredEventDto[] = [];
  let after = 0;
  for (;;) {
    const route = `/api/events?after=${after}&limit=${MAX_EVENTS_PAGE}`;
    const pageRaw = await getJson(config, fetchImpl, route);
    const page = validated("/api/events", () => parseEventsPage(pageRaw));
    // Seção 12.2 e SR-6: nenhum dado de planejamento, execução ou conversa é publicado; um único evento interrompe a coleta.
    if (page.events.some((stored) => isInternalRuntimeSource(stored.event.source))) throw new PublisherError(PLANNING_UNAVAILABLE);
    events.push(...page.events);
    if (events.length > MAX_COLLECTED_EVENTS) throw new PublisherError("eventos demais para um snapshot");
    if (page.events.length < MAX_EVENTS_PAGE || events.length >= page.total) break;
    after = (page.events[page.events.length - 1] as StoredEventDto).sequence;
  }
  return { catalogIds, state, status, events };
}
