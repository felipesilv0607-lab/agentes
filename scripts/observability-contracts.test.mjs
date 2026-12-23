import test from "node:test";
import assert from "node:assert/strict";

import {
  ContractError,
  MAX_PUBLIC_RECENT_EVENTS,
  SECURITY_POSTURE,
  SECURITY_POSTURE_V2,
  cloneJson,
  createVersionTracker,
  isPublicSnapshotPath,
  jsonEqual,
  parseEventsPage,
  parsePublicSnapshot,
  parsePublicSnapshotIndex,
  parseLocalRuntimeStatus,
  parseRuntimeStatus,
  parseRuntimeStatusV2,
  parseSecurityPosture,
  publicSnapshotPathFor,
} from "../packages/contracts/src/index.ts";

const IDS = ["coordinator", "developer"];
const zeroStatus = { working: 0, thinking: 0, waiting: 0, paused: 0, resting: 2, completed: 0, error: 0 };
const zeroTypes = { task: 0, assignment: 0, execution: 0, result: 0, evidence: 0, review: 0, blocker: 0 };

const status = (overrides = {}) => ({
  schemaVersion: "1.0",
  runtime: { version: "0.2.0", apiSchemaVersion: "1.0", eventSchemaVersion: "1.0", startedAt: "2026-11-24T10:00:00Z", now: "2026-11-24T11:00:00Z", uptimeSeconds: 3600 },
  agents: { total: 2, byStatus: { ...zeroStatus } },
  events: { stored: 0, capacity: 10000, maxEventBytes: 65536 },
  streams: { active: 0, max: 16 },
  connections: { open: 1, max: 128 },
  rejected: { unauthorized: 0, hostNotAllowed: 0, originNotAllowed: 0, tooManyStreams: 0 },
  security: { ...SECURITY_POSTURE },
  modelGateway: {
    enabled: false,
    httpRoute: "none",
    providers: [
      { id: "ollama", configured: false, model: null },
      { id: "openai", configured: false, model: null },
      { id: "anthropic", configured: true, model: "claude-opus-5-5" },
    ],
    calls: { total: 0, failed: 0 },
  },
  ...overrides,
});

const snapshot = (overrides = {}) => ({
  schemaVersion: "1.0",
  kind: "agentes.public-snapshot",
  publishedAt: "2026-11-24T18:05:00Z",
  source: { type: "runtime", collector: "agentes-publisher", collectorVersion: "0.1.0" },
  runtime: { stateAtPublish: "online", version: "0.2.0", apiSchemaVersion: "1.0", uptimeBand: "1-6h" },
  security: { ...SECURITY_POSTURE, modelGateway: "disabled" },
  agents: [
    { id: "coordinator", status: "resting", lastActivityAt: null },
    { id: "developer", status: "resting", lastActivityAt: "2026-11-24T18:01:00Z" },
  ],
  events: { total: 1, byType: { ...zeroTypes, task: 1 }, recent: [{ type: "task", occurredAt: "2026-11-24T18:00:00Z", agentId: "developer" }] },
  ...overrides,
});

// ---------------------------------------------------------------------------
// R-04: cloneJson preserva a chave "__proto__" como dado
// ---------------------------------------------------------------------------

test("R-04: cloneJson preserva '__proto__' como chave própria, sem trocar o protótipo", () => {
  const source = JSON.parse('{"payload":{"__proto__":{"injected":true},"k":1}}');
  const copy = cloneJson(source);
  assert.ok(Object.hasOwn(copy.payload, "__proto__"));
  assert.equal(Object.getPrototypeOf(copy.payload), Object.prototype);
  assert.equal(copy.payload.injected, undefined);
  assert.equal(JSON.stringify(copy), JSON.stringify(source));
  assert.equal(jsonEqual(copy, source), true);
  assert.equal({}.injected, undefined, "sem poluição global");
});

