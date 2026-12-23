/** Conversões puras de status/snapshot para o painel de saúde e a lista de eventos. */

import type { PublicSnapshotDto, RuntimeStatusDto, RuntimeStatusV2Dto, StoredEventDto } from "../../../../../packages/contracts/src/index.ts";
import type { EventItem, HealthView } from "./types.ts";

/** Status já validado por `parseLocalRuntimeStatus` (1.0 ou 2.0). */
export function healthFromStatus(status: RuntimeStatusDto | RuntimeStatusV2Dto): HealthView {
  return {
    runtimeVersion: status.runtime.version,
    startedAt: status.runtime.startedAt,
    uptimeSeconds: status.runtime.uptimeSeconds,
    uptimeBand: null,
    agentsByStatus: { ...status.agents.byStatus },
    events: { stored: status.events.stored, capacity: status.events.capacity },
    streams: { ...status.streams },
    connections: { ...status.connections },
    security: { ...status.security },
    modelGateway: status.modelGateway.enabled ? "enabled" : "disabled",
    modelProviders: status.modelGateway.providers.map((provider) => ({ ...provider })),
    rejected: { ...status.rejected },
    chat:
      status.schemaVersion === "2.0"
        ? {
            mode: status.chat.mode,
            conversations: { ...status.chat.conversations },
            textBytes: { ...status.chat.textBytes },
            idempotency: { ...status.chat.idempotency },
          }
        : null,
  };
}

export function healthFromSnapshot(snapshot: PublicSnapshotDto): HealthView {
  const { modelGateway, ...security } = snapshot.security;
  const agentsByStatus = { working: 0, thinking: 0, waiting: 0, paused: 0, resting: 0, completed: 0, error: 0 };
  for (const agent of snapshot.agents) agentsByStatus[agent.status] += 1;
  return {
    runtimeVersion: snapshot.runtime.version,
    startedAt: null,
    uptimeSeconds: null,
    uptimeBand: snapshot.runtime.uptimeBand,
    agentsByStatus,
    events: { stored: snapshot.events.total, capacity: null },
    streams: null,
    connections: null,
    security,
    modelGateway,
    modelProviders: null,
    rejected: null,
    chat: null,
  };
}

/** Eventos locais, do mais recente para o mais antigo. Payload nunca é exibido. */
export function eventItemsFromStored(events: readonly StoredEventDto[]): EventItem[] {
  return [...events]
    .sort((a, b) => b.sequence - a.sequence)
    .map((stored) => ({
      key: `seq-${stored.sequence}`,
      type: stored.event.event_type,
      occurredAt: stored.event.occurred_at,
      agentId: stored.event.actor_agent_id ?? null,
      status: stored.status,
    }));
}

export function eventItemsFromSnapshot(snapshot: PublicSnapshotDto): EventItem[] {
  return snapshot.events.recent.map((event, index) => ({ key: `pub-${index}`, type: event.type, occurredAt: event.occurredAt, agentId: event.agentId, status: null }));
}
