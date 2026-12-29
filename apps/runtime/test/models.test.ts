import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";

import { ConfigError } from "../src/config.ts";
import { loadModelGatewayConfig, parseOllamaBaseUrl } from "../src/models/config.ts";
import { createContentGuard } from "../src/models/contentGuard.ts";
import { createModelGateway, normalizeRequest } from "../src/models/gateway.ts";
import { ANTHROPIC_API_VERSION, ANTHROPIC_MESSAGES_URL } from "../src/models/providers/anthropic.ts";
import { OPENAI_CHAT_URL } from "../src/models/providers/openai.ts";
import { ModelGatewayError } from "../src/models/types.ts";
import type { FetchLike, ModelErrorCode } from "../src/models/types.ts";

const ANTHROPIC_KEY = "sk-ant-teste-0123456789abcdefghijklmnop";
const OPENAI_KEY = "sk-teste-openai-0123456789abcdefghijkl";
const ENV = {
  AGENTES_MODEL_GATEWAY_ENABLED: "true",
  AGENTES_ANTHROPIC_API_KEY: ANTHROPIC_KEY,
  AGENTES_OPENAI_API_KEY: OPENAI_KEY,
  AGENTES_OPENAI_MODEL: "modelo-openai-teste",
  AGENTES_OLLAMA_MODEL: "llama3.2",
};
const ask = { messages: [{ role: "user" as const, content: "Diga ok." }], maxOutputTokens: 64 };

interface Captured {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

/** Provedor simulado: devolve a resposta indicada e registra a requisição. */
function fakeFetch(respond: (call: Captured) => Response | Promise<Response>): { fetch: FetchLike; calls: Captured[] } {
  const calls: Captured[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const call = { url, init, body: JSON.parse(String(init.body)) as Record<string, unknown>, headers: init.headers as Record<string, string> };
      calls.push(call);
      return respond(call);
    },
  };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

async function expectCode(promise: Promise<unknown>, code: ModelErrorCode): Promise<ModelGatewayError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ModelGatewayError, String(error));
    assert.equal(error.code, code, error.message);
    return error;
  }
  assert.fail(`esperava erro ${code}`);
}

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------

test("configuração: desativado por padrão, sem provedores; só AGENTES_* é lido", () => {
  const config = loadModelGatewayConfig({ ANTHROPIC_API_KEY: ANTHROPIC_KEY, OPENAI_API_KEY: OPENAI_KEY });
  assert.equal(config.enabled, false);
  assert.deepEqual([config.ollama, config.openai, config.anthropic], [null, null, null]);
  assert.equal(loadModelGatewayConfig({ AGENTES_MODEL_GATEWAY_ENABLED: "1" }).enabled, false);
});

test("configuração: credenciais ausentes deixam o provedor sem configuração; OpenAI exige modelo", () => {
  const config = loadModelGatewayConfig({ AGENTES_MODEL_GATEWAY_ENABLED: "true", AGENTES_OPENAI_API_KEY: OPENAI_KEY });
  assert.equal(config.openai, null);
  assert.equal(loadModelGatewayConfig(ENV).anthropic?.model, "claude-opus-5-5");
});

test("configuração: valores inválidos impedem o início, e o erro não contém o valor", () => {
  const bad: Array<Record<string, string>> = [
    { AGENTES_ANTHROPIC_API_KEY: "curta" },
    { AGENTES_ANTHROPIC_API_KEY: `${ANTHROPIC_KEY} com espaço` },
    { AGENTES_OPENAI_MODEL: "modelo inválido" },
    { AGENTES_MODEL_TIMEOUT_MS: "10" },
    { AGENTES_MODEL_MAX_CALLS_PER_MINUTE: "0" },
    { AGENTES_OLLAMA_BASE_URL: "http://192.168.0.10:11434" },
  ];
  for (const env of bad) {
    assert.throws(() => loadModelGatewayConfig(env), (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      for (const value of Object.values(env)) if (value.length > 8) assert.ok(!error.message.includes(value));
      return true;
    }, JSON.stringify(Object.keys(env)));
  }
});

