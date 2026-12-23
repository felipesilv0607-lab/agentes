/**
 * Passo 8 (ADR 0003, V19): proxy REAL do Vite (modo `runtime`) contra o runtime REAL com o
 * chat ligado. Verifica a lista fechada, K9, a separação dos tokens (leitura só na
 * observabilidade; escrita só no chat e no stream) e K11 (erro de proxy sem URL).
 */

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { request as httpRequest } from "node:http";

import { createServer } from "vite";

import { PROXY_ERROR_LINE } from "../proxyGuard.ts";
import { RuntimeChatProvider } from "../src/services/chat/RuntimeChatProvider.ts";
import { CATALOG_IDS } from "../src/services/observability/mapping.ts";

const READ_TOKEN = "teste-chatproxy-leitura-0123456789abcdefghijklmn";
const WRITE_TOKEN = "teste-chatproxy-escrita-0123456789abcdefghijklmn";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** GET com `Host` arbitrário (o fetch não deixa trocar o Host). Devolve status e o início do corpo. */
function rawGet(url: string, headers: Record<string, string>, collectMs?: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: "GET", headers }, (res) => {
      // Stream: coleta por `collectMs` e encerra.
      if (collectMs !== undefined) setTimeout(() => res.destroy(), collectMs);
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
        if (body.length > 4096) res.destroy();
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("close", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

let keyCounter = 0;
const newKey = (): string => `00000000-0000-4000-9000-${(keyCounter += 1).toString(16).padStart(12, "0")}`;

test("proxy com chat: lista fechada, K9, tokens separados por rota e K11", async () => {
  const runtimePort = await freePort();
  const child = spawn(process.execPath, ["src/main.ts"], {
    cwd: path.resolve(root, "../runtime"),
    env: { ...process.env, AGENTES_RUNTIME_TOKEN: READ_TOKEN, AGENTES_RUNTIME_PORT: String(runtimePort), AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN },
    stdio: "ignore",
  });
  const runtimeUrl = `http://127.0.0.1:${runtimePort}`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${runtimeUrl}/health`)).ok) break;
    } catch {
      // ainda iniciando
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const env = { AGENTES_RUNTIME_TOKEN: READ_TOKEN, AGENTES_RUNTIME_URL: runtimeUrl, AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN };
  Object.assign(process.env, env);
  const server = await createServer({ root, configFile: path.join(root, "vite.config.ts"), mode: "runtime", logLevel: "error", server: { port: 0, strictPort: false, hmr: false } });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const base = `${origin}/runtime-api`;
  const dashboard = { "x-agentes-dashboard": "1" };
  const post = (route: string, body: unknown, extra: Record<string, string> = {}) =>
    fetch(`${base}${route}`, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { ...dashboard, origin, "sec-fetch-site": "same-origin", "content-type": "application/json", "idempotency-key": newKey(), ...extra },
    });
  try {
    // Observabilidade com o token de LEITURA (o runtime recusa o de escrita ali).
    assert.equal((await fetch(`${base}/api/status`, { headers: dashboard })).status, 200);
    // Chat com o token de ESCRITA (o runtime responderia 403 write-forbidden ao de leitura).
    const list = await fetch(`${base}/api/conversations`, { headers: dashboard });
    assert.equal(list.status, 200);
    const created = await post("/api/conversations", { title: "Proxy" });
    assert.equal(created.status, 201);
    const conversation = (await created.json()) as { id: string };
    const sent = await post(`/api/conversations/${conversation.id}/messages`, { text: "Revise o código do login." });
    assert.equal(sent.status, 201);
    const result = (await sent.json()) as { outcome: string; taskId: string | null };
    assert.equal(result.outcome, "plan");
    const plan = await fetch(`${base}/api/conversations/${conversation.id}/tasks/${result.taskId}/plan`, { headers: dashboard });
    assert.equal(plan.status, 200);
    const planText = await plan.text();
    assert.ok(!planText.includes(WRITE_TOKEN) && !planText.includes(READ_TOKEN), "tokens nunca voltam ao cliente");
    assert.match(planText, /"executable":false/);

    // K9 e lista fechada: recusados pela guarda (403) antes de chegar ao runtime.
    const refused: [string, Promise<Response>][] = [
      ["POST com Sec-Fetch-Site vazio", post("/api/conversations", {}, { "sec-fetch-site": "" })],
      ["POST sem Sec-Fetch-Site", fetch(`${base}/api/conversations`, { method: "POST", body: "{}", headers: { ...dashboard, origin, "content-type": "application/json", "idempotency-key": newKey() } })],
      ["GET com barra dupla (B-1)", fetch(`${base}//api/conversations`, { headers: dashboard })],
      ["GET com barra dupla interna (B-1)", fetch(`${base}/api//conversations`, { headers: dashboard })],
      ["GET com ID malformado (B-1)", fetch(`${base}/api/conversations/conv_x`, { headers: dashboard })],
      ["OPTIONS em rota de chat", fetch(`${base}/api/conversations`, { method: "OPTIONS", headers: { ...dashboard, origin } })],
      ["PUT em rota de chat", fetch(`${base}/api/conversations`, { method: "PUT", body: "{}", headers: { ...dashboard, origin, "sec-fetch-site": "same-origin", "content-type": "application/json" } })],
      ["POST cross-site", post("/api/conversations", {}, { "sec-fetch-site": "cross-site" })],
      ["POST com Origin de outra porta", post("/api/conversations", {}, { origin: "http://127.0.0.1:3000" })],
      ["POST text/plain", post("/api/conversations", {}, { "content-type": "text/plain" })],
      ["POST sem cabeçalho do dashboard", fetch(`${base}/api/conversations`, { method: "POST", body: "{}", headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json" } })],
      ["approve", post(`/api/conversations/${conversation.id}/tasks/${result.taskId}/approve`, {})],
      ["/api/chat", post("/api/chat", { text: "x" })],
      ["POST em rota de observabilidade", post("/api/status", {})],
    ];
    for (const [label, pending] of refused) {
      const response = await pending;
      assert.equal(response.status, 403, label);
      assert.deepEqual(await response.json(), { error: "proxy-request-not-allowed" }, label);
    }
    // HEAD em rota de chat: recusado (sem corpo na resposta de HEAD).
    assert.equal((await fetch(`${base}/api/conversations`, { method: "HEAD", headers: dashboard })).status, 403);

    // O `Authorization` do cliente é descartado e trocado pelo token da rota: o de escrita
    // enviado pelo cliente para observabilidade não chega (o runtime o recusaria ali).
    assert.equal((await fetch(`${base}/api/status`, { headers: { ...dashboard, authorization: `Bearer ${WRITE_TOKEN}` } })).status, 200);
    assert.equal((await fetch(`${base}/api/conversations`, { headers: { ...dashboard, authorization: `Bearer ${READ_TOKEN}` } })).status, 200);

    // K9 com Host `localhost` (fora da origem fixa): chat recusado; stream aberto só com o
    // token de leitura, então nenhum evento de chat chega a ele (M-1).
    const localhost = `localhost:${address.port}`;
    assert.equal((await rawGet(`${base}/api/conversations`, { ...dashboard, host: localhost })).status, 403);

    // O stream na origem fixa recebe o token de escrita: um `chat.message` chega de fato.
    const controller = new AbortController();
    const stream = await fetch(`${base}/api/events/stream`, { headers: dashboard, signal: controller.signal });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let streamed = "";
    const trigger = post(`/api/conversations/${conversation.id}/messages`, { text: "Escreva testes do login." });
    const deadline = Date.now() + 5000;
    while (!streamed.includes("event: chat.message") && Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 500))]);
      if (chunk && !chunk.done) streamed += decoder.decode(chunk.value, { stream: true });
    }
    assert.equal((await trigger).status, 201);
    assert.match(streamed, /event: chat\.message/, "o stream com o token de escrita entrega eventos de chat");
    controller.abort();

    // Stream com Host `localhost`: aberto com o token de leitura; mesmo com nova mensagem,
    // nenhum evento de chat aparece nele.
    const localStream = rawGet(`${base}/api/events/stream`, { ...dashboard, host: localhost }, 1500);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await post(`/api/conversations/${conversation.id}/messages`, { text: "Revise a segurança." })).status, 201);
    const local = await localStream;
    assert.equal(local.status, 200);
    assert.doesNotMatch(local.body, /chat\.message|task\.updated/, "stream fora da origem fixa não recebe eventos de chat");

    // Passo 9: o provedor LOCAL do dashboard contra o runtime REAL pelo proxy REAL. O fetch
    // acrescenta só o que o navegador acrescentaria sozinho (Origin e Sec-Fetch-Site).
    const provider = new RuntimeChatProvider({
      baseUrl: base,
      knownAgentIds: CATALOG_IDS,
      health: { get: () => ({ startedAt: "real", chatEnabled: true, online: true, failClosed: false }), subscribe: () => () => undefined },
      chatEvents: { subscribe: () => () => undefined },
      fetch: (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string>), origin, "sec-fetch-site": "same-origin" } }),
    });
    provider.start();
    for (let i = 0; i < 50 && provider.getState().loading; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await provider.createConversation("Provedor real");
    await provider.send("Corrija o bug do login e escreva testes, sem publicar.");
    for (let i = 0; i < 50 && Object.keys(provider.getState().plans).length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    let chatState = provider.getState();
    assert.equal(chatState.error, null, "sem erro de contrato com o runtime real");
    assert.equal(chatState.messages.length, 2);
    const realTask = chatState.tasks.find((item) => item.conversationId === chatState.activeConversationId)!;
    assert.ok(realTask && chatState.plans[realTask.id], "plano real validado pelo contrato no cliente");
    assert.ok(chatState.plans[realTask.id]!.steps.every((step) => step.permissionPreview.executable === false));
    await provider.cancel(realTask.id);
    chatState = provider.getState();
    assert.equal(chatState.error, null);
    assert.equal(chatState.tasks.find((item) => item.id === realTask.id)!.state, "cancelled");
    // Paridade com o DEMO (M4): o plano gravado no runtime não muda com o cancelamento.
    assert.ok(chatState.plans[realTask.id]!.steps.every((step) => step.assignmentState === "proposed"));
    provider.stop();

    // K11: runtime fora do ar → erro de proxy registrado sem URL (sem IDs).
    child.kill("SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const captured: string[] = [];
    const originals = { error: console.error, warn: console.warn, log: console.log };
    const capture = (...args: unknown[]): void => void captured.push(args.map(String).join(" "));
    console.error = capture;
    console.warn = capture;
    console.log = capture;
    try {
      const failed = await fetch(`${base}/api/conversations/${conversation.id}/messages`, { headers: dashboard }).catch(() => null);
      assert.ok(failed === null || failed.status >= 500);
      await new Promise((resolve) => setTimeout(resolve, 100));
    } finally {
      Object.assign(console, originals);
    }
    assert.ok(captured.some((line) => line.includes(PROXY_ERROR_LINE)), `linha fixa registrada: ${JSON.stringify(captured)}`);
    assert.equal(captured.join("\n").includes(conversation.id), false, "ID da conversa não aparece no log");
    assert.equal(captured.join("\n").includes(String(runtimePort)), false, "endereço do runtime não aparece no log");
  } finally {
    await server.close();
    child.kill("SIGKILL");
    for (const name of Object.keys(env)) delete process.env[name];
  }
});
