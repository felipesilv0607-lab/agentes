/**
 * Rotas HTTP do chat (ADR 0003 rev. 6, passo 7 da seção 15.1), com
 * `AGENTES_RUNTIME_CHAT_ENABLED=true`: ordem de processamento da seção 4.3 (V10),
 * tokens e escopos (V11), isolamento (V12), cancelamento (V13), rate limiting
 * (V16), HTTP (V17), paginação (V18), SSE (V20), status 2.0 (V04), duas
 * requisições simultâneas com a mesma chave (V09), falha fechada e ausência de
 * `await` no trecho síncrono (seção 4.2, condição 1).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import path from "node:path";
import test from "node:test";

import {
  parseChatMessageEvent,
  parseConversationDto,
  parseConversationPage,
  parseMessagePage,
  parsePlanDto,
  parseSendMessageResult,
  parseTaskDto,
  parseTaskPage,
  parseTaskUpdatedEvent,
} from "../../../packages/contracts/src/chat.ts";
import type { ConversationDto, SendMessageResultDto, TaskDto } from "../../../packages/contracts/src/chat.ts";
import { parseRuntimeStatus, parseRuntimeStatusV2, SECURITY_POSTURE_V2 } from "../../../packages/contracts/src/index.ts";
import { MIN_PLANNING_RESERVE, startRuntime } from "../src/app.ts";
import type { RunningRuntime } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { PLANNING_SOURCE } from "../src/tasks/taskManager.ts";
import { auth, rawRequest, TEST_TOKEN, validEvent } from "./helpers.ts";
import type { RawResponse } from "./helpers.ts";

const WRITE_TOKEN = "teste-token-escrita-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
const E7 = "Adicione validação de e-mail no cadastro.";
const JSON_TYPE = { "Content-Type": "application/json" };
let keyCounter = 0;
const newKey = (): string => `00000000-0000-4000-9000-${(keyCounter += 1).toString(16).padStart(12, "0")}`;

interface ChatRuntime {
  runtime: RunningRuntime;
  port: number;
  advance(ms: number): void;
  close(): Promise<void>;
}

async function startChat(): Promise<ChatRuntime> {
  let clock = Date.UTC(2026, 11, 16, 12, 0, 0);
  const config = loadConfig(
    { AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_PORT: "0", AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN },
    { allowEphemeralPort: true, heartbeatMs: 50 },
  );
  const runtime = await startRuntime(config, { now: () => new Date(clock) });
  return {
    runtime,
    port: runtime.port,
    advance: (ms) => {
      clock += ms;
    },
    close: () => runtime.close(),
  };
}

const writeAuth = (): Record<string, string> => auth(WRITE_TOKEN);

function post(port: number, route: string, body: unknown, { key = newKey(), ifMatch, headers = {} }: { key?: string | null; ifMatch?: string; headers?: Record<string, string> } = {}): Promise<RawResponse> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return rawRequest(port, route, {
    method: "POST",
    body: text,
    headers: {
      ...writeAuth(),
      ...JSON_TYPE,
      "Content-Length": String(Buffer.byteLength(text)),
      ...(key === null ? {} : { "Idempotency-Key": key }),
      ...(ifMatch === undefined ? {} : { "If-Match": ifMatch }),
      ...headers,
    },
  });
}

const get = (port: number, route: string, token = WRITE_TOKEN): Promise<RawResponse> => rawRequest(port, route, { headers: auth(token) });
const errorOf = (response: RawResponse): unknown => JSON.parse(response.body);

/** Requisição HTTP escrita byte a byte (cabeçalhos repetidos, `Transfer-Encoding`). */
function rawHttp(port: number, lines: string[], body: string | Buffer = ""): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (data += chunk));
    socket.on("error", reject);
    socket.on("close", () => {
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0);
      resolve({ status, body: data.slice(data.indexOf("\r\n\r\n") + 4) });
    });
    socket.write(Buffer.concat([Buffer.from(`${[...lines, "Connection: close"].join("\r\n")}\r\n\r\n`), Buffer.from(body)]));
  });
}

async function createConversation(port: number, title?: string): Promise<ConversationDto> {
  const response = await post(port, "/api/conversations", title === undefined ? {} : { title });
  assert.equal(response.status, 201, response.body);
  return parseConversationDto(JSON.parse(response.body));
}

async function sendMessage(port: number, cid: string, text: string, key = newKey()): Promise<SendMessageResultDto> {
  const response = await post(port, `/api/conversations/${cid}/messages`, { text }, { key });
  assert.equal(response.status, 201, response.body);
  return parseSendMessageResult(JSON.parse(response.body));
}

function routesFor(cid: string, tid: string): { method: "GET" | "POST"; path: string }[] {
  return [
    { method: "GET", path: "/api/conversations" },
    { method: "POST", path: "/api/conversations" },
    { method: "GET", path: `/api/conversations/${cid}` },
    { method: "GET", path: `/api/conversations/${cid}/messages` },
    { method: "POST", path: `/api/conversations/${cid}/messages` },
    { method: "GET", path: `/api/conversations/${cid}/tasks` },
    { method: "GET", path: `/api/conversations/${cid}/tasks/${tid}` },
    { method: "GET", path: `/api/conversations/${cid}/tasks/${tid}/plan` },
    { method: "POST", path: `/api/conversations/${cid}/tasks/${tid}/cancel` },
    { method: "GET", path: "/api/tasks" },
  ];
}

const CID = "conv_00000000-0000-4000-8000-000000000001";
const TID = "task_00000000-0000-4000-8000-000000000002";

// ---------------------------------------------------------------------------
// V04 / V17: status 2.0 e rotas preexistentes com o chat ligado
// ---------------------------------------------------------------------------

test("chat ligado: status 2.0 com postura planning-write-api e bloco chat só com contagens", async () => {
  const chat = await startChat();
  try {
    const conversation = await createConversation(chat.port, "Título secreto");
    await sendMessage(chat.port, conversation.id, E7);
    const response = await get(chat.port, "/api/status", TEST_TOKEN);
    assert.equal(response.status, 200);
    const status = parseRuntimeStatusV2(JSON.parse(response.body));
    assert.deepEqual(status.security, SECURITY_POSTURE_V2);
    assert.equal(status.chat.mode, "normal");
    assert.deepEqual(status.chat.conversations, { stored: 1, capacity: 50 });
    assert.equal(status.chat.textBytes.capacity, 2 * 1024 * 1024);
    assert.ok(status.chat.textBytes.stored > 0);
    assert.deepEqual(status.chat.idempotency, { stored: 2, capacity: 1000 });
    assert.equal(status.rejected.writeForbidden, 0);
    assert.equal(status.rejected.rateLimited, 0);
    // A 1.0 recusa o status do chat ligado (o Publisher falha fechado, seção 12.2).
    assert.throws(() => parseRuntimeStatus(JSON.parse(response.body)));
    for (const secret of [WRITE_TOKEN, "Título secreto", "validação", conversation.id]) assert.equal(response.body.includes(secret), false, secret);
  } finally {
    await chat.close();
  }
});

