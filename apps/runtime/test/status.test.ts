import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseRuntimeStatus, SECURITY_POSTURE } from "../../../packages/contracts/src/index.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { loadModelGatewayConfig } from "../src/models/config.ts";
import { RUNTIME_VERSION } from "../src/version.ts";
import { auth, collectSse, rawRequest, startTestRuntime, TEST_TOKEN, validEvent } from "./helpers.ts";

const FAKE_ANTHROPIC_KEY = "sk-ant-teste-0123456789abcdefghijklmnop";

test("versão do runtime coincide com package.json", () => {
  const pkg = JSON.parse(readFileSync(path.join(DEFAULT_REPO_ROOT, "apps/runtime/package.json"), "utf8")) as { version: string };
  assert.equal(RUNTIME_VERSION, pkg.version);
});

test("GET /api/status exige token e conta as recusas", async () => {
  const runtime = await startTestRuntime();
  try {
    assert.equal((await rawRequest(runtime.port, "/api/status")).status, 401);
    assert.equal((await rawRequest(runtime.port, "/api/status", { headers: auth("x".repeat(40)) })).status, 401);
    assert.equal((await rawRequest(runtime.port, "/api/status", { headers: { ...auth(), Host: "evil.example:80" } })).status, 403);
    assert.equal((await rawRequest(runtime.port, "/api/status", { headers: { ...auth(), Origin: "http://evil.example" } })).status, 403);
    assert.equal((await rawRequest(runtime.port, "/api/status?x=1", { headers: auth() })).status, 400);
    assert.equal((await rawRequest(runtime.port, "/api/status", { method: "POST", headers: auth() })).status, 405);
    const response = await rawRequest(runtime.port, "/api/status", { headers: auth() });
    assert.equal(response.status, 200);
    const status = parseRuntimeStatus(JSON.parse(response.body));
    assert.deepEqual(status.rejected, { unauthorized: 2, hostNotAllowed: 1, originNotAllowed: 1, tooManyStreams: 0 });
  } finally {
    await runtime.close();
  }
});

test("GET /api/status segue o contrato e reflete dados reais do runtime", async () => {
  const runtime = await startTestRuntime({}, { maxEvents: 50 });
  try {
    runtime.events.append(validEvent());
    runtime.state.update("developer", { status: "thinking" });
    const response = await rawRequest(runtime.port, "/api/status", { headers: auth() });
    assert.equal(response.headers["cache-control"], "no-store");
    const status = parseRuntimeStatus(JSON.parse(response.body));
    assert.equal(status.runtime.version, RUNTIME_VERSION);
    assert.equal(status.runtime.startedAt, runtime.startedAt.toISOString().replace(/\.\d{3}Z$/, "Z"));
    assert.ok(status.runtime.uptimeSeconds >= 0);
    assert.equal(status.agents.total, 9);
    assert.equal(status.agents.byStatus.resting, 8);
    assert.equal(status.agents.byStatus.thinking, 1);
    assert.deepEqual(status.events, { stored: 1, capacity: 50, maxEventBytes: 65536 });
    assert.deepEqual(status.streams, { active: 0, max: 16 });
    assert.equal(status.connections.max, 128);
    assert.ok(status.connections.open >= 1);
    assert.deepEqual(status.security, SECURITY_POSTURE);
    assert.equal(status.modelGateway.enabled, false);
    assert.equal(status.modelGateway.httpRoute, "none");
    assert.deepEqual(status.modelGateway.providers.map((p) => p.configured), [false, false, false]);
  } finally {
    await runtime.close();
  }
});

test("GET /api/status conta streams SSE ativos e recusas por limite", async () => {
  const runtime = await startTestRuntime({}, { maxSseClients: 1 });
  try {
    let opened!: () => void;
    const isOpen = new Promise<void>((resolve) => (opened = resolve));
    const stream = collectSse(runtime.port, 1000, { timeoutMs: 800, onOpen: () => opened() });
    await isOpen;
    assert.equal((await rawRequest(runtime.port, "/api/events/stream", { headers: auth() })).status, 503);
    const status = parseRuntimeStatus(JSON.parse((await rawRequest(runtime.port, "/api/status", { headers: auth() })).body));
    assert.deepEqual(status.streams, { active: 1, max: 1 });
    assert.equal(status.rejected.tooManyStreams, 1);
    await stream;
  } finally {
    await runtime.close();
  }
});

test("GET /api/status não expõe token, chaves, caminhos, hostname nem PID", async () => {
  const modelGateway = loadModelGatewayConfig({ AGENTES_MODEL_GATEWAY_ENABLED: "true", AGENTES_ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, AGENTES_OLLAMA_MODEL: "llama3.2" });
  const { loadConfig } = await import("../src/config.ts");
  const { startRuntime } = await import("../src/app.ts");
  const runtime = await startRuntime(loadConfig({ AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_PORT: "0" }, { allowEphemeralPort: true }), { modelGateway });
  try {
    const body = (await rawRequest(runtime.port, "/api/status", { headers: auth() })).body;
    const status = parseRuntimeStatus(JSON.parse(body));
    assert.equal(status.modelGateway.enabled, true);
    assert.deepEqual(
      status.modelGateway.providers.map((p) => [p.id, p.configured, p.model]),
      [["ollama", true, "llama3.2"], ["openai", false, null], ["anthropic", true, "claude-opus-5-5"]],
    );
    for (const secret of [TEST_TOKEN, FAKE_ANTHROPIC_KEY, DEFAULT_REPO_ROOT, DEFAULT_REPO_ROOT.replace(/\\/g, "\\\\"), os.hostname(), os.userInfo().username]) {
      assert.ok(!body.includes(secret), `status vazou: ${secret.slice(0, 6)}…`);
    }
    for (const key of ["pid", "hostname", "path", "port", "token", "apiKey", "env", "baseUrl"]) {
      assert.ok(!new RegExp(`"${key}"`, "i").test(body), `chave proibida no status: ${key}`);
    }
  } finally {
    await runtime.close();
  }
});