test("configuração: Ollama só em loopback http, sem caminho nem credenciais", () => {
  assert.equal(parseOllamaBaseUrl(undefined), "http://127.0.0.1:11434");
  assert.equal(parseOllamaBaseUrl("http://localhost:11434"), "http://localhost:11434");
  for (const url of ["https://127.0.0.1:11434", "http://example.com", "http://user:pw@127.0.0.1:1", "http://127.0.0.1:1/api", "http://127.0.0.1.nip.io"]) {
    assert.throws(() => parseOllamaBaseUrl(url), ConfigError, url);
  }
});

test("chaves nunca aparecem em JSON, String ou inspect da configuração", () => {
  const config = loadModelGatewayConfig(ENV);
  for (const text of [JSON.stringify(config), inspect(config, { depth: 5 }), String(config.anthropic?.apiKey), `${config.openai?.apiKey}`]) {
    assert.ok(!text.includes(ANTHROPIC_KEY) && !text.includes(OPENAI_KEY), text.slice(0, 80));
  }
});

// ---------------------------------------------------------------------------
// Adaptadores (provedores simulados; nenhuma chamada real)
// ---------------------------------------------------------------------------

test("Anthropic: endpoint, cabeçalhos, corpo sem temperature e resposta normalizada", async () => {
  const fake = fakeFetch(() => json({
    model: "claude-opus-5-5",
    content: [{ type: "thinking", thinking: "" }, { type: "text", text: "o" }, { type: "text", text: "k" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 12, output_tokens: 3 },
  }));
  const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch });
  const response = await gateway.generate("anthropic", { ...ask, system: "Seja breve." });
  assert.deepEqual(
    { ...response, latencyMs: 0 },
    { provider: "anthropic", model: "claude-opus-5-5", text: "ok", finishReason: "stop", usage: { inputTokens: 12, outputTokens: 3 }, latencyMs: 0 },
  );
  const [call] = fake.calls;
  assert.equal(call?.url, ANTHROPIC_MESSAGES_URL);
  assert.equal(call?.headers["x-api-key"], ANTHROPIC_KEY);
  assert.equal(call?.headers["anthropic-version"], ANTHROPIC_API_VERSION);
  assert.equal(call?.init.redirect, "error");
  assert.deepEqual(call?.body, { model: "claude-opus-5-5", max_tokens: 64, messages: [{ role: "user", content: "Diga ok." }], system: "Seja breve.", fallbacks: "default" });
  assert.ok(!("temperature" in (call?.body ?? {})));
});

test("Anthropic: recusa (stop_reason refusal) e modelo de fallback ficam registrados", async () => {
  const fake = fakeFetch(() => json({ model: "claude-opus-4-8", content: [], stop_reason: "refusal", usage: { input_tokens: 5, output_tokens: 0 } }));
  const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch });
  const response = await gateway.generate("anthropic", ask);
  assert.deepEqual([response.finishReason, response.text, response.model], ["refusal", "", "claude-opus-4-8"]);
  assert.equal(gateway.usage()[0]?.model, "claude-opus-4-8");
});

test("Anthropic: modelo sem fallback no servidor não recebe o parâmetro nem o beta", async () => {
  const fake = fakeFetch(() => json({ model: "claude-haiku-5-5", content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
  const gateway = createModelGateway(loadModelGatewayConfig({ ...ENV, AGENTES_ANTHROPIC_MODEL: "claude-haiku-5-5" }), { fetch: fake.fetch });
  await gateway.generate("anthropic", ask);
  assert.ok(!("fallbacks" in (fake.calls[0]?.body ?? {})));
  assert.equal(fake.calls[0]?.headers["anthropic-beta"], undefined);
});

test("OpenAI: endpoint, autorização, system como mensagem e resposta normalizada", async () => {
  const fake = fakeFetch(() => json({ model: "modelo-openai-teste", choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "length" }], usage: { prompt_tokens: 7, completion_tokens: 64 } }));
  const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch });
  const response = await gateway.generate("openai", { ...ask, system: "S" });
  assert.deepEqual([response.text, response.finishReason, response.usage], ["ok", "length", { inputTokens: 7, outputTokens: 64 }]);
  assert.equal(fake.calls[0]?.url, OPENAI_CHAT_URL);
  assert.equal(fake.calls[0]?.headers.authorization, `Bearer ${OPENAI_KEY}`);
  assert.deepEqual(fake.calls[0]?.body, { model: "modelo-openai-teste", messages: [{ role: "system", content: "S" }, { role: "user", content: "Diga ok." }], max_completion_tokens: 64 });
});

