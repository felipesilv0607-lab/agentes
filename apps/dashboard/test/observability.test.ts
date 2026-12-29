import test from "node:test";
import assert from "node:assert/strict";

import { SECURITY_POSTURE, SECURITY_POSTURE_V2 } from "../../../packages/contracts/src/index.ts";
import { agentCatalog } from "../src/data/agentCatalog.ts";
import { DemoDataProvider } from "../src/services/observability/DemoDataProvider.ts";
import { healthFromSnapshot } from "../src/services/observability/health.ts";
import { chatStatusText, connectionBadge, connectionText, postureText, SOURCE_LABELS } from "../src/services/observability/labels.ts";
import { animationFor, formatAge, toAgentSnapshot } from "../src/services/observability/mapping.ts";
import { createProvider, sourceForMode, validatePublicDataUrl } from "../src/services/observability/providerFactory.ts";
import { PublishedSnapshotProvider } from "../src/services/observability/PublishedSnapshotProvider.ts";
import { RuntimeAgentProvider } from "../src/services/observability/RuntimeAgentProvider.ts";
import { createSseParser } from "../src/services/observability/sse.ts";
import type { SseMessage } from "../src/services/observability/sse.ts";
import type { DashboardData, DashboardDataProvider } from "../src/services/observability/types.ts";