test("R-04: reentrega idêntica com '__proto__' no payload é duplicata, não conflito", () => {
  const tracker = createVersionTracker();
  const raw = '{"event_id":"e1","source":"urn:x","event_type":"task","schema_version":"1.0","occurred_at":"2026-11-23T10:00:00Z","task_id":"t","root_task_id":"t","aggregate":{"type":"task","id":"t","version":1},"payload":{"__proto__":{"a":1}}}';
  assert.equal(tracker.register(JSON.parse(raw)), "accepted");
  assert.equal(tracker.register(JSON.parse(raw)), "duplicate");
});

// ---------------------------------------------------------------------------
// Status do runtime
// ---------------------------------------------------------------------------

test("parseRuntimeStatus aceita status válido e devolve cópia", () => {
  const input = status();
  const parsed = parseRuntimeStatus(input);
  assert.deepEqual(parsed, input);
  assert.notEqual(parsed, input);
});

test("parseRuntimeStatus rejeita chaves extras, postura mais permissiva e valores inválidos", () => {
  const cases = [
    status({ hostname: "pc" }),
    status({ runtime: { ...status().runtime, pid: 1 } }),
    status({ security: { ...SECURITY_POSTURE, executors: "enabled" } }),
    status({ security: { ...SECURITY_POSTURE, isolation: "enabled" } }),
    status({ runtime: { ...status().runtime, startedAt: "2026-11-24T10:00:00-03:00" } }),
    status({ runtime: { ...status().runtime, uptimeSeconds: -1 } }),
    status({ events: { stored: 1.5, capacity: 1, maxEventBytes: 1 } }),
    status({ modelGateway: { ...status().modelGateway, httpRoute: "/api/models" } }),
    status({ modelGateway: { ...status().modelGateway, providers: [] } }),
    status({ modelGateway: { ...status().modelGateway, providers: [{ id: "ollama", configured: true, model: "x y" }, ...status().modelGateway.providers.slice(1)] } }),
    JSON.parse(JSON.stringify(status()).replace('"schemaVersion":"1.0"', '"schemaVersion":"1.0","__proto__":{}')),
    null,
  ];
  for (const value of cases) assert.throws(() => parseRuntimeStatus(value), ContractError, JSON.stringify(value)?.slice(0, 120));
});

// ---------------------------------------------------------------------------
// Status 2.0 (ADR 0003, seção 12.2): só com o chat ativado; a 1.0 não muda
// ---------------------------------------------------------------------------

const statusV2 = (overrides = {}) => ({
  ...status(),
  schemaVersion: "2.0",
  rejected: { ...status().rejected, writeForbidden: 1, rateLimited: 2 },
  security: { ...SECURITY_POSTURE_V2 },
  chat: { mode: "normal", conversations: { stored: 1, capacity: 50 }, textBytes: { stored: 10, capacity: 2097152 }, idempotency: { stored: 0, capacity: 1000 } },
  ...overrides,
});

test("status 2.0: SECURITY_POSTURE_V2 difere da 1.0 só em control; a 1.0 não muda", () => {
  assert.equal(SECURITY_POSTURE.control, "read-only-api");
  assert.equal(SECURITY_POSTURE_V2.control, "planning-write-api");
  assert.deepEqual({ ...SECURITY_POSTURE_V2, control: "read-only-api" }, { ...SECURITY_POSTURE });
  assert.equal(Object.isFrozen(SECURITY_POSTURE_V2), true);
  assert.throws(() => parseSecurityPosture({ ...SECURITY_POSTURE_V2 }), ContractError);
});

test("status 2.0: parseRuntimeStatusV2 aceita status válido e devolve cópia", () => {
  const input = statusV2();
  const parsed = parseRuntimeStatusV2(input);
  assert.deepEqual(parsed, input);
  assert.notEqual(parsed.chat, input.chat);
  assert.deepEqual(parseRuntimeStatusV2(statusV2({ chat: { ...statusV2().chat, mode: "fail-closed" } })).chat.mode, "fail-closed");
});