test("OpenAI: campo refusal vira finishReason refusal, sem texto", async () => {
  const fake = fakeFetch(() => json({ model: "m", choices: [{ message: { content: null, refusal: "não posso" }, finish_reason: "stop" }] }));
  const response = await createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch }).generate("openai", ask);
  assert.deepEqual([response.finishReason, response.text, response.usage], ["refusal", "", null]);
});

test("Ollama: chamada local sem credencial e sem streaming", async () => {
  const fake = fakeFetch(() => json({ model: "llama3.2", message: { role: "assistant", content: "ok" }, done: true, done_reason: "stop", prompt_eval_count: 9, eval_count: 2 }));
  const response = await createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch }).generate("ollama", ask);
  assert.deepEqual([response.text, response.usage], ["ok", { inputTokens: 9, outputTokens: 2 }]);
  assert.equal(fake.calls[0]?.url, "http://127.0.0.1:11434/api/chat");
  assert.equal(fake.calls[0]?.body.stream, false);
  assert.ok(!Object.keys(fake.calls[0]?.headers ?? {}).some((h) => /authorization|api-key/i.test(h)));
});

// ---------------------------------------------------------------------------
// Erros, limites e indisponibilidade
// ---------------------------------------------------------------------------

test("gateway desativado e provedor sem configuração são recusados sem chamar a rede", async () => {
  const fake = fakeFetch(() => json({}));
  await expectCode(createModelGateway(loadModelGatewayConfig({ ...ENV, AGENTES_MODEL_GATEWAY_ENABLED: "false" }), { fetch: fake.fetch }).generate("anthropic", ask), "gateway-disabled");
  await expectCode(createModelGateway(loadModelGatewayConfig({ AGENTES_MODEL_GATEWAY_ENABLED: "true" }), { fetch: fake.fetch }).generate("anthropic", ask), "provider-not-configured");
  await expectCode(createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch }).generate("desconhecido" as "anthropic", ask), "invalid-request");
  assert.equal(fake.calls.length, 0);
});

test("tempo-limite: provedor que não responde gera timeout", async () => {
  const fake = fakeFetch((call) => new Promise<Response>((_, reject) => call.init.signal?.addEventListener("abort", () => reject(new Error("abort")))));
  const gateway = createModelGateway(loadModelGatewayConfig({ ...ENV, AGENTES_MODEL_TIMEOUT_MS: "1000" }), { fetch: fake.fetch });
  const started = Date.now();
  await expectCode(gateway.generate("ollama", ask), "timeout");
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(gateway.status().calls, { total: 1, failed: 1 });
});

test("indisponibilidade, limites e credencial recusada são classificados sem vazar corpo nem chave", async () => {
  const cases: Array<[() => Response | Promise<Response>, ModelErrorCode, number | null]> = [
    [() => Promise.reject(new TypeError("fetch failed: ECONNREFUSED")), "unavailable", null],
    [() => json({ error: { message: `chave ${ANTHROPIC_KEY} inválida` } }, 401), "auth-failed", 401],
    [() => json({ error: { type: "rate_limit_error" } }, 429, { "retry-after": "17" }), "rate-limited", 429],
    [() => json({ error: { type: "overloaded_error" } }, 529), "unavailable", 529],
    [() => json({ error: {} }, 500), "unavailable", 500],
    [() => json({ error: { type: "invalid_request_error" } }, 400), "provider-error", 400],
    [() => new Response("<html>não é json</html>", { status: 200 }), "bad-response", 200],
    [() => json({ sem: "content" }), "bad-response", null],
    [() => new Response("x".repeat(3 * 1024 * 1024), { status: 200 }), "bad-response", null],
  ];
  for (const [respond, code, httpStatus] of cases) {
    const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fakeFetch(respond).fetch });
    const error = await expectCode(gateway.generate("anthropic", ask), code);
    assert.equal(error.httpStatus, httpStatus);
    assert.ok(!error.message.includes(ANTHROPIC_KEY) && !error.message.includes("inválida"), error.message);
    if (code === "rate-limited") assert.equal(error.retryAfterSeconds, 17);
  }
});

