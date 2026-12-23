// Publisher e o chat da 5A (ADR 0003 rev. 6: D3, K10 e seção 12.2).
// - K10: o Publisher recusa iniciar com AGENTES_RUNTIME_WRITE_TOKEN no ambiente.
// - 12.2: o Publisher aceita somente status 1.0; status 2.0 (chat ativo) falha fechado.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { SECURITY_POSTURE_V2 } from "../../../packages/contracts/src/index.ts";
import { startRuntime } from "../../runtime/src/app.ts";
import { loadConfig } from "../../runtime/src/config.ts";
import { collect } from "../src/collect.ts";
import { loadPublisherConfig, PUBLISHER_ROOT, PublisherError } from "../src/config.ts";
import { tempDir } from "./helpers.ts";

const TOKEN = "teste-publisher-token-0123456789abcdefghijklmnop";
const WRITE_TOKEN = "teste-escrita-NAO-DEVE-APARECER-0123456789abcdefgh";

test("K10: AGENTES_RUNTIME_WRITE_TOKEN no ambiente impede o início, com qualquer valor", () => {
  for (const value of [WRITE_TOKEN, TOKEN, "", "x"]) {
    assert.throws(
      () => loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_WRITE_TOKEN: value }),
      (error: unknown) => error instanceof PublisherError && /AGENTES_RUNTIME_WRITE_TOKEN/.test(error.message) && (value === "" || !error.message.includes(value)),
      JSON.stringify(value),
    );
  }
});

test("K10: a recusa vale também com token e destino passados por override (testes, CLI)", () => {
  assert.throws(() => loadPublisherConfig({ AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN }, { token: TOKEN, runtimeUrl: "http://127.0.0.1:9" }), PublisherError);
});

test("K10: sem a variável (ou com valor undefined), o Publisher inicia como antes", () => {
  assert.equal(loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN }).token, TOKEN);
  assert.equal(loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_WRITE_TOKEN: undefined }).token, TOKEN);
});

test("K10: a CLI real recusa iniciar, não contata o runtime e não imprime nenhum token", (t) => {
  const out = tempDir(t);
  const env: Record<string, string> = {
    AGENTES_RUNTIME_TOKEN: TOKEN,
    AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN,
    // Porta "discard": se a CLI tentasse a rede, o erro seria "runtime indisponível".
    AGENTES_RUNTIME_URL: "http://127.0.0.1:9",
    AGENTES_PUBLISHER_OUT_DIR: out,
  };
  for (const key of ["PATH", "Path", "SystemRoot", "TEMP", "TMP"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  const result = spawnSync(process.execPath, [path.join(PUBLISHER_ROOT, "src", "cli.ts"), "snapshot"], { env, encoding: "utf8", timeout: 30_000 });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /falha \(nada foi publicado\): AGENTES_RUNTIME_WRITE_TOKEN está definido/);
  assert.doesNotMatch(result.stderr, /runtime indisponível/);
  for (const output of [result.stdout, result.stderr]) {
    assert.equal(output.includes(WRITE_TOKEN), false);
    assert.equal(output.includes(TOKEN), false);
  }
});

test("12.2/V21: status 2.0 (chat ativo) é recusado com a mensagem fixa de planejamento e nada é coletado", async (t) => {
  const runtime = await startRuntime(loadConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_PORT: "0" }, { allowEphemeralPort: true }));
  t.after(() => runtime.close());
  const config = loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN }, { runtimeUrl: runtime.url, outDir: tempDir(t) });
  // Simula um runtime com o chat ativo: só /api/status muda para 2.0.
  const withStatusV2 = async (input: string, init: RequestInit): Promise<Response> => {
    const response = await fetch(input, init);
    if (!input.endsWith("/api/status")) return response;
    const body = (await response.json()) as Record<string, unknown>;
    const v2 = {
      ...body,
      schemaVersion: "2.0",
      rejected: { ...(body.rejected as object), writeForbidden: 0, rateLimited: 0 },
      security: { ...SECURITY_POSTURE_V2 },
      chat: { mode: "normal", conversations: { stored: 0, capacity: 50 }, textBytes: { stored: 0, capacity: 2097152 }, idempotency: { stored: 0, capacity: 1000 } },
    };
    return new Response(JSON.stringify(v2), { status: 200, headers: { "content-type": "application/json" } });
  };
  const { PLANNING_UNAVAILABLE } = await import("../src/collect.ts");
  await assert.rejects(collect(config, withStatusV2), (error: unknown) => error instanceof PublisherError && error.message === PLANNING_UNAVAILABLE);
  // Sem a simulação, o mesmo runtime (status 1.0) continua coletável.
  const data = await collect(config);
  assert.equal(data.status.schemaVersion, "1.0");
});

