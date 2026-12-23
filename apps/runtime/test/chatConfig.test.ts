// Configuração do chat da 5A (ADR 0003 rev. 6, seções 4.3, 5.5 e 12.1; decisão H4).
// Com o flag desligado (padrão), o servidor responde exatamente como antes (K1) e o
// status continua 1.0. O comportamento com o flag ligado (passo 7) está em chatHttp.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";

import { parseRuntimeStatus, SECURITY_POSTURE } from "../../../packages/contracts/src/index.ts";
import { ConfigError, loadConfig } from "../src/config.ts";
import { auth, rawRequest, startTestRuntime, TEST_TOKEN } from "./helpers.ts";

const WRITE_TOKEN = "teste-token-escrita-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
const env = (overrides: Record<string, string | undefined> = {}) => ({ AGENTES_RUNTIME_TOKEN: TEST_TOKEN, ...overrides });

test("chat desligado por padrão; sem token de escrita", () => {
  const config = loadConfig(env());
  assert.equal(config.chatEnabled, false);
  assert.equal(config.writeToken, null);
  assert.equal(loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: "false" })).chatEnabled, false);
});

test("chat desligado: o token de escrita do ambiente é ignorado (nem validado, nem guardado)", () => {
  for (const value of [WRITE_TOKEN, TEST_TOKEN, "curto", ""]) {
    const config = loadConfig(env({ AGENTES_RUNTIME_WRITE_TOKEN: value }));
    assert.equal(config.chatEnabled, false);
    assert.equal(config.writeToken, null, value);
  }
});

test("flag aceita só os literais true e false (falha fechada)", () => {
  for (const value of ["1", "0", "yes", "TRUE", "True", " true", "true ", "on", ""]) {
    assert.throws(() => loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: value, AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN })), ConfigError, JSON.stringify(value));
  }
});

test("chat ligado exige token de escrita com a mesma política de formato", () => {
  const config = loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN }));
  assert.equal(config.chatEnabled, true);
  assert.equal(config.writeToken?.reveal(), WRITE_TOKEN);
  assert.ok(Object.isFrozen(config));
  for (const token of [undefined, "", "curto", "x".repeat(513), `${"a".repeat(20)} ${"b".repeat(20)}`, "ab".repeat(20), "á".repeat(40)]) {
    assert.throws(
      () => loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: token })),
      (error: unknown) => error instanceof ConfigError && error.message.includes("AGENTES_RUNTIME_WRITE_TOKEN"),
      String(token),
    );
  }
});

test("token de escrita igual ao de leitura impede o início", () => {
  assert.throws(() => loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: TEST_TOKEN })), /diferente de AGENTES_RUNTIME_TOKEN/);
});

test("nenhuma mensagem de erro nem serialização da configuração contém algum dos tokens", () => {
  const leakedWrite = "segredo-escrita segredo-escrita segredo-escrita";
  try {
    loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: leakedWrite }));
    assert.fail("deveria falhar");
  } catch (error) {
    assert.ok(!(error as Error).message.includes("segredo"));
  }
  try {
    loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: TEST_TOKEN }));
    assert.fail("deveria falhar");
  } catch (error) {
    assert.ok(!(error as Error).message.includes(TEST_TOKEN));
  }
  const config = loadConfig(env({ AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN }));
  for (const rendered of [JSON.stringify(config), inspect(config, { depth: 5 }), String(config.writeToken), `${config.writeToken}`, String(config.token), `${config.token}`]) {
    assert.equal(rendered.includes(WRITE_TOKEN), false);
    // RV-A-I3: o token de leitura também fica em `Secret`.
    assert.equal(rendered.includes(TEST_TOKEN), false);
  }
  assert.equal(config.token.reveal(), TEST_TOKEN);
});

/**
 * K1 / R11: com o flag desligado, as rotas de chat não existem e o pipeline atual
 * responde como antes, mesmo com AGENTES_RUNTIME_WRITE_TOKEN no ambiente. Rotas da
 * seção 5.1 com POST → 405 antes da autenticação; GET sem token → 401; GET com token
 * de leitura → 404; preflight de POST → 403. O token de escrita não autentica nenhuma
 * rota existente (cada rota aceita um único token).
 */
for (const chat of ["false", "unset"] as const) {
  test(`servidor com AGENTES_RUNTIME_CHAT_ENABLED=${chat}: comportamento atual preservado e status 1.0`, async () => {
    const runtime = await startTestRuntime(chat === "false" ? { AGENTES_RUNTIME_CHAT_ENABLED: "false", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN } : { AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN });
    try {
      const port = runtime.port;
      const cid = "conv_00000000-0000-4000-8000-000000000001";
      const tid = "task_00000000-0000-4000-8000-000000000002";
      const routes = [
        "/api/conversations",
        `/api/conversations/${cid}`,
        `/api/conversations/${cid}/messages`,
        `/api/conversations/${cid}/tasks`,
        `/api/conversations/${cid}/tasks/${tid}`,
        `/api/conversations/${cid}/tasks/${tid}/plan`,
        `/api/conversations/${cid}/tasks/${tid}/cancel`,
        `/api/conversations/${cid}/tasks/${tid}/approve`,
        "/api/tasks",
      ];
      const json = { "Content-Type": "application/json" };
      for (const path of routes) {
        assert.equal((await rawRequest(port, path, { method: "POST", headers: { ...auth(WRITE_TOKEN), ...json }, body: "{}" })).status, 405, `POST ${path}`);
        assert.equal((await rawRequest(port, path, { method: "POST", headers: json, body: "{}" })).status, 405, `POST sem token ${path}`);
        assert.equal((await rawRequest(port, path)).status, 401, `GET sem token ${path}`);
        assert.equal((await rawRequest(port, path, { headers: auth(WRITE_TOKEN) })).status, 401, `GET com token de escrita ${path}`);
        const withRead = await rawRequest(port, path, { headers: auth() });
        assert.equal(withRead.status, 404, `GET com token de leitura ${path}`);
        assert.deepEqual(JSON.parse(withRead.body), { error: "not-found" });
        const preflight = await rawRequest(port, path, {
          method: "OPTIONS",
          headers: { Origin: "http://127.0.0.1:5173", "Access-Control-Request-Method": "POST" },
        });
        assert.equal(preflight.status, 403, `preflight POST ${path}`);
      }

      // O token de escrita não abre rotas de observabilidade nem o stream.
      for (const path of ["/api/agents", "/api/state", "/api/status", "/api/events", "/api/events/stream"]) {
        assert.equal((await rawRequest(port, path, { headers: auth(WRITE_TOKEN) })).status, 401, path);
      }

      const status = await rawRequest(port, "/api/status", { headers: auth() });
      assert.equal(status.status, 200);
      const parsed = parseRuntimeStatus(JSON.parse(status.body));
      assert.equal(parsed.schemaVersion, "1.0");
      assert.equal(parsed.security.control, SECURITY_POSTURE.control);
      assert.equal(status.body.includes(WRITE_TOKEN), false);
    } finally {
      await runtime.close();
    }
  });
}