const IDS = agentCatalog.map((agent) => agent.id);
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Temporizadores manuais: nada dispara sozinho; o teste escolhe quando. */
function manualTimers() {
  const pending = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  return {
    pending,
    setTimer: (fn: () => void, ms: number) => {
      const id = next++;
      pending.set(id, { fn, ms });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (id: ReturnType<typeof setTimeout>) => void pending.delete(id as unknown as number),
    fire(predicate: (ms: number) => boolean): number[] {
      const fired: number[] = [];
      for (const [id, timer] of [...pending]) {
        if (!predicate(timer.ms)) continue;
        pending.delete(id);
        fired.push(timer.ms);
        timer.fn();
      }
      return fired;
    },
  };
}

// ---------------------------------------------------------------------------
// SSE, mapeamento, rótulos e escolha da fonte
// ---------------------------------------------------------------------------

test("leitor SSE: pedaços quebrados, CRLF, comentários, várias linhas de data e excesso", () => {
  const messages: SseMessage[] = [];
  let overflow = 0;
  const parser = createSseParser((m) => messages.push(m), () => overflow++);
  parser.push("retry: 5000\n\n: comentário\nevent: agents.snap");
  parser.push("shot\r\ndata: {\"a\":\r");
  parser.push("\ndata: 1}\r\n\r\nevent: heartbeat\ndata: {}\n\n");
  assert.deepEqual(messages, [{ event: "agents.snapshot", data: "{\"a\":\n1}" }, { event: "heartbeat", data: "{}" }]);
  parser.push("data: " + "x".repeat(1024 * 1024 + 10));
  assert.equal(overflow, 1);
});

test("mapeamento: identidade vem do catálogo, animação só do estado real, agente ausente não é inventado", () => {
  assert.deepEqual(["working", "thinking", "resting", "completed", "error", "waiting"].map((s) => animationFor(s as never)), ["typing", "thinking", "idle", "celebrating", "error", "idle"]);
  const snapshot = toAgentSnapshot("runtime", "2026-11-24T10:00:00Z", [
    { id: "developer", status: "working", currentTask: "x", lastActivityAt: null },
    { id: "intruso", status: "working", currentTask: null, lastActivityAt: null },
  ]);
  assert.deepEqual(snapshot.agents.map((a) => [a.id, a.name, a.animation, a.lastActivity]), [["developer", "Developer", "typing", "Sem atividade registrada"]]);
  assert.deepEqual([0, 59, 60, 7200, 86_400, 200_000].map(formatAge), ["há menos de 1 min", "há menos de 1 min", "há 1 min", "há 2 h", "há 1 dia", "há 2 dias"]);
});

test("escolha da fonte: modo do Vite e URL https obrigatória para PUBLICADO", () => {
  assert.deepEqual(["development", "production", "local", "runtime", "published"].map(sourceForMode), ["demo", "demo", "demo", "local", "published"]);
  assert.equal(validatePublicDataUrl("https://exemplo.github.io/agentes-data/"), "https://exemplo.github.io/agentes-data");
  for (const bad of [undefined, "", "http://exemplo.github.io/x", "https://u:p@x.io", "https://x.io/?q=1", "nao-e-url"]) assert.equal(validatePublicDataUrl(bad), null, String(bad));
  const made: string[] = [];
  const fake = (name: string) => () => (made.push(name), new DemoDataProvider());
  const factories = { demo: fake("demo"), local: fake("local"), published: (url: string) => (made.push(`published:${url}`), new DemoDataProvider()), misconfigured: (m: string) => (made.push(`misconfigured:${m.slice(0, 3)}`), new DemoDataProvider()) };
  createProvider("production", undefined, factories);
  createProvider("published", "https://x.io/d", factories);
  createProvider("published", "http://x.io/d", factories);
  assert.deepEqual(made, ["demo", "published:https://x.io/d", "misconfigured:URL"]);
});

test("DEMO continua estático e rotulado, sem saúde, eventos ou histórico reais", () => {
  const state = new DemoDataProvider().getState();
  assert.deepEqual([state.source, state.connection, state.health, state.events, state.history], ["demo", "static", null, { kind: "demo" }, null]);
  assert.equal(state.agents.agents.length, 9);
  assert.equal(SOURCE_LABELS[state.source], "DEMO");
  assert.match(connectionText(state, Date.now()), /não há conexão/);
});

// ---------------------------------------------------------------------------
// Fonte LOCAL (runtime simulado por fetch falso)
// ---------------------------------------------------------------------------

const runtimeState = (status = "resting") => ({
  schemaVersion: "1.0", source: "runtime", updatedAt: "2026-11-24T10:00:00Z",
  agents: IDS.map((id) => ({ id, status: id === "developer" ? status : "resting", currentTask: null, lastActivityAt: null })),
});
const runtimeStatus = (stored = 0) => ({
  schemaVersion: "1.0",
  runtime: { version: "0.2.0", apiSchemaVersion: "1.0", eventSchemaVersion: "1.0", startedAt: "2026-11-24T10:00:00Z", now: "2026-11-24T10:05:00Z", uptimeSeconds: 300 },
  agents: { total: 9, byStatus: { working: 0, thinking: 0, waiting: 0, paused: 0, resting: 9, completed: 0, error: 0 } },
  events: { stored, capacity: 10000, maxEventBytes: 65536 },
  streams: { active: 1, max: 16 },
  connections: { open: 2, max: 128 },
  rejected: { unauthorized: 0, hostNotAllowed: 0, originNotAllowed: 0, tooManyStreams: 0 },
  security: { ...SECURITY_POSTURE },
  modelGateway: { enabled: false, httpRoute: "none", providers: [{ id: "ollama", configured: false, model: null }, { id: "openai", configured: false, model: null }, { id: "anthropic", configured: false, model: null }], calls: { total: 0, failed: 0 } },
});

function fakeRuntime() {
  let mode: "ok" | "down" | "unauthorized" = "ok";
  let statusBody: unknown = null;
  let push: ((text: string) => void) | null = null;
  let streams = 0;
  const signals: AbortSignal[] = [];
  const requests: string[] = [];
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    requests.push(url);
    if (mode === "down") throw new TypeError("fetch failed");
    if (mode === "unauthorized") return json({ error: "unauthorized" }, 401);
    if (url.endsWith("/api/state")) return json(runtimeState());
    if (url.endsWith("/api/status")) return json(statusBody ?? runtimeStatus());
    if (url.includes("/api/events?")) return json({ total: 0, events: [] });
    if (url.endsWith("/api/events/stream")) {
      streams += 1;
      if (init?.signal) signals.push(init.signal);
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          push = (text) => controller.enqueue(encoder.encode(text));
          init?.signal?.addEventListener("abort", () => controller.error(new Error("abort")));
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return json({ error: "not-found" }, 404);
  };
  return {
    fetchImpl,
    requests,
    setMode: (m: typeof mode) => (mode = m),
    setStatus: (body: unknown) => (statusBody = body),
    send: (event: string, data: unknown) => push?.(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
    streams: () => streams,
    streamSignals: () => signals,
  };
}

function track(provider: DashboardDataProvider): DashboardData[] {
  const seen: DashboardData[] = [];
  provider.subscribe(() => seen.push(provider.getState()));
  return seen;
}

test("LOCAL: conecta por REST + SSE, mostra estado real, saúde e estado vazio explícito de eventos", async () => {
  const runtime = fakeRuntime();
  const timers = manualTimers();
  let now = Date.parse("2026-11-24T10:05:00Z");
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, now: () => now, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  const state = provider.getState();
  assert.equal(state.source, "local");
  assert.equal(state.connection, "online");
  assert.equal(state.agents.agents.length, 9);
  assert.ok(state.agents.agents.every((a) => a.status === "resting"));
  assert.deepEqual(state.events, { kind: "real", total: 0, items: [] });
  assert.equal(state.health?.runtimeVersion, "0.2.0");
  assert.deepEqual(state.health?.security, SECURITY_POSTURE);
  assert.ok(runtime.requests.every((url) => url.startsWith("/runtime-api/")), "só fala com o proxy de mesma origem");
  assert.ok(runtime.requests.some((url) => url.endsWith("/api/events?after=0&limit=50")));

  runtime.send("agents.snapshot", runtimeState("thinking"));
  await flush();
  assert.equal(provider.getState().agents.agents.find((a) => a.id === "developer")?.status, "thinking");

  now += 15_000;
  runtime.send("heartbeat", { at: "2026-11-24T10:05:15Z" });
  await flush();
  assert.equal(provider.getState().lastHeartbeatAt, new Date(now).toISOString());
  assert.match(connectionText(provider.getState(), now), /não atividade de agente/);
  assert.equal(provider.getState().agents.agents.find((a) => a.id === "developer")?.status, "thinking", "batimento não altera agentes");
  provider.stop();
});

test("LOCAL: queda do runtime → offline com último estado conhecido; reconexão com espera exponencial", async () => {
  const runtime = fakeRuntime();
  const timers = manualTimers();
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer, heartbeatTimeoutMs: 45_000 });
  const seen = track(provider);
  const opened: string[] = [];
  provider.subscribeChatEvents((event) => void (event.name === "stream.opened" && opened.push(event.name)));
  provider.start();
  await flush();
  assert.equal(provider.getState().connection, "online");
  assert.equal(opened.length, 1, "abertura do stream avisada aos assinantes (F4)");

  runtime.setMode("down");
  timers.fire((ms) => ms === 45_000); // watchdog: sem batimento → aborta o stream
  await flush();
  let state = provider.getState();
  assert.equal(state.connection, "offline");
  assert.equal(state.agentsAreLastKnown, true);
  assert.equal(state.agents.agents.length, 9, "mantém o último estado conhecido, sem inventar outro");
  assert.match(state.message ?? "", /indisponível/);

  assert.deepEqual(timers.fire((ms) => ms === 1000), [1000]);
  await flush();
  assert.deepEqual(timers.fire((ms) => ms === 2000), [2000], "segunda espera dobra");
  await flush();

  runtime.setMode("ok");
  timers.fire((ms) => ms === 4000);
  await flush();
  state = provider.getState();
  assert.equal(state.connection, "online");
  assert.equal(state.agentsAreLastKnown, false);
  assert.equal(state.message, null);
  assert.ok(seen.some((s) => s.connection === "reconnecting"));
  assert.equal(runtime.streams(), 2);
  assert.equal(opened.length, 2, "reconexão avisada: quem guarda estado relê (F4)");
  provider.stop();
  assert.equal(timers.pending.size, 0, "stop limpa os temporizadores");
});