test("C-07: 429/529 com corpo grande mantêm a classificação e o retry-after (corpo de erro não é lido)", async () => {
  const big = "x".repeat(3 * 1024 * 1024);
  for (const [status, code] of [[429, "rate-limited"], [529, "unavailable"]] as const) {
    const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fakeFetch(() => new Response(big, { status, headers: { "retry-after": "9" } })).fetch });
    const error = await expectCode(gateway.generate("anthropic", ask), code);
    assert.equal(error.retryAfterSeconds, 9);
  }
});

test("limite local por minuto e de chamadas simultâneas", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  const fake = fakeFetch(async () => {
    await hold;
    return json({ model: "llama3.2", message: { content: "ok" }, done_reason: "stop" });
  });
  const gateway = createModelGateway(loadModelGatewayConfig({ ...ENV, AGENTES_MODEL_MAX_CALLS_PER_MINUTE: "3" }), { fetch: fake.fetch });
  const first = gateway.generate("ollama", ask);
  const second = gateway.generate("ollama", ask);
  await expectCode(gateway.generate("ollama", ask), "busy");
  release();
  await Promise.all([first, second]);
  await gateway.generate("ollama", ask);
  await expectCode(gateway.generate("ollama", ask), "local-rate-limit");
});

test("pedido inválido é recusado antes da rede, sem repetir o conteúdo no erro", async () => {
  const invalid: unknown[] = [
    {},
    { messages: [] },
    { messages: [{ role: "system", content: "x" }] },
    { messages: [{ role: "assistant", content: "x" }] },
    { messages: [{ role: "user", content: "   " }] },
    { messages: [{ role: "user", content: "x".repeat(32_001) }] },
    { messages: [{ role: "user", content: "x", name: "y" }] },
    { messages: [{ role: "user", content: "x" }], maxOutputTokens: 0 },
    { messages: [{ role: "user", content: "x" }], maxOutputTokens: 16_001 },
    { messages: [{ role: "user", content: "x" }], temperature: 0.2 },
    { messages: Array.from({ length: 33 }, () => ({ role: "user", content: "x" })) },
  ];
  for (const request of invalid) assert.throws(() => normalizeRequest(request), (e: unknown) => e instanceof ModelGatewayError && e.code === "invalid-request", JSON.stringify(request).slice(0, 80));
});

test("guarda de saída recusa segredos e caminhos locais (defesa em profundidade)", async () => {
  const fake = fakeFetch(() => json({}));
  const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch, protectedValues: ["token-do-runtime-0123456789abcdef"] });
  const leaks = [
    // Cabeçalhos montados em tempo de execução: o literal no repositório liberaria a regra na varredura.
    ["-----BEGIN OPENSSH", "PRIVATE KEY-----\nabc"].join(" "),
    ["-----BEGIN PGP", "PRIVATE KEY BLOCK-----\nabc"].join(" "),
    ["---- BEGIN SSH2 ENCRYPTED", "PRIVATE KEY ----\nabc"].join(" "),
    ["PuTTY-User-Key", "File-3: ssh-ed25519"].join("-"),
    `use a chave ${ANTHROPIC_KEY}`,
    "ghp_0123456789abcdefghijklmnopqrstuvwxyz",
    "AKIAABCDEFGHIJKLMNOP",
    "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345",
    "veja C:\\Users\\alguem\\Documents\\x.txt",
    "abra /home/alguem/.ssh/config",
    "token-do-runtime-0123456789abcdef",
  ];
  for (const content of leaks) {
    const error = await expectCode(gateway.generate("anthropic", { messages: [{ role: "user", content }] }), "content-rejected");
    assert.ok(!error.message.includes(content.slice(0, 20)), "mensagem não repete o conteúdo");
  }
  assert.equal(fake.calls.length, 0);
});

