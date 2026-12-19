/**
 * Integração com o runtime REAL (em processo, porta efêmera): coleta pelas
 * rotas autorizadas, monta, valida e grava. Nenhum dado sai do computador.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { parsePublicSnapshot } from "../../../packages/contracts/src/index.ts";
import { startRuntime } from "../../runtime/src/app.ts";
import { loadConfig } from "../../runtime/src/config.ts";
import { buildPublicSnapshot } from "../src/build.ts";
import { collect } from "../src/collect.ts";
import { loadPublisherConfig, PublisherError, REPO_ROOT } from "../src/config.ts";
import { storeSnapshot } from "../src/store.ts";
import { tempDir } from "./helpers.ts";

const TOKEN = "teste-publisher-token-0123456789abcdefghijklmnop";

async function runtime() {
  return startRuntime(loadConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_PORT: "0" }, { allowEphemeralPort: true, heartbeatMs: 60_000 }));
}

test("ensaio completo contra o runtime real: dados reais, contrato válido, sem token nem caminhos", async (t) => {
  const rt = await runtime();
  t.after(() => rt.close());
  rt.events.append({
    event_id: "e-1", source: "urn:agentes:runtime", event_type: "task", schema_version: "1.0", occurred_at: "2026-11-24T10:00:00Z",
    task_id: "t-1", root_task_id: "t-1", aggregate: { type: "task", id: "t-1", version: 1 }, payload: { state: "planned", detalhe: "conteúdo privado" }, actor_agent_id: "coordinator",
  });
  rt.state.update("coordinator", { status: "thinking", currentTask: "tarefa privada", lastActivityAt: "2026-11-24T10:00:30Z" });

  const out = tempDir(t);
  const config = loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN }, { runtimeUrl: rt.url, outDir: out });
  const data = await collect(config);
  assert.equal(data.catalogIds.length, 9);
  assert.equal(data.events.length, 1);
  const built = buildPublicSnapshot(data, { now: new Date(), protectedValues: [TOKEN, REPO_ROOT, out] });
  storeSnapshot(out, built.serialized, data.catalogIds);

  const latest = readFileSync(path.join(out, "latest.json"), "utf8");
  const snapshot = parsePublicSnapshot(JSON.parse(latest), data.catalogIds);
  assert.equal(snapshot.agents[0]?.status, "thinking");
  assert.equal(snapshot.agents[0]?.lastActivityAt, "2026-11-24T10:00:00Z");
  assert.deepEqual(snapshot.events.recent, [{ type: "task", occurredAt: "2026-11-24T10:00:00Z", agentId: "coordinator" }]);
  for (const forbidden of [TOKEN, "privad", "e-1", "t-1", "urn:agentes"]) assert.ok(!latest.includes(forbidden), forbidden);
});

test("falha fechada: token errado ou runtime parado não gravam nada e preservam o último snapshot", async (t) => {
  const rt = await runtime();
  const out = tempDir(t);
  const good = loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN }, { runtimeUrl: rt.url, outDir: out, timeoutMs: 2000 });
  const data = await collect(good);
  storeSnapshot(out, buildPublicSnapshot(data, { now: new Date("2026-11-24T10:00:00Z") }).serialized, data.catalogIds);
  const before = readFileSync(path.join(out, "latest.json"), "utf8");

  const wrong = loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: "x".repeat(10) + TOKEN }, { runtimeUrl: rt.url, outDir: out });
  await assert.rejects(collect(wrong), (e: unknown) => e instanceof PublisherError && /token recusado/.test(e.message));

  await rt.close();
  await assert.rejects(collect(good), (e: unknown) => e instanceof PublisherError && /indisponível/.test(e.message));
  assert.equal(readFileSync(path.join(out, "latest.json"), "utf8"), before);
});

test("respostas adulteradas do runtime são rejeitadas pelo contrato antes de qualquer uso", async () => {
  const config = loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN }, { runtimeUrl: "http://127.0.0.1:9", outDir: os.tmpdir() });
  const respond = (routes: Record<string, unknown>) => async (url: string): Promise<Response> => {
    const route = new URL(url).pathname;
    return new Response(JSON.stringify(routes[route]), { status: 200 });
  };
  const ok = { "/health": { status: "ok" }, "/api/agents": { agents: [{ id: "coordinator" }] } };
  await assert.rejects(collect(config, respond({ ...ok, "/api/state": { schemaVersion: "1.0", source: "demo", updatedAt: "2026-11-24T10:00:00Z", agents: [] } })), /rejeitada pelo contrato/);
  await assert.rejects(collect(config, respond({ "/health": { status: "ok", extra: 1 } })), /não está saudável/);
  await assert.rejects(collect(config, respond({ ...ok, "/api/agents": { agents: [{ id: "../x" }] } })), /rejeitada pelo contrato/);
  const huge = async () => new Response("x".repeat(5 * 1024 * 1024), { status: 200 });
  await assert.rejects(collect(config, huge), /grande demais/);
});

test("configuração: só aceita runtime em loopback e token válido", () => {
  assert.throws(() => loadPublisherConfig({}), /AGENTES_RUNTIME_TOKEN/);
  for (const url of ["https://127.0.0.1:8787", "http://example.com:8787", "http://127.0.0.1:8787/api"]) {
    assert.throws(() => loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_URL: url }), PublisherError, url);
  }
  assert.equal(loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN }).runtimeUrl, "http://127.0.0.1:8787");
});