test("status 2.0: a 1.0 (Publisher) recusa o 2.0 e o 2.0 recusa a 1.0", () => {
  assert.throws(() => parseRuntimeStatus(statusV2()), ContractError);
  assert.throws(() => parseRuntimeStatus({ ...status(), security: { ...SECURITY_POSTURE_V2 } }), ContractError);
  assert.throws(() => parseRuntimeStatusV2(status()), ContractError);
  assert.throws(() => parseRuntimeStatusV2({ ...status(), chat: statusV2().chat }), ContractError);
});

test("status 2.0: recusa postura, contadores, bloco chat e chaves fora do contrato", () => {
  const cases = [
    statusV2({ security: { ...SECURITY_POSTURE } }),
    statusV2({ security: { ...SECURITY_POSTURE_V2, agentExecution: "enabled" } }),
    statusV2({ security: { ...SECURITY_POSTURE_V2, executors: "enabled" } }),
    statusV2({ rejected: status().rejected }),
    statusV2({ rejected: { ...statusV2().rejected, rateLimited: -1 } }),
    statusV2({ chat: { ...statusV2().chat, mode: "degraded" } }),
    statusV2({ chat: { ...statusV2().chat, conversations: { stored: 51, capacity: 50 } } }),
    statusV2({ chat: { ...statusV2().chat, textBytes: { stored: 1 } } }),
    statusV2({ chat: { ...statusV2().chat, lastConversationId: "conv_x" } }),
    statusV2({ chat: { ...statusV2().chat, conversations: { stored: 1, capacity: 50, titles: [] } } }),
    statusV2({ extra: 1 }),
    (() => { const { chat: _chat, ...rest } = statusV2(); return rest; })(),
    JSON.parse(JSON.stringify(statusV2()).replace('"schemaVersion":"2.0"', '"schemaVersion":"2.0","__proto__":{}')),
    { ...statusV2(), schemaVersion: "2.1" },
  ];
  for (const value of cases) assert.throws(() => parseRuntimeStatusV2(value), ContractError, JSON.stringify(value)?.slice(0, 160));
});

test("status local: parseLocalRuntimeStatus escolhe 1.0 ou 2.0 pela schemaVersion e recusa as demais", () => {
  assert.deepEqual(parseLocalRuntimeStatus(status()), status());
  assert.deepEqual(parseLocalRuntimeStatus(statusV2()), statusV2());
  for (const value of [{ ...status(), schemaVersion: "3.0" }, null, [], "2.0", { ...statusV2(), schemaVersion: "1.0" }]) {
    assert.throws(() => parseLocalRuntimeStatus(value), ContractError);
  }
});

test("snapshot público recusa a postura 2.0 (planning-write-api): nada de planejamento é publicado", () => {
  assert.throws(() => parsePublicSnapshot(snapshot({ security: { ...SECURITY_POSTURE_V2, modelGateway: "disabled" } }), IDS), ContractError);
  assert.throws(() => parsePublicSnapshot(snapshot({ security: { ...SECURITY_POSTURE, control: "planning-write-api", modelGateway: "disabled" } }), IDS), ContractError);
});

// ---------------------------------------------------------------------------
// Página de eventos
// ---------------------------------------------------------------------------

test("parseEventsPage valida envelopes, sequência e chaves", () => {
  const event = { event_id: "e1", source: "urn:x", event_type: "task", schema_version: "1.0", occurred_at: "2026-11-23T10:00:00Z", task_id: "t", root_task_id: "t", aggregate: { type: "task", id: "t", version: 1 }, payload: {} };
  const page = { total: 1, events: [{ sequence: 1, recordedAt: "2026-11-23T10:00:01Z", status: "accepted", event }] };
  assert.deepEqual(parseEventsPage(page), page);
  assert.deepEqual(parseEventsPage({ total: 0, events: [] }), { total: 0, events: [] });
  assert.throws(() => parseEventsPage({ ...page, extra: 1 }), ContractError);
  assert.throws(() => parseEventsPage({ total: 1, events: [{ ...page.events[0], sequence: 2 }] }), ContractError);
  assert.throws(() => parseEventsPage({ total: 1, events: [{ ...page.events[0], event: { ...event, schema_version: "2.0" } }] }), ContractError);
  assert.throws(() => parseEventsPage({ total: 501, events: Array.from({ length: 501 }, () => page.events[0]) }), ContractError);
});