test("12.2: evento de planejamento em /api/events → falha fechada com a mensagem da ADR; nada é coletado", async (t) => {
  const { PLANNING_EVENT_SOURCE, PLANNING_UNAVAILABLE } = await import("../src/collect.ts");
  const { PLANNING_SOURCE } = await import("../../runtime/src/tasks/taskManager.ts");
  assert.equal(PLANNING_EVENT_SOURCE, PLANNING_SOURCE, "o Publisher e o runtime usam a mesma origem");
  const runtime = await startRuntime(loadConfig({ AGENTES_RUNTIME_TOKEN: TOKEN, AGENTES_RUNTIME_PORT: "0" }, { allowEphemeralPort: true }));
  t.after(() => runtime.close());
  const config = loadPublisherConfig({ AGENTES_RUNTIME_TOKEN: TOKEN }, { runtimeUrl: runtime.url, outDir: tempDir(t) });
  const planning = {
    sequence: 1,
    recordedAt: "2026-12-14T12:00:00.000Z",
    status: "accepted",
    event: {
      event_id: "e1",
      source: PLANNING_SOURCE,
      event_type: "task",
      schema_version: "1.0",
      occurred_at: "2026-12-14T12:00:00Z",
      task_id: "task_1",
      root_task_id: "task_1",
      aggregate: { type: "task", id: "task_1", version: 1 },
      payload: { state: "planned", created_at: "2026-12-14T12:00:00Z" },
    },
  };
  // Simula /api/events com um evento de planejamento; o status continua 1.0 (falha indireta ausente).
  const withPlanning = async (input: string, init: RequestInit): Promise<Response> => {
    const response = await fetch(input, init);
    if (!input.includes("/api/events?")) return response;
    const body = (await response.json()) as Record<string, unknown>;
    return new Response(JSON.stringify({ ...body, events: [planning], total: 1 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  await assert.rejects(collect(config, withPlanning), (error: unknown) => error instanceof PublisherError && error.message === PLANNING_UNAVAILABLE);
  const withSource = (source: string) => async (input: string, init: RequestInit): Promise<Response> => {
    const response = await fetch(input, init);
    if (!input.includes("/api/events?")) return response;
    const body = (await response.json()) as Record<string, unknown>;
    const event = { ...planning, event: { ...planning.event, source } };
    return new Response(JSON.stringify({ ...body, events: [event], total: 1 }), { status: 200, headers: { "content-type": "application/json" } });
  };
  // SR-6 / 5B-1 (2026-12-23): todo o espaço interno `agentes:` é recusado, inclusive a futura origem de execução e variações de caixa.
  for (const source of ["agentes://runtime/execution", "agentes://runtime/other", "AGENTES://runtime/planning", "Agentes://conversations/c1/messages/m1", "agentes:x"]) {
    await assert.rejects(collect(config, withSource(source)), (error: unknown) => error instanceof PublisherError && error.message === PLANNING_UNAVAILABLE, source);
  }
  // Origem externa ao espaço interno é coletada normalmente (controle positivo).
  for (const source of ["urn:agentes:runtime", "runtime", "https://example.test/agentes:"]) {
    assert.equal((await collect(config, withSource(source))).events.length, 1, source);
  }
});
