/**
 * Contrato do snapshot público (versão 1.0) e do índice de publicações.
 *
 * O snapshot é a ÚNICA forma de dado do runtime que pode sair do computador do
 * desenvolvedor. Ele é montado pelo Publisher por lista de permissão, campo a
 * campo, e validado por este parser estrito antes de ser gravado; o dashboard
 * público valida de novo antes de exibir.
 *
 * Por construção, o contrato NÃO tem lugar para: `currentTask`, prompts,
 * payloads, IDs de eventos e tarefas, instruções, `writeScope`, caminhos,
 * hostname, PID, porta, tokens, credenciais, e-mails ou contadores de recusa.
 * Chaves desconhecidas (inclusive `__proto__`) são rejeitadas.
 *
 * Todos os horários são UTC arredondados ao minuto (`publishedAt` a 5 minutos),
 * para não expor a rotina exata do desenvolvedor.
 */

import { AGENT_STATUSES } from "./api.ts";
import type { AgentStatus } from "./api.ts";
import { ensure, EVENT_TYPES } from "./events.ts";
import type { EventType } from "./events.ts";
import { parseAgentStatusCounts, parseSecurityPosture, SECURITY_POSTURE } from "./status.ts";
import type { SecurityPostureDto } from "./status.ts";
import { ensureCount, ensureOneOf, exactKeys, isMinuteTimestamp, isSemver } from "./strict.ts";

/**
 * Horário de publicação: UTC arredondado a 5 min (ADR 0002, campos permitidos; revisão da PR #3,
 * B4). O Publisher já arredonda; o contrato agora recusa o que não estiver na grade, para que um
 * snapshot fora do Publisher não revele o minuto exato da rotina. Atividades continuam ao minuto.
 */
export function isPublishTimestamp(value: unknown): value is string {
  return isMinuteTimestamp(value) && Number(value.slice(14, 16)) % 5 === 0;
}

export const PUBLIC_SNAPSHOT_SCHEMA_VERSION = "1.0";
export const PUBLIC_SNAPSHOT_KIND = "agentes.public-snapshot";
export const PUBLIC_INDEX_KIND = "agentes.public-snapshot-index";
/** Tamanho máximo, em bytes UTF-8, de um snapshot serializado. */
export const MAX_PUBLIC_SNAPSHOT_BYTES = 64 * 1024;
/** Tamanho máximo, em bytes UTF-8, do índice serializado. */
export const MAX_PUBLIC_INDEX_BYTES = 256 * 1024;
export const MAX_PUBLIC_RECENT_EVENTS = 50;
export const MAX_PUBLIC_INDEX_ENTRIES = 200;
export const UPTIME_BANDS = ["<1h", "1-6h", "6-24h", "1-7d", ">7d"] as const;
export type UptimeBand = (typeof UPTIME_BANDS)[number];

export interface PublicSecurityPostureDto extends SecurityPostureDto {
  modelGateway: "enabled" | "disabled";
}

export interface PublicAgentDto {
  id: string;
  status: AgentStatus;
  lastActivityAt: string | null;
}

export interface PublicEventDto {
  type: EventType;
  occurredAt: string;
  /** Agente do catálogo que gerou o evento (`actor_agent_id`), ou `null`. */
  agentId: string | null;
}

export interface PublicSnapshotDto {
  schemaVersion: typeof PUBLIC_SNAPSHOT_SCHEMA_VERSION;
  kind: typeof PUBLIC_SNAPSHOT_KIND;
  publishedAt: string;
  source: { type: "runtime"; collector: "agentes-publisher"; collectorVersion: string };
  runtime: { stateAtPublish: "online"; version: string; apiSchemaVersion: "1.0"; uptimeBand: UptimeBand };
  security: PublicSecurityPostureDto;
  agents: PublicAgentDto[];
  events: { total: number; byType: Record<EventType, number>; recent: PublicEventDto[] };
}

export interface PublicIndexEntryDto {
  publishedAt: string;
  path: string;
  sha256: string;
  agentsByStatus: Record<AgentStatus, number>;
  eventsTotal: number;
}

export interface PublicSnapshotIndexDto {
  schemaVersion: typeof PUBLIC_SNAPSHOT_SCHEMA_VERSION;
  kind: typeof PUBLIC_INDEX_KIND;
  updatedAt: string;
  latest: string;
  entries: PublicIndexEntryDto[];
}

/** Caminho de um snapshot no repositório de dados: `snapshots/AAAA/MM/AAAAMMDDTHHMMSSZ.json`. */
export const PUBLIC_SNAPSHOT_PATH = /^snapshots\/(\d{4})\/(\d{2})\/(\d{4})(\d{2})\d{2}T\d{6}Z\.json$/;