// ---------------------------------------------------------------------------
// Snapshot público
// ---------------------------------------------------------------------------

test("parsePublicSnapshot aceita snapshot válido e devolve cópia", () => {
  const input = snapshot();
  assert.deepEqual(parsePublicSnapshot(input, IDS), input);
});

test("parsePublicSnapshot rejeita campos fora da lista de permissão (lista negativa de vazamentos)", () => {
  const leaks = [
    { agents: [{ id: "coordinator", status: "resting", lastActivityAt: null, currentTask: "prompt" }, snapshot().agents[1]] },
    { events: { ...snapshot().events, recent: [{ ...snapshot().events.recent[0], payload: {} }] } },
    { events: { ...snapshot().events, recent: [{ ...snapshot().events.recent[0], event_id: "e1" }] } },
    { runtime: { ...snapshot().runtime, hostname: "pc" } },
    { source: { ...snapshot().source, path: "C:/Users/x" } },
    { security: { ...snapshot().security, token: "x" } },
    { writeScope: ["**"] },
  ];
  for (const overrides of leaks) assert.throws(() => parsePublicSnapshot(snapshot(overrides), IDS), ContractError, JSON.stringify(overrides));
});

test("parsePublicSnapshot rejeita '__proto__', agentes fora do catálogo, horários e contagens incoerentes", () => {
  const withProto = JSON.parse(JSON.stringify(snapshot()).replace('"kind"', '"__proto__":{"x":1},"kind"'));
  assert.throws(() => parsePublicSnapshot(withProto, IDS), ContractError);
  const cases = [
    snapshot({ agents: [snapshot().agents[1], snapshot().agents[0]] }),
    snapshot({ agents: [snapshot().agents[0]] }),
    snapshot({ agents: [snapshot().agents[0], { id: "intruso", status: "resting", lastActivityAt: null }] }),
    snapshot({ publishedAt: "2026-11-24T18:05:07Z" }),
    snapshot({ publishedAt: "2026-11-24T15:05:00-03:00" }),
    snapshot({ runtime: { ...snapshot().runtime, stateAtPublish: "offline" } }),
    snapshot({ runtime: { ...snapshot().runtime, uptimeBand: "3h" } }),
    snapshot({ events: { ...snapshot().events, total: 2 } }),
    snapshot({ events: { total: 0, byType: { ...zeroTypes }, recent: snapshot().events.recent } }),
    snapshot({ events: { ...snapshot().events, recent: [{ type: "task", occurredAt: "2026-11-24T18:00:00Z", agentId: "intruso" }] } }),
    snapshot({ security: { ...SECURITY_POSTURE, agentExecution: "enabled", modelGateway: "disabled" } }),
    snapshot({ events: { total: 60, byType: { ...zeroTypes, task: 60 }, recent: Array.from({ length: MAX_PUBLIC_RECENT_EVENTS + 1 }, () => snapshot().events.recent[0]) } }),
  ];
  for (const value of cases) assert.throws(() => parsePublicSnapshot(value, IDS), ContractError);
});

// ---------------------------------------------------------------------------
// Índice de publicações
// ---------------------------------------------------------------------------

test("caminho do snapshot é derivado de publishedAt e validado", () => {
  assert.equal(publicSnapshotPathFor("2026-11-24T18:05:00Z"), "snapshots/2026/11/20261124T180500Z.json");
  assert.equal(isPublicSnapshotPath("snapshots/2026/11/20261124T180500Z.json"), true);
  for (const bad of ["snapshots/2026/12/20261124T180500Z.json", "../snapshots/2026/11/20261124T180500Z.json", "snapshots/2026/11/x.json", "https://x/y.json"]) {
    assert.equal(isPublicSnapshotPath(bad), false, bad);
  }
});

