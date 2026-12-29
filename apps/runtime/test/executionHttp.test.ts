/**
 * Rotas de execução do 5B no runtime real (5B.7, SR-1): flag desligado = rotas não
 * existem; ligado = só o token de escrita, Origin conferido, corpo estrito; preparação
 * a partir de uma tarefa real do chat; código Z22 só no "terminal"; portão da S20
 * fechado → 423 e nada executa; cancelamento; SSE só com metadados.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { parseSendMessageResult, parseTaskDto } from "../../../packages/contracts/src/chat.ts";
import { parseExecutionDto } from "../../../packages/contracts/src/execution.ts";
import type { ExecutionDto } from "../../../packages/contracts/src/execution.ts";
import { startRuntime } from "../src/app.ts";
import type { RunningRuntime } from "../src/app.ts";
import { loadRuntimeCatalog } from "../src/catalog.ts";
import { ConfigError, DEFAULT_REPO_ROOT, loadConfig } from "../src/config.ts";
import { auth, rawRequest, TEST_TOKEN } from "./helpers.ts";
import type { RawResponse } from "./helpers.ts";

const KNOWN_AGENTS = loadRuntimeCatalog(DEFAULT_REPO_ROOT).ids;
const WRITE_TOKEN = "teste-token-escrita-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
let keyCounter = 0;
const newKey = (): string => `00000000-0000-4000-9000-${(keyCounter += 1).toString(16).padStart(12, "0")}`;

interface Started {
  runtime: RunningRuntime;
  codes: Map<string, string>;
}

async function start(execution: boolean): Promise<Started> {
  const codes = new Map<string, string>();
  const config = loadConfig(
    {
      AGENTES_RUNTIME_TOKEN: TEST_TOKEN,
      AGENTES_RUNTIME_PORT: "0",
      AGENTES_RUNTIME_CHAT_ENABLED: "true",
      AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN,
      AGENTES_RUNTIME_EXECUTION_ENABLED: execution ? "true" : "false",
    },
    { allowEphemeralPort: true, heartbeatMs: 50 },
  );
  const runtime = await startRuntime(config, { announceExecutionCode: (id, code) => void codes.set(id, code) });
  return { runtime, codes };
}

function post(port: number, route: string, body: unknown, headers: Record<string, string> = {}): Promise<RawResponse> {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return rawRequest(port, route, {
    method: "POST",
    body: text,
    headers: { ...auth(WRITE_TOKEN), "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)), "Idempotency-Key": newKey(), ...headers },
  });
}

const get = (port: number, route: string, token = WRITE_TOKEN): Promise<RawResponse> => rawRequest(port, route, { headers: auth(token) });

async function plannedTask(port: number): Promise<{ cid: string; tid: string; agentId: string }> {
  const conversation = await post(port, "/api/conversations", {});
  assert.equal(conversation.status, 201, conversation.body);
  const cid = (JSON.parse(conversation.body) as { id: string }).id;
  const sent = await post(port, `/api/conversations/${cid}/messages`, { text: "Revise a segurança do runtime, sem alterar código." });
  assert.equal(sent.status, 201, sent.body);
  const result = parseSendMessageResult(JSON.parse(sent.body));
  assert.ok(result.taskId !== null, "a mensagem gerou uma tarefa planejada");
  const task = parseTaskDto(JSON.parse((await get(port, `/api/conversations/${cid}/tasks/${result.taskId}`)).body), KNOWN_AGENTS);
  return { cid, tid: task.id, agentId: task.agentIds[0]! };
}

test("flag desligado (padrão): nenhuma rota de execução existe; ligar sem o chat impede a inicialização", async () => {
  const { runtime } = await start(false);
  try {
    assert.equal(runtime.execution, null);
    for (const route of ["/api/executions/exec_" + "0".repeat(32), "/api/conversations/c/tasks/t/executions"]) {
      const response = await get(runtime.port, route);
      assert.notEqual(response.status, 200, route);
    }
  } finally {
    await runtime.close();
  }
  assert.throws(() => loadConfig({ AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_EXECUTION_ENABLED: "true" }), ConfigError);
  assert.throws(() => loadConfig({ AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_EXECUTION_ENABLED: "1" }), ConfigError);
});

test("SR-1 + S20: preparação a partir de tarefa real; token de leitura recusado; aprovação → 423 com o portão fechado", async () => {
  const { runtime, codes } = await start(true);
  const port = runtime.port;
  try {
    const { cid, tid, agentId } = await plannedTask(port);
    const route = `/api/conversations/${cid}/tasks/${tid}/executions`;
    assert.equal((await get(port, route)).status, 404, "nenhuma execução ainda");
    // Só o token de escrita; token de leitura → 403; sem token → 401.
    assert.equal((await post(port, route, { agentId }, auth(TEST_TOKEN))).status, 403);
    assert.equal((await rawRequest(port, route, { method: "POST", body: "{}", headers: { "Content-Type": "application/json", "Content-Length": "2" } })).status, 401);
    // Origin fora da lista → 403 antes de tudo.
    assert.equal((await post(port, route, { agentId }, { Origin: "http://evil.example" })).status, 403);
    // Corpo estrito: agente fora do plano, campo extra, JSON inválido, tipo errado.
    assert.equal((await post(port, route, { agentId: "devops-engineer" })).status, agentId === "devops-engineer" ? 201 : 400);
    assert.equal((await post(port, route, { agentId, extra: 1 })).status, 400);
    assert.equal((await post(port, route, "{")).status, 400);
    assert.equal((await post(port, route, { agentId }, { "Content-Type": "text/plain" })).status, 415);
    const created = await post(port, route, { agentId });
    assert.equal(created.status, 201, created.body);
    const dto = parseExecutionDto(JSON.parse(created.body));
    assert.equal(dto.state, "awaiting-approval");
    assert.equal(dto.executionGate, "closed");
    assert.match(dto.binding.baseCommit, /^[0-9a-f]{40}$/, "commit-base real do repositório");
    // O código Z22 saiu só pelo "terminal" e não aparece na resposta.
    const code = codes.get(dto.executionId);
    assert.ok(code !== undefined && code.length === 8);
    assert.ok(!created.body.includes(code!));
    // Idempotente por tarefa e agente.
    assert.equal(parseExecutionDto(JSON.parse((await post(port, route, { agentId })).body)).executionId, dto.executionId);
    const approve = await post(port, `/api/executions/${dto.executionId}/approve`, { bindingHash: dto.bindingHash, code });
    assert.equal(approve.status, 423);
    assert.equal(JSON.parse(approve.body).error, "execution-gate-closed");
    const after = parseExecutionDto(JSON.parse((await get(port, `/api/executions/${dto.executionId}`)).body));
    assert.equal(after.state, "awaiting-approval", "nada saiu da espera");
    // Leitura com token de leitura também é recusada (as rotas de execução são da sessão de escrita).
    assert.equal((await get(port, `/api/executions/${dto.executionId}`, TEST_TOKEN)).status, 403);
    // Id fora do formato → 404; método errado → 405.
    assert.equal((await get(port, "/api/executions/exec_x")).status, 404);
    assert.equal((await rawRequest(port, `/api/executions/${dto.executionId}/approve`, { headers: auth(WRITE_TOKEN) })).status, 405);
    const cancelled = await post(port, `/api/executions/${dto.executionId}/cancel`, {});
    assert.equal(cancelled.status, 200);
    assert.equal(parseExecutionDto(JSON.parse(cancelled.body)).state, "cancelled");
    assert.equal((await post(port, `/api/executions/${dto.executionId}/cancel`, { motivo: "x" })).status, 400);
  } finally {
    await runtime.close();
  }
});

test("o caminho HTTP das rotas de execução tem uma única continuação (leitura do corpo), sem await nem temporizadores", () => {
  const server = readFileSync(path.join(DEFAULT_REPO_ROOT, "apps/runtime/src/http/server.ts"), "utf8");
  const start = server.indexOf("function routeExecution(");
  const body = server.slice(start, server.indexOf("\n  /** Rotas de chat", start));
  assert.ok(body.length > 200);
  assert.equal(body.match(/\.then\s*\(/g)?.length, 1);
  assert.equal(/\bawait\b|\basync\b|setTimeout|setImmediate|nextTick|queueMicrotask/.test(body), false);
  const routes = readFileSync(path.join(DEFAULT_REPO_ROOT, "apps/runtime/src/execution/executionRoutes.ts"), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.equal(/\bawait\b|\basync\b|Promise|setTimeout|\.then\(/.test(routes), false);
});

test("I28: o DTO de execução nunca carrega o código, tokens nem conteúdo; o status não ganhou campos de execução", async () => {
  const { runtime, codes } = await start(true);
  try {
    const { cid, tid, agentId } = await plannedTask(runtime.port);
    const dto: ExecutionDto = parseExecutionDto(JSON.parse((await post(runtime.port, `/api/conversations/${cid}/tasks/${tid}/executions`, { agentId })).body));
    const text = JSON.stringify(dto);
    for (const forbidden of [codes.get(dto.executionId)!, WRITE_TOKEN, TEST_TOKEN, DEFAULT_REPO_ROOT]) assert.ok(!text.includes(forbidden));
    const status = await get(runtime.port, "/api/status", TEST_TOKEN);
    assert.ok(!status.body.includes(dto.executionId));
  } finally {
    await runtime.close();
  }
});

test("auditoria de 2026-12-28: com o chat em falha fechada, cancelar a execução continua possível; preparar, aprovar e ler, não", async () => {
  const { runtime, codes } = await start(true);
  const port = runtime.port;
  try {
    const { cid, tid, agentId } = await plannedTask(port);
    const route = `/api/conversations/${cid}/tasks/${tid}/executions`;
    const dto = parseExecutionDto(JSON.parse((await post(port, route, { agentId })).body));
    runtime.chat!.unitOfWork.failClosed("restore-failed");
    const url = `/api/executions/${dto.executionId}`;
    for (const refused of [await post(port, route, { agentId }), await post(port, `${url}/approve`, { bindingHash: dto.bindingHash, code: codes.get(dto.executionId) }), await get(port, url), await get(port, route)]) {
      assert.deepEqual([refused.status, JSON.parse(refused.body)], [503, { error: "storage-inconsistent" }]);
    }
    // As demais barreiras do cancelamento não mudam.
    assert.equal((await post(port, `${url}/cancel`, {}, auth(TEST_TOKEN))).status, 403);
    assert.equal((await post(port, `${url}/cancel`, { motivo: "x" })).status, 400);
    const cancelled = await post(port, `${url}/cancel`, {});
    assert.equal(cancelled.status, 200, cancelled.body);
    assert.equal(parseExecutionDto(JSON.parse(cancelled.body)).state, "cancelled");
    assert.equal(runtime.execution!.activeCount(), 0);
  } finally {
    await runtime.close();
  }
});

test("PD-10: com o limite do chat e o de preparar/aprovar esgotados, cancelar a execução ainda funciona; a cota de cancelar também tem fim", async () => {
  const { runtime } = await start(true);
  const port = runtime.port;
  try {
    const { cid, tid, agentId } = await plannedTask(port);
    const route = `/api/conversations/${cid}/tasks/${tid}/executions`;
    const dto = parseExecutionDto(JSON.parse((await post(port, route, { agentId })).body));
    const until429 = async (send: () => Promise<RawResponse>): Promise<number> => {
      for (let count = 0; count <= 40; count += 1) if ((await send()).status === 429) return count;
      return Number.POSITIVE_INFINITY;
    };
    // Cancelamento de tarefa do chat (30/min) e preparo (30/min) até a recusa.
    assert.ok((await until429(() => post(port, `/api/conversations/${cid}/tasks/task_x/cancel`, {}, { "If-Match": '"1"' }))) <= 40);
    assert.ok((await until429(() => post(port, route, { agentId }))) <= 40);
    const url = `/api/executions/${dto.executionId}/cancel`;
    const cancelled = await post(port, url, {});
    assert.equal(cancelled.status, 200, cancelled.body);
    assert.equal(parseExecutionDto(JSON.parse(cancelled.body)).state, "cancelled");
    assert.ok((await until429(() => post(port, url, {}))) <= 40, "cancelar não é ilimitado");
  } finally {
    await runtime.close();
  }
});

test("revisão de backend, bug 1 (HTTP): cancelar a TAREFA encerra a execução que aguarda aprovação (SSE/GET mostram cancelled)", async () => {
  const { runtime } = await start(true);
  const port = runtime.port;
  try {
    const { cid, tid, agentId } = await plannedTask(port);
    const created = parseExecutionDto(JSON.parse((await post(port, `/api/conversations/${cid}/tasks/${tid}/executions`, { agentId })).body));
    assert.equal(created.state, "awaiting-approval");
    const task = JSON.parse((await get(port, `/api/conversations/${cid}/tasks/${tid}`)).body) as { version: number };
    const cancelled = await post(port, `/api/conversations/${cid}/tasks/${tid}/cancel`, {}, { "If-Match": `"${task.version}"` });
    assert.equal(cancelled.status, 200, cancelled.body);
    const after = parseExecutionDto(JSON.parse((await get(port, `/api/executions/${created.executionId}`)).body));
    assert.deepEqual([after.state, after.reason], ["cancelled", "task-not-planned"]);
  } finally {
    await runtime.close();
  }
});
