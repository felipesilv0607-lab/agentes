/**
 * Montagem do snapshot público por LISTA DE PERMISSÃO, campo a campo.
 *
 * Nada é copiado por espalhamento (`...`) dos dados do runtime: cada campo
 * público é escrito explicitamente a partir de um campo validado. O resultado
 * passa pelo parser estrito do contrato, pelo limite de tamanho e pela
 * varredura de vazamentos; qualquer falha impede a gravação.
 */

import {
  EVENT_TYPES,
  MAX_PUBLIC_RECENT_EVENTS,
  MAX_PUBLIC_SNAPSHOT_BYTES,
  PUBLIC_SNAPSHOT_KIND,
  PUBLIC_SNAPSHOT_SCHEMA_VERSION,
  parsePublicSnapshot,
} from "../../../packages/contracts/src/index.ts";
import type { EventType, PublicEventDto, PublicSnapshotDto, UptimeBand } from "../../../packages/contracts/src/index.ts";
import type { CollectedData } from "./collect.ts";
import { PublisherError } from "./config.ts";
import { machineValues, scanForLeaks } from "./scan.ts";
import { serializePublicSnapshot } from "./store.ts";
import { PUBLISHER_VERSION } from "./version.ts";

const MINUTE = 60_000;
const FIVE_MINUTES = 5 * MINUTE;

/** Arredonda para baixo e formata em UTC sem segundos (`…:MM:00Z`). */
export function floorTimestamp(value: string | Date, stepMs: number): string {
  const ms = typeof value === "string" ? Date.parse(value) : value.getTime();
  if (!Number.isFinite(ms)) throw new PublisherError("horário inválido");
  return new Date(Math.floor(ms / stepMs) * stepMs).toISOString().replace(/:\d{2}\.\d{3}Z$/, ":00Z");
}

export function uptimeBand(seconds: number): UptimeBand {
  if (seconds < 3600) return "<1h";
  if (seconds < 6 * 3600) return "1-6h";
  if (seconds < 24 * 3600) return "6-24h";
  if (seconds < 7 * 24 * 3600) return "1-7d";
  return ">7d";
}

export interface BuildOptions {
  now: Date;
  /** Valores exatos que não podem aparecer no snapshot (token, caminhos…). */
  protectedValues?: readonly string[];
}

export interface BuiltSnapshot {
  snapshot: PublicSnapshotDto;
  /** JSON final (2 espaços, terminado em quebra de linha). */
  serialized: string;
}

export function buildPublicSnapshot(data: CollectedData, options: BuildOptions): BuiltSnapshot {
  const ids = data.catalogIds;
  const byId = new Map(data.state.agents.map((agent) => [agent.id, agent]));
  const byType = Object.fromEntries(EVENT_TYPES.map((type) => [type, 0])) as Record<EventType, number>;
  for (const stored of data.events) byType[stored.event.event_type] += 1;

  const publishedAt = floorTimestamp(options.now, FIVE_MINUTES);
  // Nenhum horário público fica depois da publicação: o arredondamento de
  // publishedAt (5 min) poderia deixá-lo antes de uma atividade do mesmo
  // intervalo, e relógios dessincronizados poderiam produzir eventos "futuros".
  const capped = (iso: string): string => (iso > publishedAt ? publishedAt : iso);
  const recent: PublicEventDto[] = [...data.events]
    .sort((a, b) => b.sequence - a.sequence)
    .slice(0, MAX_PUBLIC_RECENT_EVENTS)
    .map((stored) => ({
      type: stored.event.event_type,
      occurredAt: capped(floorTimestamp(stored.event.occurred_at, MINUTE)),
      // Só ids do catálogo; qualquer outro texto em actor_agent_id é descartado.
      agentId: typeof stored.event.actor_agent_id === "string" && ids.includes(stored.event.actor_agent_id) ? stored.event.actor_agent_id : null,
    }));

  const candidate: PublicSnapshotDto = {
    schemaVersion: PUBLIC_SNAPSHOT_SCHEMA_VERSION,
    kind: PUBLIC_SNAPSHOT_KIND,
    publishedAt,
    source: { type: "runtime", collector: "agentes-publisher", collectorVersion: PUBLISHER_VERSION },
    runtime: {
      stateAtPublish: "online",
      version: data.status.runtime.version,
      apiSchemaVersion: "1.0",
      uptimeBand: uptimeBand(data.status.runtime.uptimeSeconds),
    },
    security: {
      bind: data.status.security.bind,
      authentication: data.status.security.authentication,
      agentExecution: data.status.security.agentExecution,
      executors: data.status.security.executors,
      isolation: data.status.security.isolation,
      docker: data.status.security.docker,
      permissionEngine: data.status.security.permissionEngine,
      control: data.status.security.control,
      modelGateway: data.status.modelGateway.enabled ? "enabled" : "disabled",
    },
    agents: ids.map((id) => {
      const agent = byId.get(id);
      if (!agent) throw new PublisherError(`agente ausente no estado: ${id}`);
      // currentTask é deliberadamente descartado: pode conter texto de tarefa ou prompt.
      return { id, status: agent.status, lastActivityAt: agent.lastActivityAt === null ? null : capped(floorTimestamp(agent.lastActivityAt, MINUTE)) };
    }),
    events: { total: data.events.length, byType, recent },
  };

  let snapshot: PublicSnapshotDto;
  try {
    snapshot = parsePublicSnapshot(candidate, ids);
  } catch (error) {
    throw new PublisherError(`snapshot rejeitado pelo contrato: ${error instanceof Error ? error.message : "erro"}`);
  }
  const serialized = serializePublicSnapshot(snapshot);
  if (Buffer.byteLength(serialized, "utf8") > MAX_PUBLIC_SNAPSHOT_BYTES) throw new PublisherError("snapshot maior que o limite");
  const leaks = scanForLeaks(serialized, { protectedValues: options.protectedValues ?? [], machineWords: machineValues() });
  if (leaks.length > 0) throw new PublisherError(`snapshot recusado pela varredura de vazamentos: ${leaks.join(", ")}`);
  return { snapshot, serialized };
}
