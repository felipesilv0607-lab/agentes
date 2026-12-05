import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { CollectedData } from "../src/collect.ts";
import { SECURITY_POSTURE } from "../../../packages/contracts/src/index.ts";
import type { RuntimeStatusDto, StoredEventDto } from "../../../packages/contracts/src/index.ts";

export const IDS = [
  "coordinator", "developer", "code-reviewer", "security-reviewer",
  "architect", "qa-engineer", "devops-engineer", "documentation-engineer", "accessibility-ux-reviewer",
];

export function tempDir(t: { after(fn: () => void): void }, prefix = "agentes-publisher-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export const status = (overrides: Partial<RuntimeStatusDto> = {}): RuntimeStatusDto => ({
  schemaVersion: "1.0",
  runtime: { version: "0.2.0", apiSchemaVersion: "1.0", eventSchemaVersion: "1.0", startedAt: "2026-11-24T10:00:00Z", now: "2026-11-24T12:00:00Z", uptimeSeconds: 7200 },
  agents: { total: 9, byStatus: { working: 0, thinking: 0, waiting: 0, paused: 0, resting: 9, completed: 0, error: 0 } },
  events: { stored: 0, capacity: 10000, maxEventBytes: 65536 },
  streams: { active: 0, max: 16 },
  connections: { open: 1, max: 128 },
  rejected: { unauthorized: 3, hostNotAllowed: 0, originNotAllowed: 0, tooManyStreams: 0 },
  security: { ...SECURITY_POSTURE },
  modelGateway: {
    enabled: false,
    httpRoute: "none",
    providers: [
      { id: "ollama", configured: false, model: null },
      { id: "openai", configured: false, model: null },
      { id: "anthropic", configured: false, model: null },
    ],
    calls: { total: 0, failed: 0 },
  },
  ...overrides,
});

export function storedEvent(sequence: number, overrides: Record<string, unknown> = {}): StoredEventDto {
  return {
    sequence,
    recordedAt: "2026-11-24T11:00:00Z",
    status: "accepted",
    event: {
      event_id: `event-${sequence}`,
      source: "urn:agentes:test",
      event_type: "task",
      schema_version: "1.0",
      occurred_at: "2026-11-24T11:00:42-03:00",
      task_id: `task-${sequence}`,
      root_task_id: `task-${sequence}`,
      aggregate: { type: "task", id: `task-${sequence}`, version: 1 },
      payload: { state: "planned" },
      ...overrides,
    } as StoredEventDto["event"],
  };
}

export function collected(overrides: Partial<CollectedData> = {}): CollectedData {
  return {
    catalogIds: [...IDS],
    state: {
      schemaVersion: "1.0",
      source: "runtime",
      updatedAt: "2026-11-24T12:00:00Z",
      agents: IDS.map((id) => ({ id, status: "resting", currentTask: null, lastActivityAt: null })),
    },
    status: status(),
    events: [],
    ...overrides,
  };
}