test("chat ligado: rotas preexistentes, /api/chat e approve seguem o pipeline atual", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    for (const route of ["/api/agents", "/api/state", "/api/events"]) {
      assert.equal((await get(port, route, TEST_TOKEN)).status, 200, route);
      assert.equal((await get(port, route)).status, 401, `token de escrita em ${route}`);
    }
    // models.test.ts:296-298 e status.test.ts:28 continuam valendo com o chat ligado.
    assert.equal((await rawRequest(port, "/api/chat", { method: "POST", headers: { ...writeAuth(), ...JSON_TYPE }, body: "{}" })).status, 405);
    assert.equal((await rawRequest(port, "/api/status", { method: "POST", headers: auth() })).status, 405);
    // approve é [BLOQ] (5B): não é rota de chat.
    const approve = `/api/conversations/${CID}/tasks/${TID}/approve`;
    assert.equal((await rawRequest(port, approve, { method: "POST", headers: { ...writeAuth(), ...JSON_TYPE }, body: "{}" })).status, 405);
    assert.equal((await get(port, approve, TEST_TOKEN)).status, 404);
    assert.equal((await get(port, approve)).status, 401);
    // Preflight de POST continua recusado pelo runtime.
    const preflight = await rawRequest(port, "/api/conversations", { method: "OPTIONS", headers: { Origin: "http://127.0.0.1:5173", "Access-Control-Request-Method": "POST" } });
    assert.equal(preflight.status, 403);
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// V11: tokens e escopos
// ---------------------------------------------------------------------------

test("V11: token de leitura em qualquer rota de chat → 403 write-forbidden; sem token ou inválido → 401", async () => {
  const chat = await startChat();
  try {
    for (const { method, path: route } of routesFor(CID, TID)) {
      const read = method === "GET" ? await get(chat.port, route, TEST_TOKEN) : await rawRequest(chat.port, route, { method, headers: { ...auth(), ...JSON_TYPE }, body: "{}" });
      assert.equal(read.status, 403, `${method} ${route}`);
      assert.deepEqual(errorOf(read), { error: "write-forbidden" });
      const none = await rawRequest(chat.port, route, { method, ...(method === "POST" ? { headers: JSON_TYPE, body: "{}" } : {}) });
      assert.equal(none.status, 401, `${method} ${route} sem token`);
      assert.equal(none.headers["www-authenticate"], 'Bearer realm="agentes-runtime"');
      const wrong = await rawRequest(chat.port, route, { method, headers: auth("y".repeat(40)) });
      assert.equal(wrong.status, 401, `${method} ${route} token inválido`);
    }
    const status = parseRuntimeStatusV2(JSON.parse((await get(chat.port, "/api/status", TEST_TOKEN)).body));
    assert.equal(status.rejected.writeForbidden, 10);
    assert.equal(status.rejected.unauthorized, 20);
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// Fluxo completo, contrato e ausência de texto fora do ConversationStore
// ---------------------------------------------------------------------------

test("fluxo: conversa → mensagem com plano → leituras validadas pelo contrato; texto nunca no Event Store", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    const agents = chat.runtime.catalog.ids;
    const conversation = await createConversation(port, "Cadastro");
    assert.equal(conversation.title, "Cadastro");
    const result = await sendMessage(port, conversation.id, E7);
    assert.equal(result.outcome, "plan");
    assert.equal(result.reason, null);
    assert.ok(result.taskId);
    assert.equal(result.userMessage.text, E7);
    assert.equal(result.reply.author, "orchestrator");
    const tid = result.taskId!;

    const plan = parsePlanDto(JSON.parse((await get(port, `/api/conversations/${conversation.id}/tasks/${tid}/plan`)).body), agents);
    assert.ok(plan.steps.length >= 1);
    assert.ok(plan.steps.every((step) => step.permissionPreview.executable === false && step.permissionPreview.previewOnly === true));
    const task = parseTaskDto(JSON.parse((await get(port, `/api/conversations/${conversation.id}/tasks/${tid}`)).body), agents);
    assert.deepEqual([task.state, task.version, task.stepCount], ["planned", 1, plan.steps.length]);
    const tasks = parseTaskPage(JSON.parse((await get(port, `/api/conversations/${conversation.id}/tasks`)).body), agents);
    assert.deepEqual(tasks.items.map((item) => item.id), [tid]);
    const global = parseTaskPage(JSON.parse((await get(port, "/api/tasks")).body), agents);
    assert.deepEqual(global.items.map((item) => [item.id, item.conversationId]), [[tid, conversation.id]]);
    const messages = parseMessagePage(JSON.parse((await get(port, `/api/conversations/${conversation.id}/messages`)).body));
    assert.deepEqual(messages.items.map((message) => [message.seq, message.author]), [[1, "user"], [2, "orchestrator"]]);
    const fetched = parseConversationDto(JSON.parse((await get(port, `/api/conversations/${conversation.id}`)).body));
    assert.deepEqual([fetched.messageCount, fetched.lastTaskId], [2, tid]);
    assert.deepEqual(parseConversationPage(JSON.parse((await get(port, "/api/conversations")).body)).items.map((item) => item.id), [conversation.id]);

    // Eventos de planejamento: 1 + 2 × passos, origem própria, sem texto nem título.
    const events = JSON.parse((await get(port, "/api/events", TEST_TOKEN)).body) as { total: number; events: { event: { source: string } }[] };
    assert.equal(events.total, 1 + 2 * plan.steps.length);
    assert.ok(events.events.every((stored) => stored.event.source === PLANNING_SOURCE));
    const serialized = JSON.stringify(events);
    for (const secret of ["validação", "cadastro", "Cadastro", result.reply.text]) assert.equal(serialized.includes(secret), false, secret);
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// V10 / V17: ordem de processamento e validação das escritas
// ---------------------------------------------------------------------------

test("V10: método errado → 405 com Allow, antes da autenticação", async () => {
  const chat = await startChat();
  try {
    const cases: [string, string, string][] = [
      ["PUT", "/api/conversations", "GET, POST"],
      ["DELETE", `/api/conversations/${CID}`, "GET"],
      ["POST", `/api/conversations/${CID}`, "GET"],
      ["POST", "/api/tasks", "GET"],
      ["GET", `/api/conversations/${CID}/tasks/${TID}/cancel`, "POST"],
      ["POST", `/api/conversations/${CID}/tasks/${TID}/plan`, "GET"],
    ];
    for (const [method, route, allow] of cases) {
      const response = await rawRequest(chat.port, route, { method });
      assert.equal(response.status, 405, `${method} ${route}`);
      assert.equal(response.headers.allow, allow);
    }
  } finally {
    await chat.close();
  }
});

test("V10/V17: cabeçalhos das escritas na ordem da seção 4.3 (etapa 5)", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    const route = "/api/conversations";
    const expect = async (response: RawResponse | { status: number; body: string }, status: number, error: string, label: string): Promise<void> => {
      assert.equal(response.status, status, label);
      assert.deepEqual(JSON.parse(response.body), { error }, label);
    };
    // Conversas: balde de 20/h; cada caso abaixo consome um.
    await expect(await post(port, route, {}, { headers: { "Content-Type": "text/plain" } }), 415, "unsupported-media-type", "text/plain");
    await expect(await post(port, route, {}, { headers: { "Content-Type": "application/jsonx" } }), 415, "unsupported-media-type", "jsonx");
    await expect(await post(port, route, {}, { key: null }), 400, "idempotency-key-required", "sem chave");
    await expect(await post(port, route, {}, { key: "nao-e-uuid" }), 400, "invalid-header", "chave inválida");
    await expect(await post(port, route, {}, { key: "ABCDEF00-0000-4000-9000-00000000000A" }), 400, "invalid-header", "chave maiúscula");
    await expect(await post(port, `${route}?x=1`, {}), 400, "invalid-query", "consulta em escrita");
    await expect(await post(port, route, "x".repeat(32 * 1024 + 1)), 413, "payload-too-large", "corpo acima de 32 KiB");
    // 415 antes de 413: o tipo é verificado primeiro.
    await expect(await post(port, route, "x".repeat(32 * 1024 + 1), { headers: { "Content-Type": "text/plain" } }), 415, "unsupported-media-type", "415 antes de 413");
    // Repetidos (K8) e Transfer-Encoding, por socket cru.
    const base = [`POST ${route} HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Authorization: Bearer ${WRITE_TOKEN}`];
    for (const repeated of [
      ["Content-Type: application/json", "Content-Type: application/json"],
      [`Idempotency-Key: ${newKey()}`, `Idempotency-Key: ${newKey()}`],
    ]) {
      const extra = repeated[0]!.startsWith("Content-Type") ? [`Idempotency-Key: ${newKey()}`] : ["Content-Type: application/json"];
      await expect(await rawHttp(port, [...base, ...repeated, ...extra, "Content-Length: 2"], "{}"), 400, "duplicate-header", repeated[0]!);
    }
    await expect(
      await rawHttp(port, [...base, "Content-Type: application/json", `Idempotency-Key: ${newKey()}`, "Transfer-Encoding: chunked"], "2\r\n{}\r\n0\r\n\r\n"),
      400,
      "invalid-header",
      "Transfer-Encoding",
    );
    await expect(await rawHttp(port, [...base, "Content-Type: application/json", `Idempotency-Key: ${newKey()}`]), 400, "invalid-header", "sem Content-Length");
    // Corpo: JSON, UTF-8 e schema (etapas 7 e 8).
    await expect(await post(port, route, "{"), 400, "invalid-json", "JSON inválido");
    await expect(await post(port, route, ""), 400, "invalid-json", "corpo vazio");
    // Bytes 22 FF 22: aspas em volta de um byte que não é UTF-8 válido.
    const invalidUtf8 = await rawHttp(port, [...base, "Content-Type: application/json", `Idempotency-Key: ${newKey()}`, "Content-Length: 3"], Buffer.from([0x22, 0xff, 0x22]));
    await expect(invalidUtf8, 400, "invalid-json", "UTF-8 inválido");
    await expect(await post(port, route, { title: "x", extra: 1 }), 400, "invalid-body", "chave extra");
    await expect(await post(port, route, '{"__proto__":{"x":1}}'), 400, "invalid-body", "__proto__");
    await expect(await post(port, route, []), 400, "invalid-body", "array");
  } finally {
    await chat.close();
  }
});

test("V17: limites do título (120/121) e do texto (4 000/4 001 pontos de código; 200/201 linhas)", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    assert.equal((await post(port, "/api/conversations", { title: "é".repeat(120) })).status, 201);
    const tooLong = await post(port, "/api/conversations", { title: "é".repeat(121) });
    assert.deepEqual([tooLong.status, errorOf(tooLong)], [400, { error: "invalid-body" }]);
    const conversation = await createConversation(port);
    const route = `/api/conversations/${conversation.id}/messages`;
    assert.equal((await post(port, route, { text: "😀".repeat(4000) })).status, 201);
    assert.equal((await post(port, route, { text: "😀".repeat(4001) })).status, 400);
    assert.equal((await post(port, route, { text: Array.from({ length: 200 }, () => "a").join("\n") })).status, 201);
    assert.equal((await post(port, route, { text: Array.from({ length: 201 }, () => "a").join("\n") })).status, 400);
  } finally {
    await chat.close();
  }
});

test("V10: 428 antes de 404; 404 antes de 422; ID fora do formato → 404 sem eco", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    // Cancelamento sem If-Match em conversa e tarefa inexistentes → 428 (etapa 5 antes da 9).
    const missing = await post(port, `/api/conversations/${CID}/tasks/${TID}/cancel`, {});
    assert.deepEqual([missing.status, errorOf(missing)], [428, { error: "version-required" }]);
    const conversation = await createConversation(port);
    const key = newKey();
    await sendMessage(port, conversation.id, "Primeira mensagem sem pedido.", key);
    // Mesma chave e outro corpo: em conversa inexistente → 404 (etapa 9 antes da 10).
    const other = await post(port, `/api/conversations/${CID}/messages`, { text: "outro" }, { key });
    assert.deepEqual([other.status, errorOf(other)], [404, { error: "conversation-not-found" }]);
    // Na conversa certa → 422.
    const reused = await post(port, `/api/conversations/${conversation.id}/messages`, { text: "outro" }, { key });
    assert.deepEqual([reused.status, errorOf(reused)], [422, { error: "idempotency-key-reused" }]);
    // IDs fora do formato: 404 do tipo, corpo fixo.
    for (const bad of ["conv_x", "conv_00000000-0000-4000-8000-00000000000Z", "conv_%41", "<script>"]) {
      const response = await get(port, `/api/conversations/${encodeURI(bad).replace(/%25/g, "%")}`);
      assert.equal(response.status, 404, bad);
      assert.equal(response.body, '{"error":"conversation-not-found"}');
    }
    const badTask = await get(port, `/api/conversations/${conversation.id}/tasks/task_x/plan`);
    assert.equal(badTask.body, '{"error":"task-not-found"}');
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// V12: isolamento entre conversas
// ---------------------------------------------------------------------------

test("V12: tarefa, plano e mensagens de outra conversa respondem como inexistentes", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    const a = await createConversation(port, "A");
    const b = await createConversation(port, "B");
    const result = await sendMessage(port, a.id, E7);
    const tid = result.taskId!;
    const inexistent = await get(port, `/api/conversations/${a.id}/tasks/${TID}`);
    for (const suffix of ["", "/plan"]) {
      const cross = await get(port, `/api/conversations/${b.id}/tasks/${tid}${suffix}`);
      assert.equal(cross.status, 404);
      assert.equal(cross.body, inexistent.body);
    }
    const cancel = await post(port, `/api/conversations/${b.id}/tasks/${tid}/cancel`, {}, { ifMatch: '"1"' });
    assert.deepEqual([cancel.status, errorOf(cancel)], [404, { error: "task-not-found" }]);
    assert.deepEqual(JSON.parse((await get(port, `/api/conversations/${b.id}/messages`)).body).items, []);
    assert.deepEqual(JSON.parse((await get(port, `/api/conversations/${b.id}/tasks`)).body).items, []);
    // A tarefa continua planejada (o cancelamento cruzado não teve efeito).
    assert.equal(JSON.parse((await get(port, `/api/conversations/${a.id}/tasks/${tid}`)).body).state, "planned");
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// V13: cancelamento pela rota
// ---------------------------------------------------------------------------

test("V13: cancelamento com If-Match, idempotência e ordem da seção 9.2", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    const agents = chat.runtime.catalog.ids;
    const conversation = await createConversation(port);
    const result = await sendMessage(port, conversation.id, E7);
    const route = `/api/conversations/${conversation.id}/tasks/${result.taskId}/cancel`;
    const eventCount = (): number => chat.runtime.events.size();
    const planned = eventCount();

    for (const [ifMatch, error, status] of [
      ['W/"1"', "invalid-header", 400],
      ["1", "invalid-header", 400],
      ['"01"', "invalid-header", 400],
      ['"0"', "invalid-header", 400],
      ['"1", "2"', "invalid-header", 400],
      ['"2"', "version-mismatch", 412],
    ] as const) {
      const response = await post(port, route, {}, { ifMatch });
      assert.deepEqual([response.status, errorOf(response)], [status, { error }], ifMatch);
    }
    const dupIfMatch = await rawHttp(
      port,
      [`POST ${route} HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Authorization: Bearer ${WRITE_TOKEN}`, "Content-Type: application/json", `Idempotency-Key: ${newKey()}`, 'If-Match: "1"', 'If-Match: "1"', "Content-Length: 2"],
      "{}",
    );
    assert.deepEqual([dupIfMatch.status, JSON.parse(dupIfMatch.body)], [400, { error: "duplicate-header" }]);
    const bodyNotEmpty = await post(port, route, { reason: "x" }, { ifMatch: '"1"' });
    assert.deepEqual([bodyNotEmpty.status, errorOf(bodyNotEmpty)], [400, { error: "invalid-body" }]);
    assert.equal(eventCount(), planned);

    const key = newKey();
    const cancelled = await post(port, route, {}, { key, ifMatch: '"1"' });
    assert.equal(cancelled.status, 200);
    const task: TaskDto = parseTaskDto(JSON.parse(cancelled.body), agents);
    assert.deepEqual([task.state, task.version], ["cancelled", 2]);
    assert.ok(task.endedAt);
    const afterCancel = eventCount();
    assert.equal(afterCancel - planned, planned);

    // Mesma chave e mesmo If-Match → mesma resposta, sem eventos; If-Match diferente → 422.
    const replay = await post(port, route, {}, { key, ifMatch: '"1"' });
    assert.deepEqual([replay.status, replay.body], [200, cancelled.body]);
    const reused = await post(port, route, {}, { key, ifMatch: '"2"' });
    assert.deepEqual([reused.status, errorOf(reused)], [422, { error: "idempotency-key-reused" }]);
    // Nova chave sobre tarefa cancelada → 200 sem eventos (o valor de If-Match não é comparado).
    const again = await post(port, route, {}, { ifMatch: '"7"' });
    assert.equal(again.status, 200);
    assert.equal(parseTaskDto(JSON.parse(again.body), agents).state, "cancelled");
    // If-Match continua obrigatório.
    assert.equal((await post(port, route, {})).status, 428);
    assert.equal(eventCount(), afterCancel);
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// V16: rate limiting pela rota
// ---------------------------------------------------------------------------

test("V16: rajada de mensagens → 429 com Retry-After; sem token não consome; repetição idempotente consome", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    const conversation = await createConversation(port);
    const route = `/api/conversations/${conversation.id}/messages`;
    // Etapa 3 antes da 4: recusas por token não consomem balde.
    for (let i = 0; i < 10; i += 1) assert.equal((await post(port, route, { text: "oi" }, { headers: auth() })).status, 403);
    for (let i = 0; i < 10; i += 1) assert.equal((await post(port, route, { text: "oi" }, { headers: { Authorization: "Bearer inválido" } })).status, 401);
    const key = newKey();
    assert.equal((await post(port, route, { text: "um" }, { key })).status, 201);
    for (let i = 0; i < 4; i += 1) assert.equal((await post(port, route, { text: "um" }, { key })).status, 201, `repetição ${i}`);
    const limited = await post(port, route, { text: "um" }, { key });
    assert.equal(limited.status, 429);
    assert.deepEqual(errorOf(limited), { error: "rate-limited" });
    assert.match(String(limited.headers["retry-after"]), /^[1-9][0-9]*$/);
    // Etapa 4 antes da 5: 429 mesmo com cabeçalhos inválidos.
    assert.equal((await post(port, route, { text: "um" }, { headers: { "Content-Type": "text/plain" } })).status, 429);
    const status = parseRuntimeStatusV2(JSON.parse((await get(port, "/api/status", TEST_TOKEN)).body));
    assert.equal(status.rejected.rateLimited, 2);
    // 10/min: um novo envio a cada 6 s.
    chat.advance(6_000);
    assert.equal((await post(port, route, { text: "dois" })).status, 201);
    assert.equal((await post(port, route, { text: "três" })).status, 429);
    // As leituras não consomem baldes.
    assert.equal((await get(port, route)).status, 200);
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// V18: paginação
// ---------------------------------------------------------------------------

test("V18: limit, cursor autenticado e vinculado à rota, à conversa e ao filtro state", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    const conversations: ConversationDto[] = [];
    for (let i = 0; i < 3; i += 1) {
      conversations.push(await createConversation(port, `c${i}`));
      if (i === 0) chat.advance(1_000);
    }
    // c1 e c2 têm o mesmo createdAt: desempate por id decrescente.
    const expected = [...conversations].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1)).map((c) => c.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await get(port, `/api/conversations?limit=1${cursor ? `&cursor=${cursor}` : ""}`);
      assert.equal(response.status, 200, response.body);
      const page = parseConversationPage(JSON.parse(response.body));
      assert.equal(page.items.length, 1);
      seen.push(page.items[0]!.id);
      cursor = page.nextCursor;
      if (cursor) assert.ok(cursor.length <= 256 && /^[A-Za-z0-9_-]+$/.test(cursor));
    } while (cursor);
    assert.deepEqual(seen, expected);

    const first = JSON.parse((await get(port, "/api/conversations?limit=1")).body).nextCursor as string;
    for (const query of ["limit=0", "limit=51", "limit=-1", "limit=1.5", "limit=abc", "limit=", "limit=01", "limit=1&limit=2", "x=1", "state=planned", `cursor=${first}x`, `cursor=${first.slice(0, -1)}${first.endsWith("A") ? "B" : "A"}`, "cursor=" + "A".repeat(257), "cursor=@@"]) {
      const response = await get(port, `/api/conversations?${query}`);
      assert.deepEqual([response.status, errorOf(response)], [400, { error: "invalid-query" }], query);
    }
    assert.equal((await get(port, "/api/conversations?limit=50")).status, 200);
    assert.equal((await get(port, `/api/conversations/${conversations[0]!.id}?limit=1`)).status, 400);

    // Mensagens: crescente por seq; cursor de outra conversa ou rota → 400.
    const [a, b] = [conversations[0]!, conversations[1]!];
    for (const text of ["m1", "m2", "m3"]) await sendMessage(port, a.id, text);
    await sendMessage(port, b.id, "outra");
    const page1 = parseMessagePage(JSON.parse((await get(port, `/api/conversations/${a.id}/messages?limit=4`)).body));
    assert.deepEqual(page1.items.map((m) => m.seq), [1, 2, 3, 4]);
    const page2 = parseMessagePage(JSON.parse((await get(port, `/api/conversations/${a.id}/messages?limit=4&cursor=${page1.nextCursor}`)).body));
    assert.deepEqual([page2.items.map((m) => m.seq), page2.nextCursor], [[5, 6], null]);
    assert.equal((await get(port, `/api/conversations/${b.id}/messages?cursor=${page1.nextCursor}`)).status, 400);
    assert.equal((await get(port, `/api/conversations?cursor=${page1.nextCursor}`)).status, 400);
    assert.equal((await get(port, `/api/conversations/${a.id}/messages?limit=101`)).status, 400);
    assert.equal((await get(port, `/api/conversations/${a.id}/messages?limit=100`)).status, 200);

    // Tarefas: filtro state e vínculo do cursor ao filtro (o relógio avança para recarregar o balde de mensagens).
    chat.advance(60_000);
    for (let i = 0; i < 3; i += 1) await sendMessage(port, b.id, E7);
    const tasks = parseTaskPage(JSON.parse((await get(port, `/api/conversations/${b.id}/tasks?state=planned&limit=2`)).body), chat.runtime.catalog.ids);
    assert.equal(tasks.items.length, 2);
    assert.ok(tasks.nextCursor);
    assert.equal((await get(port, `/api/conversations/${b.id}/tasks?state=planned&cursor=${tasks.nextCursor}`)).status, 200);
    for (const query of [`state=cancelled&cursor=${tasks.nextCursor}`, `cursor=${tasks.nextCursor}`, "state=bogus", "state=planned&state=planned", "limit=51"]) {
      assert.equal((await get(port, `/api/conversations/${b.id}/tasks?${query}`)).status, 400, query);
    }
    assert.equal((await get(port, `/api/tasks?state=planned&cursor=${tasks.nextCursor}`)).status, 400);
    assert.equal(JSON.parse((await get(port, `/api/conversations/${b.id}/tasks?state=cancelled`)).body).items.length, 0);
    const global = parseTaskPage(JSON.parse((await get(port, "/api/tasks?limit=50")).body), chat.runtime.catalog.ids);
    assert.equal(global.items.length, 3);
  } finally {
    await chat.close();
  }
});

/** Percorre todas as páginas com limit=1 e valida cada uma pelo parser do contrato. */
async function walk<T extends { id: string }>(port: number, route: string, parse: (value: unknown) => { items: T[]; nextCursor: string | null }): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const separator = route.includes("?") ? "&" : "?";
    const response = await get(port, `${route}${separator}limit=1${cursor ? `&cursor=${cursor}` : ""}`);
    assert.equal(response.status, 200, response.body);
    const page = parse(JSON.parse(response.body));
    assert.equal(page.items.length, 1, route);
    ids.push(page.items[0]!.id);
    cursor = page.nextCursor;
    if (cursor === null) return ids;
  }
}