export function isPublicSnapshotPath(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = PUBLIC_SNAPSHOT_PATH.exec(value);
  return match !== null && match[1] === match[3] && match[2] === match[4];
}

/** Caminho canônico do snapshot publicado em `publishedAt` (UTC, arredondado). */
export function publicSnapshotPathFor(publishedAt: string): string {
  ensure(isPublishTimestamp(publishedAt), "publishedAt inválido");
  const compact = publishedAt.replace(/[-:]/g, "");
  return `snapshots/${publishedAt.slice(0, 4)}/${publishedAt.slice(5, 7)}/${compact}`.replace(/Z$/, "Z.json");
}

function parseEventCounts(value: unknown): Record<EventType, number> {
  const raw = exactKeys(value, EVENT_TYPES, "events.byType");
  const counts = {} as Record<EventType, number>;
  for (const type of EVENT_TYPES) counts[type] = ensureCount(raw[type], `events.byType.${type}`);
  return counts;
}

/**
 * Valida e devolve uma cópia do snapshot público. `knownAgentIds` são os ids do
 * catálogo, na ordem do catálogo: o snapshot precisa conter exatamente esses
 * agentes, nessa ordem.
 */
export function parsePublicSnapshot(value: unknown, knownAgentIds: readonly string[]): PublicSnapshotDto {
  const raw = exactKeys(value, ["schemaVersion", "kind", "publishedAt", "source", "runtime", "security", "agents", "events"], "snapshot");
  ensure(raw.schemaVersion === PUBLIC_SNAPSHOT_SCHEMA_VERSION, "snapshot: schemaVersion não suportada");
  ensure(raw.kind === PUBLIC_SNAPSHOT_KIND, "snapshot: kind inválido");
  ensure(isPublishTimestamp(raw.publishedAt), "snapshot: publishedAt precisa ser UTC arredondado a 5 min");

  const source = exactKeys(raw.source, ["type", "collector", "collectorVersion"], "snapshot.source");
  ensure(source.type === "runtime", "snapshot.source.type inválido");
  ensure(source.collector === "agentes-publisher", "snapshot.source.collector inválido");
  ensure(isSemver(source.collectorVersion), "snapshot.source.collectorVersion inválida");

  const runtime = exactKeys(raw.runtime, ["stateAtPublish", "version", "apiSchemaVersion", "uptimeBand"], "snapshot.runtime");
  ensure(runtime.stateAtPublish === "online", "snapshot.runtime.stateAtPublish inválido");
  ensure(isSemver(runtime.version), "snapshot.runtime.version inválida");
  ensure(runtime.apiSchemaVersion === "1.0", "snapshot.runtime.apiSchemaVersion não suportada");
  const uptimeBand = ensureOneOf(runtime.uptimeBand, UPTIME_BANDS, "snapshot.runtime.uptimeBand");

  const securityRaw = exactKeys(raw.security, [...Object.keys(SECURITY_POSTURE), "modelGateway"], "snapshot.security");
  const { modelGateway, ...posture } = securityRaw;
  const security: PublicSecurityPostureDto = {
    ...parseSecurityPosture(posture, "snapshot.security"),
    modelGateway: ensureOneOf(modelGateway, ["enabled", "disabled"] as const, "snapshot.security.modelGateway"),
  };

  ensure(Array.isArray(raw.agents), "snapshot.agents precisa ser lista");
  ensure(raw.agents.length === knownAgentIds.length, "snapshot.agents precisa conter exatamente os agentes do catálogo");
  const agents = raw.agents.map((item: unknown, index: number): PublicAgentDto => {
    const agent = exactKeys(item, ["id", "status", "lastActivityAt"], `snapshot.agents[${index}]`);
    ensure(agent.id === knownAgentIds[index], `snapshot.agents[${index}]: agente fora do catálogo ou fora de ordem`);
    const status = ensureOneOf(agent.status, AGENT_STATUSES, `snapshot.agents[${index}].status`);
    ensure(agent.lastActivityAt === null || isMinuteTimestamp(agent.lastActivityAt), `snapshot.agents[${index}].lastActivityAt inválido`);
    // Mesmo formato UTC (…:00Z): a comparação textual equivale à cronológica.
    ensure(agent.lastActivityAt === null || agent.lastActivityAt <= (raw.publishedAt as string), `snapshot.agents[${index}].lastActivityAt posterior à publicação`);
    return { id: agent.id as string, status, lastActivityAt: agent.lastActivityAt as string | null };
  });

  const events = exactKeys(raw.events, ["total", "byType", "recent"], "snapshot.events");
  const total = ensureCount(events.total, "snapshot.events.total");
  const byType = parseEventCounts(events.byType);
  ensure(Object.values(byType).reduce((sum, n) => sum + n, 0) === total, "snapshot.events: total difere da soma por tipo");
  ensure(Array.isArray(events.recent) && events.recent.length <= MAX_PUBLIC_RECENT_EVENTS, "snapshot.events.recent inválido ou grande demais");
  ensure(events.recent.length <= total, "snapshot.events.recent maior que o total");
  const recent = events.recent.map((item: unknown, index: number): PublicEventDto => {
    const event = exactKeys(item, ["type", "occurredAt", "agentId"], `snapshot.events.recent[${index}]`);
    const type = ensureOneOf(event.type, EVENT_TYPES, `snapshot.events.recent[${index}].type`);
    ensure(isMinuteTimestamp(event.occurredAt), `snapshot.events.recent[${index}].occurredAt inválido`);
    ensure((event.occurredAt as string) <= (raw.publishedAt as string), `snapshot.events.recent[${index}].occurredAt posterior à publicação`);
    ensure(event.agentId === null || (typeof event.agentId === "string" && knownAgentIds.includes(event.agentId)), `snapshot.events.recent[${index}].agentId fora do catálogo`);
    return { type, occurredAt: event.occurredAt as string, agentId: event.agentId as string | null };
  });

  return {
    schemaVersion: PUBLIC_SNAPSHOT_SCHEMA_VERSION,
    kind: PUBLIC_SNAPSHOT_KIND,
    publishedAt: raw.publishedAt as string,
    source: { type: "runtime", collector: "agentes-publisher", collectorVersion: source.collectorVersion as string },
    runtime: { stateAtPublish: "online", version: runtime.version as string, apiSchemaVersion: "1.0", uptimeBand },
    security,
    agents,
    events: { total, byType, recent },
  };
}