test("LOCAL: token recusado pelo runtime → configuração incompleta, sem dados inventados", async () => {
  const runtime = fakeRuntime();
  runtime.setMode("unauthorized");
  const timers = manualTimers();
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  const state = provider.getState();
  assert.equal(state.connection, "misconfigured");
  assert.equal(state.agents.agents.length, 0);
  assert.equal(state.agentsAreLastKnown, false);
  assert.match(state.message ?? "", /AGENTES_RUNTIME_TOKEN/);
  assert.equal(connectionBadge(state), "LOCAL · CONFIGURAÇÃO");
  provider.stop();
});

test("LOCAL: dado fora do contrato no SSE derruba a conexão em vez de ser exibido", async () => {
  const runtime = fakeRuntime();
  const timers = manualTimers();
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  runtime.send("agents.snapshot", { ...runtimeState(), source: "demo" });
  await flush();
  assert.equal(provider.getState().connection, "offline");
  // C2-02: a conexão HTTP do stream rejeitado é encerrada (não fica ocupando vaga de SSE no runtime).
  assert.equal(runtime.streamSignals()[0]?.aborted, true);
  assert.ok(provider.getState().agents.agents.every((a) => a.status === "resting"));
  provider.stop();
});

// ---------------------------------------------------------------------------
// LOCAL com status 2.0 (ADR 0003, seção 12.2; passo 3 da seção 15.1)
// ---------------------------------------------------------------------------