const newestFirst = (items: { createdAt: string; id: string }[]): string[] =>
  [...items].sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1)).map((item) => item.id);

test("V18: as quatro listagens — padrões, percurso completo sem repetição nem perda, empates e tarefas de várias conversas", async () => {
  const chat = await startChat();
  try {
    const { port } = chat;
    const agents = chat.runtime.catalog.ids;
    // 21 conversas (balde de 20/h: o relógio avança 3 min a cada criação); pares com o mesmo createdAt.
    const conversations: ConversationDto[] = [];
    for (let i = 0; i < 21; i += 1) {
      conversations.push(await createConversation(port));
      if (i % 2 === 1) chat.advance(180_000);
      else chat.advance(0);
    }
    const defaultPage = parseConversationPage(JSON.parse((await get(port, "/api/conversations")).body));
    assert.equal(defaultPage.items.length, 20);
    assert.ok(defaultPage.nextCursor);
    const allConversations = await walk(port, "/api/conversations", parseConversationPage);
    assert.deepEqual(allConversations, newestFirst(conversations));

    // Mensagens: 26 envios (52 mensagens), um a cada 6 s; padrão 50.
    const [a, b] = [conversations[0]!, conversations[1]!];
    for (let i = 0; i < 26; i += 1) {
      await sendMessage(port, a.id, `mensagem ${i}`);
      chat.advance(6_000);
    }
    const messages = parseMessagePage(JSON.parse((await get(port, `/api/conversations/${a.id}/messages`)).body));
    assert.deepEqual(messages.items.map((m) => m.seq), Array.from({ length: 50 }, (_, i) => i + 1));
    const rest = parseMessagePage(JSON.parse((await get(port, `/api/conversations/${a.id}/messages?cursor=${messages.nextCursor}`)).body));
    assert.deepEqual([rest.items.map((m) => m.seq), rest.nextCursor], [[51, 52], null]);
    const walkedMessages = await walk(port, `/api/conversations/${a.id}/messages`, parseMessagePage);
    assert.equal(walkedMessages.length, 52);
    assert.equal(new Set(walkedMessages).size, 52);

    // Tarefas em duas conversas, com empates de createdAt (dois envios por instante).
    const tasks: TaskDto[] = [];
    for (let i = 0; i < 22; i += 1) {
      const conversation = i % 2 === 0 ? a : b;
      const result = await sendMessage(port, conversation.id, E7);
      tasks.push(parseTaskDto(JSON.parse((await get(port, `/api/conversations/${conversation.id}/tasks/${result.taskId}`)).body), agents));
      chat.advance(i % 2 === 1 ? 6_000 : 0);
      if (i % 4 === 3) chat.advance(30_000);
    }
    const global = parseTaskPage(JSON.parse((await get(port, "/api/tasks")).body), agents);
    assert.equal(global.items.length, 20);
    assert.ok(global.nextCursor);
    assert.deepEqual(await walk(port, "/api/tasks", (value) => parseTaskPage(value, agents)), newestFirst(tasks));
    for (const conversation of [a, b]) {
      const own = tasks.filter((task) => task.conversationId === conversation.id);
      assert.deepEqual(await walk(port, `/api/conversations/${conversation.id}/tasks`, (value) => parseTaskPage(value, agents)), newestFirst(own));
      assert.deepEqual(await walk(port, `/api/conversations/${conversation.id}/tasks?state=planned`, (value) => parseTaskPage(value, agents)), newestFirst(own));
    }
    // limit inválido nas quatro listagens.
    for (const route of ["/api/conversations", `/api/conversations/${a.id}/messages`, `/api/conversations/${a.id}/tasks`, "/api/tasks"]) {
      for (const limit of ["0", "-1", "1.5", "01", "", "abc", route.endsWith("messages") ? "101" : "51"]) {
        assert.equal((await get(port, `${route}?limit=${limit}`)).status, 400, `${route} limit=${limit}`);
      }
    }
  } finally {
    await chat.close();
  }
});