/** Valida e devolve uma cópia do índice de publicações (mais recente primeiro). */
export function parsePublicSnapshotIndex(value: unknown): PublicSnapshotIndexDto {
  const raw = exactKeys(value, ["schemaVersion", "kind", "updatedAt", "latest", "entries"], "index");
  ensure(raw.schemaVersion === PUBLIC_SNAPSHOT_SCHEMA_VERSION, "index: schemaVersion não suportada");
  ensure(raw.kind === PUBLIC_INDEX_KIND, "index: kind inválido");
  ensure(isPublishTimestamp(raw.updatedAt), "index: updatedAt inválido");
  ensure(isPublicSnapshotPath(raw.latest), "index: latest inválido");
  ensure(Array.isArray(raw.entries) && raw.entries.length >= 1 && raw.entries.length <= MAX_PUBLIC_INDEX_ENTRIES, "index: entries inválido");
  const seen = new Set<string>();
  const entries = raw.entries.map((item: unknown, index: number): PublicIndexEntryDto => {
    const entry = exactKeys(item, ["publishedAt", "path", "sha256", "agentsByStatus", "eventsTotal"], `index.entries[${index}]`);
    ensure(isPublishTimestamp(entry.publishedAt), `index.entries[${index}].publishedAt inválido`);
    ensure(isPublicSnapshotPath(entry.path), `index.entries[${index}].path inválido`);
    ensure(entry.path === publicSnapshotPathFor(entry.publishedAt as string), `index.entries[${index}].path não corresponde a publishedAt`);
    ensure(!seen.has(entry.path as string), `index.entries[${index}].path duplicado`);
    seen.add(entry.path as string);
    ensure(typeof entry.sha256 === "string" && /^[0-9a-f]{64}$/.test(entry.sha256), `index.entries[${index}].sha256 inválido`);
    return {
      publishedAt: entry.publishedAt as string,
      path: entry.path as string,
      sha256: entry.sha256 as string,
      agentsByStatus: parseAgentStatusCounts(entry.agentsByStatus, `index.entries[${index}].agentsByStatus`),
      eventsTotal: ensureCount(entry.eventsTotal, `index.entries[${index}].eventsTotal`),
    };
  });
  for (let i = 1; i < entries.length; i++) {
    ensure((entries[i - 1] as PublicIndexEntryDto).publishedAt > (entries[i] as PublicIndexEntryDto).publishedAt, "index: entries precisam estar da mais recente para a mais antiga");
  }
  ensure(raw.latest === (entries[0] as PublicIndexEntryDto).path, "index: latest precisa ser a entrada mais recente");
  return { schemaVersion: PUBLIC_SNAPSHOT_SCHEMA_VERSION, kind: PUBLIC_INDEX_KIND, updatedAt: raw.updatedAt as string, latest: raw.latest as string, entries };
}