const runtimeStatusV2 = () => ({
  ...runtimeStatus(),
  schemaVersion: "2.0",
  rejected: { unauthorized: 0, hostNotAllowed: 0, originNotAllowed: 0, tooManyStreams: 0, writeForbidden: 3, rateLimited: 1 },
  security: { ...SECURITY_POSTURE_V2 },
  chat: { mode: "normal", conversations: { stored: 1, capacity: 50 }, textBytes: { stored: 120, capacity: 2097152 }, idempotency: { stored: 2, capacity: 1000 } },
});

test("LOCAL: status 1.0 continua exibido como somente leitura e sem bloco de chat", async () => {
  const runtime = fakeRuntime();
  const timers = manualTimers();
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  const health = provider.getState().health;
  assert.ok(health);
  assert.equal(health.chat, null);
  assert.equal(postureText("control", health.security), "nenhum (somente leitura)");
  assert.equal(health.rejected?.writeForbidden, undefined);
  provider.stop();
});

test("LOCAL: status 2.0 (chat ativo) é aceito e a postura é descrita pelo valor recebido", async () => {
  const runtime = fakeRuntime();
  runtime.setStatus(runtimeStatusV2());
  const timers = manualTimers();
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  const state = provider.getState();
  assert.equal(state.connection, "online");
  assert.ok(state.health);
  assert.equal(state.health.security.control, "planning-write-api");
  assert.match(postureText("control", state.health.security), /API de planejamento do chat ativa.*nada é executado/);
  assert.notEqual(postureText("control", state.health.security), postureText("control", SECURITY_POSTURE));
  assert.equal(postureText("agentExecution", state.health.security), "desativada");
  assert.deepEqual(state.health.chat, runtimeStatusV2().chat);
  assert.equal(state.health.rejected?.writeForbidden, 3);
  assert.equal(state.health.rejected?.rateLimited, 1);
  assert.equal(chatStatusText(state.health.chat!), "modo normal · conversas 1 / 50 · texto 120 / 2097152 bytes · chaves de idempotência 2 / 1000");
  assert.match(chatStatusText({ ...state.health.chat!, mode: "fail-closed" }), /falha fechada/);
  provider.stop();
});