test("V18: cursor anterior à reinicialização → 400", async () => {
  const before = await startChat();
  let cursor: string;
  try {
    await createConversation(before.port);
    await createConversation(before.port);
    cursor = JSON.parse((await get(before.port, "/api/conversations?limit=1")).body).nextCursor;
    assert.ok(cursor);
  } finally {
    await before.close();
  }
  const after = await startChat();
  try {
    await createConversation(after.port);
    await createConversation(after.port);
    assert.equal((await get(after.port, `/api/conversations?cursor=${cursor}`)).status, 400);
  } finally {
    await after.close();
  }
});

// ---------------------------------------------------------------------------
// V20: SSE
// ---------------------------------------------------------------------------

interface SseClient {
  events: { event: string; data: unknown }[];
  opened: Promise<void>;
  close(): void;
}

function openSse(port: number, token: string): SseClient {
  const events: { event: string; data: unknown }[] = [];
  let resolveOpen!: () => void;
  const opened = new Promise<void>((resolve) => (resolveOpen = resolve));
  const req = request({ host: "127.0.0.1", port, path: "/api/events/stream", headers: { Host: `127.0.0.1:${port}`, ...auth(token) } }, (res) => {
    assert.equal(res.statusCode, 200);
    resolveOpen();
    let buffer = "";
    res.setEncoding("utf8");
    res.on("data", (chunk: string) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const event = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (event && data) events.push({ event, data: JSON.parse(data) });
      }
    });
  });
  req.on("error", () => {});
  req.end();
  return { events, opened, close: () => req.destroy() };
}