test("RV-A-L6: guarda de saída não é contornada por escapes JSON, barras duplicadas, UNC ou base64", async () => {
  const fake = fakeFetch(() => json({}));
  const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch, protectedValues: ["token-do-runtime-0123456789abcdef"] });
  const b64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");
  const b64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");
  const bypasses = [
    "C:\\\\Users\\\\alguem\\\\x.txt", // barras duplicadas (texto JSON serializado)
    "C:\\u005cUsers\\u005calguem", // \u005c = barra invertida
    "\\u0067hp_0123456789abcdefghijklmnopqrstuvwxyz", // \u0067 = g
    "token-do-runtime-\\u00301234\\u00356789abcdef", // valor protegido com escapes
    "\\\\servidor\\c$\\Users\\alguem\\x.txt", // UNC
    "//servidor/compartilhado/Users/alguem/x", // UNC com barras normais
    "\\\\?\\C:\\Users\\alguem\\x.txt", // prefixo de caminho longo
    `segredo em base64: ${b64(["-----BEGIN RSA", "PRIVATE KEY-----\nabc"].join(" "))}`,
    `base64url: ${b64url("ghp_0123456789abcdefghijklmnopqrstuvwxyz")}`,
    `protegido em base64: ${b64("token-do-runtime-0123456789abcdef")}`,
  ];
  for (const content of bypasses) {
    await expectCode(gateway.generate("anthropic", { messages: [{ role: "user", content }] }), "content-rejected");
  }
  assert.equal(fake.calls.length, 0);
  // Sem falso positivo em texto comum (inclusive identificadores longos e JSON com escapes inofensivos).
  const guard = createContentGuard(["token-do-runtime-0123456789abcdef"]);
  for (const content of [
    "Revise a segurança do runtime e documente os riscos.",
    "função calculateTotalPriceWithDiscountAndTaxes() em apps/runtime/src/x.ts",
    '{"texto": "linha\\u0020com \\"aspas\\" e \\/barra"}',
    "SGVsbG8sIHdvcmxkISBUaGlzIGlzIGEgc2FmZSBtZXNzYWdlLg==", // base64 de texto inofensivo
    "docs/plano-conclusao.md e /api/status",
    // Revisão de 2026-12-21 (Média): URLs não são caminho UNC.
    "GET https://api.github.com/users/octocat/repos",
    "https://github.com/users/octocat/projects",
    "https://example.com/Users/alice/profile",
    "http://localhost:4318/api/users/Users/x",
  ]) {
    assert.equal(guard.check(content), null, content);
  }
  // Revisão de 2026-12-21 (Baixa): base64 desalinhado por caracteres colados e
  // segredo depois de mais de 64 trechos-isca continuam detectados.
  const secret = Buffer.from(" ghp_0123456789abcdefghijklmnopqrstuvwxyz", "utf8").toString("base64");
  for (const prefix of ["x", "ab", "abc"]) assert.notEqual(guard.check(prefix + secret), null, `desalinhado por ${prefix.length}`);
  const decoys = Array.from({ length: 200 }, (_, i) => `identificadorLongoDeTeste${String(i).padStart(4, "0")}`).join(" ");
  assert.notEqual(guard.check(`${decoys} ${secret}`), null, "segredo depois de 200 iscas");
});

test("registro de uso guarda só metadados, nunca prompt nem resposta", async () => {
  const fake = fakeFetch(() => json({ model: "claude-opus-5-5", content: [{ type: "text", text: "RESPOSTA-SECRETA" }], stop_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 2 } }));
  const gateway = createModelGateway(loadModelGatewayConfig(ENV), { fetch: fake.fetch });
  await gateway.generate("anthropic", { messages: [{ role: "user", content: "PERGUNTA-PRIVADA" }] });
  const usage = gateway.usage();
  assert.equal(usage.length, 1);
  assert.deepEqual(Object.keys(usage[0] ?? {}).sort(), ["at", "finishReason", "inputTokens", "latencyMs", "model", "outcome", "outputTokens", "provider"]);
  const serialized = JSON.stringify([usage, gateway.status()]);
  for (const forbidden of ["PERGUNTA-PRIVADA", "RESPOSTA-SECRETA", ANTHROPIC_KEY, OPENAI_KEY]) assert.ok(!serialized.includes(forbidden), forbidden);
  assert.match(usage[0]?.at ?? "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
});

test("o servidor HTTP não tem rota que acione modelos", async () => {
  const { startTestRuntime, rawRequest, auth } = await import("./helpers.ts");
  const runtime = await startTestRuntime();
  try {
    for (const path of ["/api/models", "/api/models/anthropic", "/api/generate", "/api/chat"]) {
      assert.equal((await rawRequest(runtime.port, path, { headers: auth() })).status, 404, path);
      assert.equal((await rawRequest(runtime.port, path, { method: "POST", headers: auth(), body: "{}" })).status, 405, path);
    }
  } finally {
    await runtime.close();
  }
});