test("LOCAL: status de versão desconhecida, ou 1.0 com postura 2.0, não é exibido", async () => {
  for (const body of [{ ...runtimeStatus(), schemaVersion: "3.0" }, { ...runtimeStatus(), security: { ...SECURITY_POSTURE_V2 } }, { ...runtimeStatusV2(), chat: undefined }]) {
    const runtime = fakeRuntime();
    runtime.setStatus(body);
    const timers = manualTimers();
    const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
    provider.start();
    await flush();
    const state = provider.getState();
    assert.equal(state.health, null, JSON.stringify(body).slice(0, 80));
    assert.notEqual(state.connection, "online");
    provider.stop();
  }
});

test("LOCAL: o cliente ignora eventos SSE de chat (chat.message, task.updated) sem cair", async () => {
  const runtime = fakeRuntime();
  const timers = manualTimers();
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  const before = provider.getState().agents;
  runtime.send("chat.message", { schemaVersion: "1.0", conversationId: "conv_x", message: {} });
  runtime.send("task.updated", { schemaVersion: "1.0" });
  await flush();
  assert.equal(provider.getState().connection, "online");
  assert.deepEqual(provider.getState().agents, before);
  provider.stop();
});

test("PUBLICADO: saúde do snapshot nunca tem bloco de chat", () => {
  assert.equal(healthFromSnapshot({ ...snapshot(), security: { ...SECURITY_POSTURE, modelGateway: "disabled" } } as Parameters<typeof healthFromSnapshot>[0]).chat, null);
});

// ---------------------------------------------------------------------------
// Fonte PUBLICADO
// ---------------------------------------------------------------------------

const snapshot = (publishedAt = "2026-11-24T10:00:00Z", events = 0) => ({
  schemaVersion: "1.0", kind: "agentes.public-snapshot", publishedAt,
  source: { type: "runtime", collector: "agentes-publisher", collectorVersion: "0.1.0" },
  runtime: { stateAtPublish: "online", version: "0.2.0", apiSchemaVersion: "1.0", uptimeBand: "1-6h" },
  security: { ...SECURITY_POSTURE, modelGateway: "disabled" },
  agents: IDS.map((id) => ({ id, status: "resting", lastActivityAt: null })),
  events: { total: events, byType: { task: events, assignment: 0, execution: 0, result: 0, evidence: 0, review: 0, blocker: 0 }, recent: Array.from({ length: events }, () => ({ type: "task", occurredAt: "2026-11-24T09:59:00Z", agentId: "developer" })) },
});
const index = (dates: string[]) => ({
  schemaVersion: "1.0", kind: "agentes.public-snapshot-index", updatedAt: dates[0],
  latest: `snapshots/2026/11/${dates[0]!.replace(/[-:]/g, "").replace("Z", "")}Z.json`,
  entries: dates.map((d) => ({ publishedAt: d, path: `snapshots/2026/11/${d.replace(/[-:]/g, "").replace("Z", "")}Z.json`, sha256: "b".repeat(64), agentsByStatus: { working: 0, thinking: 0, waiting: 0, paused: 0, resting: 9, completed: 0, error: 0 }, eventsTotal: 0 })),
});

function fakeData(files: Record<string, () => Response | Promise<Response>>) {
  const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
  return {
    requests,
    fetchImpl: async (url: string, init?: RequestInit) => {
      requests.push({ url, init });
      const name = url.split("/").pop() ?? "";
      const respond = files[name];
      if (!respond) return new Response("not found", { status: 404 });
      return respond();
    },
  };
}