const waitFor = async (predicate: () => boolean, timeoutMs = 2_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("tempo esgotado");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("V20: eventos de chat só para o stream com token de escrita, iguais aos DTOs REST", async () => {
  const chat = await startChat();
  const writer = openSse(chat.port, WRITE_TOKEN);
  const reader = openSse(chat.port, TEST_TOKEN);
  try {
    await Promise.all([writer.opened, reader.opened]);
    const agents = chat.runtime.catalog.ids;
    const conversation = await createConversation(chat.port);
    const result = await sendMessage(chat.port, conversation.id, E7);
    const chatEvents = (): { event: string; data: unknown }[] => writer.events.filter((e) => e.event === "chat.message" || e.event === "task.updated");
    await waitFor(() => chatEvents().length >= 3);
    const [m1, m2, created] = chatEvents();
    assert.deepEqual(parseChatMessageEvent(m1!.data).message, result.userMessage);
    assert.deepEqual(parseChatMessageEvent(m2!.data).message, result.reply);
    const update = parseTaskUpdatedEvent(created!.data, agents);
    assert.equal(update.change, "created");
    assert.deepEqual(update.task, JSON.parse((await get(chat.port, `/api/conversations/${conversation.id}/tasks/${result.taskId}`)).body));

    const cancelled = await post(chat.port, `/api/conversations/${conversation.id}/tasks/${result.taskId}/cancel`, {}, { ifMatch: '"1"' });
    await waitFor(() => chatEvents().length >= 4);
    const last = parseTaskUpdatedEvent(chatEvents()[3]!.data, agents);
    assert.deepEqual([last.change, last.task], ["cancelled", JSON.parse(cancelled.body)]);

    // Falha antes da publicação não emite nada.
    const failed = await post(chat.port, `/api/conversations/${conversation.id}/messages`, { text: "" });
    assert.equal(failed.status, 400);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(chatEvents().length, 4);
    // Token de leitura: nenhum evento de chat, nenhum texto.
    assert.ok(reader.events.length > 0);
    assert.ok(reader.events.every((e) => e.event === "agents.snapshot" || e.event === "heartbeat"));
    assert.equal(JSON.stringify(reader.events).includes("validação"), false);
  } finally {
    writer.close();
    reader.close();
    await chat.close();
  }
});

test("SSE: stream fechado pelo cliente remove o assinante do chat e libera a vaga; leitura nunca assina", async () => {
  const chat = await startChat();
  try {
    const service = chat.runtime.chat!.service;
    assert.equal(service.subscriberCount(), 0);
    const reader = openSse(chat.port, TEST_TOKEN);
    await reader.opened;
    assert.equal(service.subscriberCount(), 0, "token de leitura não assina eventos de chat");
    const writers = [openSse(chat.port, WRITE_TOKEN), openSse(chat.port, WRITE_TOKEN)];
    await Promise.all(writers.map((writer) => writer.opened));
    assert.equal(service.subscriberCount(), 2);
    assert.equal(chat.runtime.activeStreams(), 3);
    for (const writer of writers) writer.close();
    reader.close();
    await waitFor(() => service.subscriberCount() === 0 && chat.runtime.activeStreams() === 0);
    // Depois de fechados, um envio não tenta escrever em stream encerrado.
    const conversation = await createConversation(chat.port);
    assert.equal((await sendMessage(chat.port, conversation.id, E7)).outcome, "plan");
    assert.equal(service.subscriberCount(), 0);
  } finally {
    await chat.close();
  }
});

/** R-05: envia só os cabeçalhos de um POST com corpo anunciado e mede quando o servidor fecha. */
function earlyRejection(port: number, headers: string[]): Promise<{ status: number; head: string; closedAfterMs: number }> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const socket = connect(port, "127.0.0.1");
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (data += chunk));
    socket.on("error", reject);
    socket.on("close", () => resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0), head: data.slice(0, data.indexOf("\r\n\r\n")), closedAfterMs: Date.now() - started }));
    // Sem `Connection: close` do cliente e sem corpo: antes, a conexão ficava aberta até o requestTimeout.
    socket.write(`${[`POST /api/conversations HTTP/1.1`, `Host: 127.0.0.1:${port}`, "Content-Length: 1000", ...headers].join("\r\n")}\r\n\r\n`);
  });
}