test("parsePublicSnapshotIndex exige ordem, coerência de caminho e hash", () => {
  const entry = (publishedAt) => ({ publishedAt, path: publicSnapshotPathFor(publishedAt), sha256: "a".repeat(64), agentsByStatus: { ...zeroStatus }, eventsTotal: 0 });
  const index = { schemaVersion: "1.0", kind: "agentes.public-snapshot-index", updatedAt: "2026-11-24T18:05:00Z", latest: publicSnapshotPathFor("2026-11-24T18:05:00Z"), entries: [entry("2026-11-24T18:05:00Z"), entry("2026-11-23T09:00:00Z")] };
  assert.deepEqual(parsePublicSnapshotIndex(index), index);
  const bad = [
    { ...index, entries: [...index.entries].reverse() },
    { ...index, latest: index.entries[1].path },
    { ...index, entries: [{ ...index.entries[0], path: index.entries[1].path }, index.entries[1]] },
    { ...index, entries: [{ ...index.entries[0], sha256: "x" }, index.entries[1]] },
    { ...index, entries: [] },
    { ...index, extra: true },
  ];
  for (const value of bad) assert.throws(() => parsePublicSnapshotIndex(value), ContractError);
});

test("snapshot público: lastActivityAt e occurredAt não podem ser posteriores a publishedAt", () => {
  assert.throws(() => parsePublicSnapshot(snapshot({ agents: [snapshot().agents[0], { id: "developer", status: "resting", lastActivityAt: "2026-11-24T18:06:00Z" }] }), IDS), ContractError);
  assert.throws(() => parsePublicSnapshot(snapshot({ events: { ...snapshot().events, recent: [{ type: "task", occurredAt: "2026-11-24T18:06:00Z", agentId: null }] } }), IDS), ContractError);
  assert.doesNotThrow(() => parsePublicSnapshot(snapshot({ agents: [snapshot().agents[0], { id: "developer", status: "resting", lastActivityAt: "2026-11-24T18:05:00Z" }] }), IDS));
});

test("revisão da PR #3, B4: publishedAt (snapshot, índice e caminho) só na grade de 5 min da ADR 0002; atividade continua ao minuto", () => {
  for (const off of ["2026-11-24T18:03:00Z", "2026-11-24T18:01:00Z", "2026-11-24T18:59:00Z"]) {
    assert.throws(() => parsePublicSnapshot(snapshot({ publishedAt: off }), IDS), ContractError, off);
    assert.throws(() => publicSnapshotPathFor(off), ContractError, off);
  }
  for (const ok of ["2026-11-24T18:00:00Z", "2026-11-24T18:55:00Z"]) assert.doesNotThrow(() => publicSnapshotPathFor(ok), ok);
  const entry = { publishedAt: "2026-11-24T18:05:00Z", path: publicSnapshotPathFor("2026-11-24T18:05:00Z"), sha256: "a".repeat(64), agentsByStatus: { ...zeroStatus }, eventsTotal: 0 };
  const index = { schemaVersion: "1.0", kind: "agentes.public-snapshot-index", updatedAt: "2026-11-24T18:05:00Z", latest: entry.path, entries: [entry] };
  assert.doesNotThrow(() => parsePublicSnapshotIndex(index));
  assert.throws(() => parsePublicSnapshotIndex({ ...index, updatedAt: "2026-11-24T18:07:00Z" }), ContractError);
  assert.throws(() => parsePublicSnapshotIndex({ ...index, entries: [{ ...entry, publishedAt: "2026-11-24T18:07:00Z" }] }), ContractError);
  assert.doesNotThrow(() => parsePublicSnapshot(snapshot({ agents: [snapshot().agents[0], { id: "developer", status: "resting", lastActivityAt: "2026-11-24T18:01:00Z" }] }), IDS));
});