test("PUBLICADO: snapshot recente → último estado conhecido com idade, eventos e histórico", async () => {
  const data = fakeData({ "latest.json": () => json(snapshot("2026-11-24T10:00:00Z", 2)), "index.json": () => json(index(["2026-11-24T10:00:00Z", "2026-11-23T09:00:00Z"])) });
  const timers = manualTimers();
  const provider = new PublishedSnapshotProvider({ baseUrl: "https://exemplo.github.io/agentes-data/", fetch: data.fetchImpl, now: () => Date.parse("2026-11-24T10:20:00Z"), setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  const state = provider.getState();
  assert.equal(state.connection, "online");
  assert.equal(state.agentsAreLastKnown, true);
  assert.equal(state.agents.agents.length, 9);
  assert.ok(state.agents.agents.every((a) => a.currentTask === null));
  assert.equal(state.lastUpdatedAt, "2026-11-24T10:00:00Z");
  assert.deepEqual(state.events.kind === "real" ? [state.events.total, state.events.items.length] : null, [2, 2]);
  assert.equal(state.history?.length, 2);
  assert.match(connectionText(state, Date.parse("2026-11-24T10:20:00Z")), /há 20 min.*runtime estava online na publicação/);
  assert.deepEqual(data.requests.map((r) => r.url), ["https://exemplo.github.io/agentes-data/latest.json", "https://exemplo.github.io/agentes-data/index.json"]);
  assert.ok(data.requests.every((r) => r.init?.credentials === "omit" && r.init?.cache === "no-store"));
  assert.deepEqual([...timers.pending.values()].map((t) => t.ms), [300_000], "nova leitura agendada");
  provider.stop();
});

test("PUBLICADO: snapshot antigo → runtime offline, rotulado como último estado conhecido", async () => {
  const data = fakeData({ "latest.json": () => json(snapshot("2026-11-20T10:00:00Z")), "index.json": () => json(index(["2026-11-20T10:00:00Z"])) });
  const provider = new PublishedSnapshotProvider({ baseUrl: "https://x.io/d", fetch: data.fetchImpl, now: () => Date.parse("2026-11-24T10:00:00Z"), setTimer: manualTimers().setTimer });
  await provider.refresh();
  const state = provider.getState();
  assert.equal(state.connection, "offline");
  assert.equal(connectionBadge(state), "PUBLICADO · OFFLINE");
  assert.match(connectionText(state, Date.parse("2026-11-24T10:00:00Z")), /Runtime offline — último estado conhecido publicado há 4 dias/);
});

test("PUBLICADO: snapshot inválido, adulterado ou grande demais não é exibido nem substituído por simulação", async () => {
  const bad: Array<() => Response> = [
    () => json({ ...snapshot(), agents: snapshot().agents.map((a) => ({ ...a, currentTask: "x" })) }),
    () => new Response(JSON.stringify(snapshot()).replace('"kind"', '"__proto__":{"x":1},"kind"'), { status: 200 }),
    () => new Response(`${JSON.stringify(snapshot())}${" ".repeat(70 * 1024)}`, { status: 200 }),
    () => new Response("not found", { status: 404 }),
    () => new Response("{", { status: 200 }),
  ];
  for (const respond of bad) {
    const provider = new PublishedSnapshotProvider({ baseUrl: "https://x.io/d", fetch: fakeData({ "latest.json": respond, "index.json": () => json(index(["2026-11-24T10:00:00Z"])) }).fetchImpl, setTimer: manualTimers().setTimer });
    await provider.refresh();
    const state = provider.getState();
    assert.equal(state.agents.agents.length, 0);
    assert.equal(state.health, null);
    assert.deepEqual(state.events, { kind: "unavailable" });
    assert.match(state.message ?? "", /indisponível ou inválido/);
  }
});

test("PUBLICADO: falha posterior mantém o último snapshot válido; histórico divergente gera aviso", async () => {
  let fail = false;
  const data = fakeData({
    "latest.json": () => (fail ? new Response("x", { status: 500 }) : json(snapshot("2026-11-24T10:00:00Z"))),
    "index.json": () => json(index(["2026-11-24T11:00:00Z"])),
  });
  const provider = new PublishedSnapshotProvider({ baseUrl: "https://x.io/d", fetch: data.fetchImpl, now: () => Date.parse("2026-11-24T10:10:00Z"), setTimer: manualTimers().setTimer });
  await provider.refresh();
  assert.match(provider.getState().message ?? "", /divergem/);
  fail = true;
  await provider.refresh();
  const state = provider.getState();
  assert.equal(state.agents.agents.length, 9);
  assert.equal(state.lastUpdatedAt, "2026-11-24T10:00:00Z");
  assert.match(state.message ?? "", /último snapshot válido/);
});

test("revisão da PR #3, B4: latest.json MAIS ANTIGO que o já exibido (cache velho, reenvio) não volta o painel no tempo", async () => {
  let current = "2026-11-24T10:05:00Z";
  const data = fakeData({ "latest.json": () => json(snapshot(current)), "index.json": () => json(index([current])) });
  const provider = new PublishedSnapshotProvider({ baseUrl: "https://x.io/d", fetch: data.fetchImpl, now: () => Date.parse("2026-11-24T10:10:00Z"), setTimer: manualTimers().setTimer });
  await provider.refresh();
  assert.equal(provider.getState().lastUpdatedAt, "2026-11-24T10:05:00Z");
  current = "2026-11-24T10:00:00Z";
  await provider.refresh();
  assert.equal(provider.getState().lastUpdatedAt, "2026-11-24T10:05:00Z", "continua o mais novo");
  assert.match(provider.getState().message ?? "", /mais antigo/);
  current = "2026-11-24T10:10:00Z";
  await provider.refresh();
  assert.equal(provider.getState().lastUpdatedAt, "2026-11-24T10:10:00Z", "o mais novo substitui normalmente");
  assert.equal(provider.getState().message, null);
});

test("revisão cruzada, M-2: latest.json com data no FUTURO não é exibido nem trava o painel nos snapshots seguintes", async () => {
  let current = "2099-12-31T23:55:00Z";
  const data = fakeData({ "latest.json": () => json(snapshot(current)), "index.json": () => json(index([current])) });
  const provider = new PublishedSnapshotProvider({ baseUrl: "https://x.io/d", fetch: data.fetchImpl, now: () => Date.parse("2026-11-24T10:12:00Z"), setTimer: manualTimers().setTimer });
  await provider.refresh();
  assert.equal(provider.getState().lastUpdatedAt, null, "o futuro não é exibido");
  assert.match(provider.getState().message ?? "", /futuro/);
  current = "2026-11-24T10:10:00Z";
  await provider.refresh();
  assert.equal(provider.getState().lastUpdatedAt, "2026-11-24T10:10:00Z", "o real seguinte é exibido");
  // Tolerância de relógio: até 10 min à frente é aceito.
  current = "2026-11-24T10:20:00Z";
  await provider.refresh();
  assert.equal(provider.getState().lastUpdatedAt, "2026-11-24T10:20:00Z");
});

// ---------------------------------------------------------------------------
// Regressões das revisões independentes
// ---------------------------------------------------------------------------

test("S-01/S-02: guarda do proxy só aceita GET de mesma origem com o cabeçalho do dashboard", async () => {
  const { isAllowedProxyRequest } = await import("../proxyGuard.ts");
  const base = { host: "127.0.0.1:5173", "x-agentes-dashboard": "1" };
  const url = "/runtime-api/api/status";
  assert.equal(isAllowedProxyRequest({ method: "GET", url, headers: { ...base } }), true);
  assert.equal(isAllowedProxyRequest({ method: "GET", url, headers: { ...base, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:5173" } }), true);
  // Passo 8: sem URL (caminho desconhecido) a guarda falha fechada.
  assert.equal(isAllowedProxyRequest({ method: "GET", headers: { ...base } }), false);
  const refused = [
    { method: "GET", headers: { host: "127.0.0.1:5173" } },
    { method: "GET", headers: { ...base, origin: "http://localhost:3000" } },
    { method: "GET", headers: { ...base, "sec-fetch-site": "same-site" } },
    { method: "GET", headers: { ...base, "sec-fetch-site": "cross-site" } },
    { method: "OPTIONS", headers: { ...base } },
    { method: "POST", headers: { ...base } },
    { method: "GET", headers: { ...base, "x-agentes-dashboard": ["1", "1"] } },
    { method: "GET", headers: { "x-agentes-dashboard": "1" } },
  ];
  for (const req of refused) assert.equal(isAllowedProxyRequest({ ...req, url }), false, JSON.stringify(req));
});

test("S-04/C-05: linhas data: acumuladas sem fim de bloco também respeitam o limite", () => {
  let overflow = 0;
  const messages: SseMessage[] = [];
  const parser = createSseParser((m) => messages.push(m), () => overflow++);
  for (let i = 0; i < 2000; i++) parser.push(`data: ${"x".repeat(1000)}\n`);
  assert.ok(overflow >= 1);
  assert.equal(messages.length, 0);
});

test("C-01: stop()/start() não deixam a conexão antiga reagendar nem sobrescrever a nova", async () => {
  const runtime = fakeRuntime();
  const timers = manualTimers();
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: runtime.fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  assert.equal(provider.getState().connection, "online");
  provider.stop();
  provider.start();
  await flush();
  assert.equal(provider.getState().connection, "online");
  assert.deepEqual([...timers.pending.values()].map((t) => t.ms), [45_000], "só o watchdog da conexão nova; nenhum reagendamento");
  assert.equal(runtime.streams(), 2);
  provider.stop();
});

test("C-04: falha só da atualização periódica não derruba um stream saudável; cabeçalho do dashboard sempre enviado", async () => {
  const runtime = fakeRuntime();
  const timers = manualTimers();
  let failStatus = false;
  const headersSeen: string[] = [];
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    headersSeen.push(new Headers(init?.headers).get("x-agentes-dashboard") ?? "ausente");
    if (failStatus && url.endsWith("/api/status")) return json({ error: "x" }, 500);
    return runtime.fetchImpl(url, init);
  };
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: fetchImpl, setTimer: timers.setTimer, clearTimer: timers.clearTimer, refreshIntervalMs: 0 });
  provider.start();
  await flush();
  failStatus = true;
  runtime.send("heartbeat", {});
  await flush();
  assert.equal(provider.getState().connection, "online");
  assert.match(provider.getState().message ?? "", /próximo batimento/);
  failStatus = false;
  runtime.send("heartbeat", {});
  await flush();
  assert.equal(provider.getState().message, null);
  assert.equal(runtime.streams(), 1);
  assert.ok(headersSeen.length > 0 && headersSeen.every((h) => h === "1"));
  provider.stop();
});

test("C-03: runtime que não responde na fase REST também cai no tempo-limite", async () => {
  const timers = manualTimers();
  const hanging = (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("abort"))));
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: hanging, setTimer: timers.setTimer, clearTimer: timers.clearTimer });
  provider.start();
  await flush();
  assert.equal(provider.getState().connection, "connecting");
  timers.fire((ms) => ms === 45_000);
  await flush();
  assert.equal(provider.getState().connection, "offline");
  provider.stop();
});

test("S-05: resposta sem content-length maior que o limite é cortada durante a leitura", async () => {
  const { readTextLimited, ResponseTooLargeError } = await import("../src/services/observability/http.ts");
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(64 * 1024));
      if (pulled > 1000) controller.close();
    },
  });
  await assert.rejects(readTextLimited(new Response(body), 128 * 1024), ResponseTooLargeError);
  assert.ok(pulled < 10, `leitura interrompida cedo (${pulled} blocos)`);
  assert.equal(await readTextLimited(new Response("ok"), 10), "ok");
});

test("C-10: última atividade em PUBLICADO mostra data e hora", async () => {
  const snap = snapshot("2026-11-24T10:00:00Z");
  snap.agents[0] = { id: IDS[0]!, status: "resting", lastActivityAt: "2026-11-20T08:15:00Z" } as never;
  const provider = new PublishedSnapshotProvider({ baseUrl: "https://x.io/d", fetch: fakeData({ "latest.json": () => json(snap), "index.json": () => json(index(["2026-11-24T10:00:00Z"])) }).fetchImpl, setTimer: manualTimers().setTimer });
  await provider.refresh();
  assert.match(provider.getState().agents.agents[0]?.lastActivity ?? "", /20\/11\/2026/);
});