test("R-05: recusa antes de ler o corpo responde com Connection: close e fecha a conexão sem esperar o corpo", async () => {
  const chat = await startChat();
  try {
    const cases: [string[], number][] = [
      [[], 401],
      [[`Authorization: Bearer ${TEST_TOKEN}`], 403],
      [[`Authorization: Bearer ${WRITE_TOKEN}`, "Content-Type: text/plain", `Idempotency-Key: ${newKey()}`], 415],
    ];
    for (const [headers, status] of cases) {
      const result = await earlyRejection(chat.port, headers);
      assert.equal(result.status, status);
      assert.match(result.head, /\r\nconnection: close/i);
      assert.ok(result.closedAfterMs < 2_000, `fechou em ${result.closedAfterMs} ms`);
    }
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// V09: concorrência HTTP
// ---------------------------------------------------------------------------

/** Duas escritas com a mesma chave: envia os cabeçalhos das duas, espera, e só então os corpos. */
async function overlappingPosts(port: number, route: string, body: string, key: string): Promise<[RawResponse, RawResponse]> {
  const sockets = [0, 1].map(() => {
    const socket = connect(port, "127.0.0.1");
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (data += chunk));
    const done = new Promise<RawResponse>((resolve, reject) => {
      socket.on("error", reject);
      socket.on("close", () => resolve({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0), headers: {}, body: data.slice(data.indexOf("\r\n\r\n") + 4) }));
    });
    const head = [`POST ${route} HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Authorization: Bearer ${WRITE_TOKEN}`, "Content-Type: application/json", `Idempotency-Key: ${key}`, `Content-Length: ${Buffer.byteLength(body)}`, "Connection: close"];
    socket.write(`${head.join("\r\n")}\r\n\r\n`);
    return { socket, done };
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const { socket } of sockets) socket.write(body);
  return Promise.all([sockets[0]!.done, sockets[1]!.done]);
}

test("A3: com o chat ligado, o pipeline esgota só a sua metade e o chat continua planejando (o inverso: eventStore.test.ts)", async () => {
  const chat = await startChat();
  try {
    const { port, runtime } = chat;
    let accepted = 0;
    for (let i = 0; i < 6_000; i += 1) {
      const id = `a3-${i}`;
      if (runtime.events.append(validEvent({ event_id: id, task_id: id, root_task_id: id, aggregate: { type: "task", id, version: 1 } })).ok) accepted += 1;
    }
    assert.equal(accepted, 5_000, "metade da capacidade (10 000) para o pipeline");
    const conversation = await createConversation(port);
    const result = await sendMessage(port, conversation.id, E7);
    assert.equal(result.outcome, "plan");
    assert.ok(runtime.events.size() > 5_000);
  } finally {
    await chat.close();
  }
});

test("A3: com o chat ligado, maxEvents abaixo do mínimo da reserva falha na inicialização", async () => {
  const config = loadConfig(
    { AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_PORT: "0", AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN },
    { allowEphemeralPort: true, maxEvents: 2 * MIN_PLANNING_RESERVE - 1 },
  );
  let started: RunningRuntime | null = null;
  await assert.rejects(async () => {
    started = await startRuntime(config);
  }, RangeError);
  // Se a guarda faltar, o runtime não pode ficar aberto e travar a suíte.
  await (started as RunningRuntime | null)?.close();
  const ok = await startRuntime({ ...config, maxEvents: 2 * MIN_PLANNING_RESERVE });
  await ok.close();
});

test("V09: duas requisições simultâneas com a mesma chave → uma executa, a outra recebe a resposta gravada", async () => {
  const chat = await startChat();
  try {
    const conversation = await createConversation(chat.port);
    const route = `/api/conversations/${conversation.id}/messages`;
    const key = newKey();
    const before = chat.runtime.events.size();
    // Sobreposição garantida: os cabeçalhos das duas chegam antes de qualquer corpo,
    // então as duas requisições estão ao mesmo tempo na leitura do corpo (etapa 7).
    const [first, second] = await overlappingPosts(chat.port, route, JSON.stringify({ text: E7 }), key);
    assert.deepEqual([first.status, second.status], [201, 201]);
    assert.equal(first.body, second.body);
    const result = parseSendMessageResult(JSON.parse(first.body));
    const plan = parsePlanDto(JSON.parse((await get(chat.port, `${route.replace("/messages", "")}/tasks/${result.taskId}/plan`)).body), chat.runtime.catalog.ids);
    assert.equal(chat.runtime.events.size() - before, 1 + 2 * plan.steps.length);
    assert.equal(parseConversationDto(JSON.parse((await get(chat.port, `/api/conversations/${conversation.id}`)).body)).messageCount, 2);

    // Chaves diferentes em paralelo: as duas executam, com seq consecutivas e sem mistura.
    const [a, b] = await Promise.all([post(chat.port, route, { text: "a" }), post(chat.port, route, { text: "b" })]);
    assert.deepEqual([a.status, b.status], [201, 201]);
    const seqs = [a, b].flatMap((response) => {
      const parsed = parseSendMessageResult(JSON.parse(response.body));
      return [parsed.userMessage.seq, parsed.reply.seq];
    });
    assert.deepEqual(seqs.sort((x, y) => x - y), [3, 4, 5, 6]);
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// Falha fechada do chat (seção 4.2)
// ---------------------------------------------------------------------------

test("falha fechada: todas as rotas de chat → 503 storage-inconsistent; rotas preexistentes normais; status fail-closed", async () => {
  const chat = await startChat();
  try {
    const conversation = await createConversation(chat.port);
    const diagnostics: string[] = [];
    const originalWrite = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => (diagnostics.push(String(chunk)), true)) as typeof process.stderr.write;
    try {
      chat.runtime.chat!.unitOfWork.failClosed("restore-failed");
    } finally {
      process.stderr.write = originalWrite;
    }
    assert.deepEqual(diagnostics, ["agentes-runtime chat fail-closed: restore-failed\n"]);
    for (const { method, path: route } of routesFor(conversation.id, TID)) {
      const response = method === "GET" ? await get(chat.port, route) : await post(chat.port, route, route.endsWith("/messages") ? { text: "oi" } : {}, { ifMatch: '"1"' });
      assert.deepEqual([response.status, errorOf(response)], [503, { error: "storage-inconsistent" }], `${method} ${route}`);
    }
    // Antes de qualquer outra validação depois da autenticação: consulta inválida, cabeçalhos ou corpo malformados → 503.
    for (const response of [
      await get(chat.port, "/api/conversations?limit=999"),
      await post(chat.port, "/api/conversations", "{", { key: null, headers: { "Content-Type": "text/plain" } }),
    ]) {
      assert.deepEqual([response.status, errorOf(response)], [503, { error: "storage-inconsistent" }]);
    }
    // A autenticação continua valendo.
    assert.equal((await get(chat.port, "/api/conversations", TEST_TOKEN)).status, 403);
    assert.equal((await get(chat.port, "/api/agents", TEST_TOKEN)).status, 200);
    const status = parseRuntimeStatusV2(JSON.parse((await get(chat.port, "/api/status", TEST_TOKEN)).body));
    assert.equal(status.chat.mode, "fail-closed");
  } finally {
    await chat.close();
  }
});

// ---------------------------------------------------------------------------
// Seção 4.2, condição 1: nada assíncrono da etapa 9 até a notificação
// ---------------------------------------------------------------------------

const ASYNC_CONSTRUCTS = /\bawait\b|\basync\b|\bPromise\b|\.then\s*\(|setTimeout|setInterval|setImmediate|nextTick|queueMicrotask/;
const stripComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

test("seção 4.2: o caminho síncrono do chat não contém await, promessas nem temporizadores", () => {
  const root = DEFAULT_REPO_ROOT;
  const files = [
    "apps/runtime/src/chat/chatRoutes.ts",
    "apps/runtime/src/chat/chatService.ts",
    "apps/runtime/src/chat/conversationStore.ts",
    "apps/runtime/src/chat/cursor.ts",
    "apps/runtime/src/chat/idempotency.ts",
    "apps/runtime/src/chat/rateLimit.ts",
    "apps/runtime/src/storage/unitOfWork.ts",
    "apps/runtime/src/tasks/planRepository.ts",
    "apps/runtime/src/tasks/taskManager.ts",
    "apps/runtime/src/events/eventStore.ts",
    "apps/runtime/src/permissions/engine.ts",
    "packages/contracts/src/chat.ts",
    "packages/contracts/src/versionTracker.ts",
    "packages/contracts/src/hierarchy.ts",
    "packages/contracts/src/events.ts",
    "packages/orchestrator/src/index.ts",
    "packages/orchestrator/src/route.ts",
    "packages/orchestrator/src/plan.ts",
    "packages/orchestrator/src/clauses.ts",
    "packages/orchestrator/src/normalize.ts",
    "packages/orchestrator/src/rules.ts",
    "packages/orchestrator/src/replies.ts",
  ];
  for (const file of files) {
    const source = stripComments(readFileSync(path.join(root, file), "utf8"));
    assert.equal(ASYNC_CONSTRUCTS.exec(source)?.[0], undefined, file);
  }
  // No servidor, a única etapa assíncrona das rotas de chat é a leitura do corpo:
  // `routeChat` tem uma única continuação, que chama `handlePost` diretamente.
  const server = stripComments(readFileSync(path.join(root, "apps/runtime/src/http/server.ts"), "utf8"));
  const routeChat = server.slice(server.indexOf("function routeChat("), server.indexOf("\n  function route(", server.indexOf("function routeChat(")));
  assert.ok(routeChat.length > 200);
  assert.equal(routeChat.match(/\.then\s*\(/g)?.length, 1);
  assert.equal(/\bawait\b|\basync\b|setTimeout|setImmediate|nextTick|queueMicrotask/.test(routeChat), false);
  assert.match(routeChat, /readBody\(req, headers\.contentLength\)\.then\(\s*\(body\) => \{\s*if \(res\.writableEnded \|\| res\.destroyed\) return;\s*try \{\s*respond\(res, handlePost\(/);
});
