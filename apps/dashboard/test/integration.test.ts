/**
 * Integração do RuntimeAgentProvider com o runtime REAL (em processo, porta
 * efêmera). O `fetch` abaixo faz o papel do proxy do Vite: o navegador usa
 * `/runtime-api/...` sem token; o "proxy" acrescenta o token no lado servidor.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { startRuntime } from "../../runtime/src/app.ts";
import { loadConfig } from "../../runtime/src/config.ts";
import { RuntimeAgentProvider } from "../src/services/observability/RuntimeAgentProvider.ts";

const TOKEN = "teste-dashboard-token-0123456789abcdefghijklmnop";

async function waitFor(check: () => boolean, label: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) assert.fail(`tempo esgotado: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("LOCAL contra o runtime real: estado, status, eventos e atualização via SSE; queda e retorno", async () => {
  const config = loadConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_PORT: "0" }, { allowEphemeralPort: true, heartbeatMs: 50 });
  let runtime = await startRuntime(config);
  let target = runtime.url;
  const browserRequests: Array<{ url: string; headers: Headers }> = [];
  const proxyFetch = (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    browserRequests.push({ url, headers: new Headers(headers) });
    assert.ok(url.startsWith("/runtime-api/"), url);
    headers.set("authorization", `Bearer ${TOKEN}`); // injetado pelo "proxy", nunca pelo navegador
    return fetch(`${target}${url.slice("/runtime-api".length)}`, { ...init, headers });
  };
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: proxyFetch, refreshIntervalMs: 0, heartbeatTimeoutMs: 1000, maxBackoffMs: 200 });
  try {
    provider.start();
    await waitFor(() => provider.getState().connection === "online", "online");
    let state = provider.getState();
    assert.equal(state.agents.agents.length, 9);
    assert.ok(state.agents.agents.every((agent) => agent.status === "resting"));
    assert.deepEqual(state.events, { kind: "real", total: 0, items: [] });
    // O status inicial é lido antes de o stream abrir; o provedor o atualiza logo após abrir.
    await waitFor(() => provider.getState().health?.streams?.active === 1, "status com o stream ativo");

    runtime.state.update("architect", { status: "thinking" });
    await waitFor(() => provider.getState().agents.agents.find((a) => a.id === "architect")?.status === "thinking", "snapshot via SSE");

    runtime.events.append({
      event_id: "e-1", source: "urn:agentes:test", event_type: "review", schema_version: "1.0", occurred_at: "2026-11-24T10:00:00Z",
      task_id: "t-1", root_task_id: "t-1", aggregate: { type: "review", id: "r-1", version: 1 }, payload: { review_id: "r-1" }, actor_agent_id: "code-reviewer",
    });
    await waitFor(() => { const ev = provider.getState().events; return ev.kind === "real" && ev.total === 1; }, "evento após batimento");
    state = provider.getState();
    assert.deepEqual(state.events.kind === "real" ? state.events.items.map((i) => [i.type, i.agentId, i.status]) : null, [["review", "code-reviewer", "accepted"]]);
    assert.ok(state.lastHeartbeatAt !== null);

    await runtime.close();
    await waitFor(() => provider.getState().connection === "offline", "offline após queda");
    assert.equal(provider.getState().agentsAreLastKnown, true);

    runtime = await startRuntime(config);
    target = runtime.url;
    await waitFor(() => provider.getState().connection === "online", "reconexão", 5000);
    assert.equal(provider.getState().agentsAreLastKnown, false);
    assert.equal(provider.getState().agents.agents.find((a) => a.id === "architect")?.status, "resting", "estado novo do runtime reiniciado, não o antigo");

    assert.ok(browserRequests.every((r) => !r.headers.has("authorization")), "o navegador nunca envia o token");
  } finally {
    provider.stop();
    await runtime.close().catch(() => undefined);
  }
});

test("inspeção visual (regressão): logo após conectar, o painel já conta o stream ativo, sem esperar batimento", async () => {
  const config = loadConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_PORT: "0" }, { allowEphemeralPort: true, heartbeatMs: 60_000 });
  const runtime = await startRuntime(config);
  const proxyFetch = (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${TOKEN}`);
    return fetch(`${runtime.url}${url.slice("/runtime-api".length)}`, { ...init, headers });
  };
  const provider = new RuntimeAgentProvider({ baseUrl: "/runtime-api", fetch: proxyFetch, refreshIntervalMs: 60_000 });
  try {
    provider.start();
    await waitFor(() => provider.getState().health?.streams?.active === 1, "streams ativos = 1 sem batimento", 2000);
  } finally {
    provider.stop();
    await runtime.close();
  }
});
