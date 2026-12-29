/**
 * 5B.7 no dashboard: guarda do proxy para as rotas de execução, cliente LOCAL (contrato,
 * identidade, hash do vínculo recalculado — SR-1 —, não regressão, erros fixos) e tela
 * (só o estado confirmado pelo runtime; portão da S20 fechado dito com clareza).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createServer } from "vite";

import { canonicalExecutionBinding, DEFAULT_EXECUTION_BUDGET, NO_SANDBOX_IMAGE } from "../../../packages/contracts/src/execution.ts";
import type { ExecutionBinding, ExecutionDto, ExecutionState as RunState } from "../../../packages/contracts/src/execution.ts";
import type { TaskDto } from "../../../packages/contracts/src/chat.ts";
import { classifyProxyRequest, MAX_EXECUTION_BODY_BYTES } from "../proxyGuard.ts";
import type { ProxyRequestLike } from "../proxyGuard.ts";
import { executionErrorMessage, ExecutionHttpError, RuntimeExecutionClient, supersedes } from "../src/services/execution/RuntimeExecutionClient.ts";
import { formatExecutionDate } from "../src/features/chat/executionDates.ts";
import { initialExecutionState, UnavailableExecutionClient } from "../src/services/execution/types.ts";
import type { ExecutionClient, ExecutionState } from "../src/services/execution/types.ts";

const PORT = 5173;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;
const CID = "conv_00000000-0000-4000-8000-000000000001";
const TID = "task_00000000-0000-4000-8000-000000000002";
const EID = `exec_${"a".repeat(32)}`;
const ON = { chatEnabled: true, port: PORT, executionEnabled: true };

const getReq = (url: string): ProxyRequestLike => ({ method: "GET", url: `/runtime-api${url}`, headers: { host: HOST, "x-agentes-dashboard": "1" } });
const postReq = (url: string, extra: Record<string, string | undefined> = {}): ProxyRequestLike => ({
  method: "POST",
  url: `/runtime-api${url}`,
  headers: { host: HOST, "x-agentes-dashboard": "1", origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json", "content-length": "20", ...extra },
});

test("proxy: rotas de execução só com chat E flag próprio; lista fechada; nunca o token de leitura", () => {
  const routes: Array<[string, "GET" | "POST"]> = [
    [`/api/conversations/${CID}/tasks/${TID}/executions`, "GET"],
    [`/api/conversations/${CID}/tasks/${TID}/executions`, "POST"],
    [`/api/executions/${EID}`, "GET"],
    [`/api/executions/${EID}/approve`, "POST"],
    [`/api/executions/${EID}/cancel`, "POST"],
  ];
  for (const [route, method] of routes) {
    const req = method === "GET" ? getReq(route) : postReq(route);
    assert.deepEqual(classifyProxyRequest(req, ON), { allowed: true, token: "write", chat: true }, route);
    // Flag ausente (padrão), desligado ou chat desligado: recusado — nunca vira leitura.
    for (const options of [{ chatEnabled: true, port: PORT }, { ...ON, executionEnabled: false }, { ...ON, chatEnabled: false }]) {
      assert.deepEqual(classifyProxyRequest(req, options), { allowed: false }, `${route} ${JSON.stringify(options)}`);
    }
  }
  // Fora da lista, no espaço reservado: recusado (nem leitura).
  for (const route of ["/api/executions", `/api/executions/${EID}/run`, "/api/executions/exec_x", `/api/executions/${EID.toUpperCase()}`, `/api/conversations/${CID}/tasks/${TID}/executions/x`]) {
    assert.deepEqual(classifyProxyRequest(getReq(route), ON), { allowed: false }, route);
    assert.deepEqual(classifyProxyRequest(postReq(route), ON), { allowed: false }, route);
  }
  // Métodos trocados.
  assert.equal(classifyProxyRequest(getReq(`/api/executions/${EID}/approve`), ON).allowed, false);
  assert.equal(classifyProxyRequest(postReq(`/api/executions/${EID}`), ON).allowed, false);
  // POST: as mesmas regras do chat (K9) e corpo ≤ 4 KiB.
  const approve = `/api/executions/${EID}/approve`;
  assert.equal(classifyProxyRequest(postReq(approve, { origin: "http://evil.example" }), ON).allowed, false);
  assert.equal(classifyProxyRequest(postReq(approve, { origin: undefined }), ON).allowed, false);
  assert.equal(classifyProxyRequest(postReq(approve, { "sec-fetch-site": "cross-site" }), ON).allowed, false);
  assert.equal(classifyProxyRequest(postReq(approve, { "content-type": "text/plain" }), ON).allowed, false);
  assert.equal(classifyProxyRequest(postReq(approve, { "transfer-encoding": "chunked" }), ON).allowed, false);
  assert.equal(classifyProxyRequest(postReq(approve, { "content-length": String(MAX_EXECUTION_BODY_BYTES) }), ON).allowed, true);
  assert.equal(classifyProxyRequest(postReq(approve, { "content-length": String(MAX_EXECUTION_BODY_BYTES + 1) }), ON).allowed, false);
  assert.equal(classifyProxyRequest(postReq(`${approve}?x=1`), ON).allowed, false);
  // O limite de 32 KiB do chat continua valendo para o chat.
  assert.equal(classifyProxyRequest(postReq(`/api/conversations/${CID}/messages`, { "content-length": String(8 * 1024) }), ON).allowed, true);
});

// ---------------------------------------------------------------------------
// Cliente
// ---------------------------------------------------------------------------

const sha = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

function binding(): ExecutionBinding {
  return {
    taskId: TID,
    planHash: "b".repeat(64),
    agentId: "security-reviewer",
    baseCommit: "c".repeat(40),
    tools: ["list_files", "read_file"],
    network: "none",
    limits: { cpus: 1, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 },
    restrictedGrants: [],
    imageDigest: NO_SANDBOX_IMAGE,
    commands: [],
    budget: { ...DEFAULT_EXECUTION_BUDGET },
  };
}

function dto(state: RunState = "awaiting-approval", change: Partial<ExecutionDto> = {}): ExecutionDto {
  const b = binding();
  return {
    schemaVersion: "1.0",
    executionId: EID,
    conversationId: CID,
    taskId: TID,
    agentId: b.agentId,
    state,
    reason: null,
    bindingHash: sha(canonicalExecutionBinding(b)),
    binding: b,
    executionGate: "closed",
    createdAt: "2026-12-23T10:00:00Z",
    updatedAt: "2026-12-23T10:00:00Z",
    approveBefore: "2026-12-23T10:15:00Z",
    usage: { steps: 0, toolCalls: 0, sandboxRounds: 0 },
    result: null,
    history: [{ at: "2026-12-23T10:00:00Z", state, reason: null }],
    stopRequested: false,
    revision: 1,
    ...change,
  };
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function client(respond: (url: string, init: RequestInit | undefined) => Response) {
  const calls: Array<{ url: string; method: string; body: string | undefined; headers: Record<string, string> }> = [];
  let emit: (event: { name: string; data: unknown }) => void = () => undefined;
  const c = new RuntimeExecutionClient({
    baseUrl: "/runtime-api",
    fetch: async (url, init) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined, headers: init?.headers as Record<string, string> });
      return respond(url, init);
    },
    digest: async (text) => sha(text),
    events: { subscribe: (listener) => ((emit = listener), () => undefined) },
  });
  c.start();
  return { c, calls, emit: (event: { name: string; data: unknown }) => emit(event) };
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test("cliente: preparação validada pelo contrato, pela identidade e pelo hash recalculado (SR-1)", async () => {
  const good = client(() => json(201, dto()));
  await good.c.prepare(CID, TID, "security-reviewer");
  assert.equal(good.c.getState().byTask[TID]?.state, "awaiting-approval");
  assert.equal(good.c.getState().availability, "available");
  assert.deepEqual(JSON.parse(good.calls[0]!.body!), { agentId: "security-reviewer" });
  assert.equal(good.calls[0]!.headers["x-agentes-dashboard"], "1");

  // Hash que não corresponde aos parâmetros mostrados: descartado, com aviso fixo.
  const forged = { ...dto(), binding: { ...binding(), commands: [["rm", "-rf", "."]] } };
  const bad = client(() => json(201, forged));
  await bad.c.prepare(CID, TID, "security-reviewer");
  assert.equal(bad.c.getState().byTask[TID], undefined);
  assert.match(bad.c.getState().errors[TID] ?? "", /não confere com os parâmetros/);

  // DTO de outra tarefa: descartado.
  const other = client(() => json(201, { ...dto(), conversationId: "conv_00000000-0000-4000-8000-000000000009" }));
  await other.c.prepare(CID, TID, "security-reviewer");
  assert.equal(other.c.getState().byTask[TID], undefined);

  // Campo a mais (contrato estrito): descartado.
  const extra = client(() => json(201, { ...dto(), code: "ABCDEFGH" }));
  await extra.c.prepare(CID, TID, "security-reviewer");
  assert.equal(extra.c.getState().byTask[TID], undefined);
});

test("cliente: aprovação envia o hash exibido + código; portão fechado → aviso e estado relido (continua aguardando)", async () => {
  let approveBody: unknown;
  const t = client((url, init) => {
    if (init?.method === "POST" && url.endsWith("/executions")) return json(201, dto());
    if (url.endsWith("/approve")) {
      approveBody = JSON.parse(init!.body as string);
      return json(423, { error: "execution-gate-closed" });
    }
    return json(200, dto());
  });
  await t.c.prepare(CID, TID, "security-reviewer");
  // Código fora do formato: nem chega ao runtime.
  await t.c.approve(TID, "abc");
  assert.equal(t.calls.length, 1);
  assert.match(t.c.getState().errors[TID] ?? "", /8 letras ou números/);
  await t.c.approve(TID, " K7M2P9QX ");
  assert.deepEqual(approveBody, { bindingHash: dto().bindingHash, code: "K7M2P9QX" });
  assert.match(t.c.getState().errors[TID] ?? "", /Portão da S20 FECHADO/);
  assert.equal(t.c.getState().byTask[TID]?.state, "awaiting-approval", "a tela não inventa progresso");
  assert.ok(t.calls.some((call) => call.method === "GET" && call.url.endsWith(`/api/executions/${EID}`)), "estado relido do runtime");
  assert.equal(t.c.getState().busy, null);
});

test("cliente: SSE só aceita DTO válido e com hash conferido; terminal nunca volta a ativo; mais antigo não substitui", async () => {
  const t = client(() => json(201, dto()));
  await t.c.prepare(CID, TID, "security-reviewer");
  t.emit({ name: "execution.updated", data: { ...dto("running"), bindingHash: "f".repeat(64), updatedAt: "2026-12-23T10:01:00Z", revision: 2 } });
  await tick();
  assert.equal(t.c.getState().byTask[TID]?.state, "awaiting-approval", "hash forjado ignorado");
  const cancelled = dto("cancelled", { revision: 3, reason: "cancelled-by-user", updatedAt: "2026-12-23T10:02:00Z", history: [dto().history[0]!, { at: "2026-12-23T10:02:00Z", state: "cancelled", reason: "cancelled-by-user" }] });
  t.emit({ name: "execution.updated", data: cancelled });
  await tick();
  assert.equal(t.c.getState().byTask[TID]?.state, "cancelled");
  t.emit({ name: "execution.updated", data: dto("running", { revision: 4, updatedAt: "2026-12-23T10:03:00Z", history: [{ at: "2026-12-23T10:03:00Z", state: "running", reason: null }] }) });
  t.emit({ name: "chat.message", data: dto("running") });
  await tick();
  assert.equal(t.c.getState().byTask[TID]?.state, "cancelled", "terminal não regride");
  assert.equal(supersedes(dto("running", { revision: 5 }), dto("running", { revision: 4 })), false);
});

test("revisão de frontend F2/F3: empate de horário nunca regride (revisão monotônica); evento atrasado de execução antiga não esconde a nova", () => {
  // F2: mesmo updatedAt, parada pedida (rev 6) chega antes da leitura antiga (rev 5): a antiga é descartada.
  const stopping = dto("running", { revision: 6, stopRequested: true, usage: { steps: 5, toolCalls: 1, sandboxRounds: 0 } });
  const stale = dto("running", { revision: 5, usage: { steps: 4, toolCalls: 1, sandboxRounds: 0 } });
  assert.equal(supersedes(stopping, stale), false, "leitura antiga com o mesmo updatedAt não desfaz o pedido de parada");
  assert.equal(supersedes(stopping, { ...stopping }), false, "mesma revisão = já visto");
  assert.equal(supersedes(stale, stopping), true);
  // F3: no mesmo segundo, a execução antiga (terminal) não substitui a nova (ativa).
  const fresh = dto("awaiting-approval", { executionId: `exec_${"b".repeat(32)}`, revision: 1 });
  const oldLate = dto("cancelled", { reason: "cancelled-by-user", revision: 9 });
  assert.equal(supersedes(fresh, oldLate), false);
  assert.equal(supersedes(oldLate, fresh), true, "a nova ativa substitui a antiga terminal no empate");
  assert.equal(supersedes(fresh, dto("awaiting-approval", { createdAt: "2026-12-23T09:59:59Z" })), false, "criada antes nunca substitui");
});

test("revisão de frontend F1/F5/F8: 423 não afirma conferência; cancelamento que falha relê e diz que NÃO foi confirmado; erro antigo some quando o estado muda", async () => {
  assert.doesNotMatch(executionErrorMessage(new ExecutionHttpError(423, "execution-gate-closed")), /foi conferida/);
  assert.match(executionErrorMessage(new ExecutionHttpError(423, "execution-gate-closed")), /antes de conferir o código e o vínculo/);
  let gets = 0;
  const t = client((url, init) => {
    if (init?.method === "POST" && url.endsWith("/cancel")) return json(409, { error: "execution-not-awaiting" });
    if (init?.method === "POST") return json(201, dto("running"));
    gets += 1;
    return json(200, dto("cancelled", { revision: 2, reason: "cancelled-by-user" }));
  });
  await t.c.prepare(CID, TID, "security-reviewer");
  await t.c.cancel(TID);
  assert.equal(gets, 1, "estado relido depois da falha");
  assert.equal(t.c.getState().byTask[TID]?.state, "cancelled", "a tela mostra o estado confirmado relido");
  assert.match(t.c.getState().errors[TID] ?? "", /NÃO foi confirmado/);
  // F8: nova mudança de estado limpa o erro antigo.
  t.emit({ name: "execution.updated", data: dto("awaiting-approval", { executionId: `exec_${"c".repeat(32)}`, createdAt: "2026-12-23T10:01:00Z", revision: 1 }) });
  await tick();
  await tick();
  assert.equal(t.c.getState().errors[TID], undefined);
});

test("cliente: rotas desligadas (proxy/runtime sem código) → 'disabled'; erros viram textos fixos sem eco", async () => {
  const off = client(() => new Response("", { status: 403 }));
  await off.c.load(CID, TID);
  assert.equal(off.c.getState().availability, "disabled");
  const none = client(() => json(404, { error: "not-found" }));
  await none.c.load(CID, TID);
  assert.equal(none.c.getState().availability, "available");
  assert.equal(none.c.getState().byTask[TID], undefined);
  for (const code of ["execution-gate-closed", "invalid-approval-code", "binding-changed", "execution-busy", "task-not-planned", "capacity"]) {
    const text = executionErrorMessage(new ExecutionHttpError(409, code));
    assert.ok(text.length > 20 && !text.includes(code), code);
  }
  assert.match(executionErrorMessage(new Error("<script>")), /^Falha ao falar/);
});

// ---------------------------------------------------------------------------
// Tela
// ---------------------------------------------------------------------------

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const task: TaskDto = { schemaVersion: "1.0", id: TID, conversationId: CID, state: "planned", version: 1, createdAt: "2026-12-23T10:00:00Z", endedAt: null, stepCount: 1, agentIds: ["security-reviewer"] } as unknown as TaskDto;

test("tela: estados só do runtime; aprovação pede o código do terminal; portão FECHADO explícito; sem cliente nada aparece", async () => {
  const server = await createServer({ root, configFile: false, logLevel: "error", appType: "custom", optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: false, watch: null } });
  try {
    const react = await import("react");
    const dom = await import("react-dom/server");
    const { ExecutionPanel } = (await server.ssrLoadModule("/src/features/chat/ExecutionPanel.tsx")) as { ExecutionPanel: (props: Record<string, unknown>) => unknown };
    const fake: ExecutionClient = new UnavailableExecutionClient();
    const render = (state: ExecutionState): string => dom.renderToStaticMarkup(react.createElement(ExecutionPanel as never, { task, state, client: fake }));

    assert.equal(render(initialExecutionState("unavailable")), "");
    assert.match(render(initialExecutionState("disabled")), /Execução desligada no runtime \(padrão\)/);

    const none = render({ ...initialExecutionState("available") });
    // F6: sem DTO, a tela não afirma um estado do portão que o runtime não informou.
    assert.match(none, /estado ainda não informado pelo runtime/);
    assert.match(none, /role="status"/, "região viva sempre montada (F9)");
    assert.match(none, /Preparar execução — /);
    assert.doesNotMatch(none, /Concluída/);

    const waiting = render({ ...initialExecutionState("available"), byTask: { [TID]: dto() } });
    assert.match(waiting, /Portão da S20 FECHADO/);
    assert.match(waiting, /Aguardando aprovação/);
    assert.match(waiting, /Código do terminal/);
    assert.match(waiting, /SOMENTE no terminal do runtime/);
    assert.ok(waiting.includes(dto().bindingHash), "hash visível");
    assert.ok(waiting.includes("c".repeat(40)), "commit-base visível");
    assert.match(waiting, /Comandos fixos<\/dt><dd>nenhum<\/dd>/);
    // F10: sem códigos internos (Bloco 5B, Z15) na tela; datas com dia, ano e fuso.
    assert.doesNotMatch(waiting, /Bloco 5B|Z15|Commit-base/);
    assert.match(waiting, /Aprovar até \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2} \S+\./);
    assert.match(waiting, /Rede<\/dt><dd>nenhuma/);
    assert.doesNotMatch(waiting, /Concluída|Preparar execução/);

    const running = render({ ...initialExecutionState("available"), byTask: { [TID]: dto("running", { usage: { steps: 3, toolCalls: 2, sandboxRounds: 0 } }) } });
    assert.match(running, /Em execução/);
    assert.match(running, /Passos: 3\/30/);
    assert.doesNotMatch(running, /Concluída|Código do terminal/);
    assert.match(running, /Cancelar execução/);

    // Parada pedida e ainda não confirmada: a tela diz isso e não oferece cancelar de novo nem mostra o fim.
    const stopping = render({ ...initialExecutionState("available"), byTask: { [TID]: dto("running", { stopRequested: true }) } });
    assert.match(stopping, /parada solicitada, aguardando a confirmação do runtime/);
    assert.doesNotMatch(stopping, /Cancelar execução|Cancelada|Concluída/);

    const done = render({ ...initialExecutionState("available"), byTask: { [TID]: dto("completed", { result: { changedFiles: 2, violations: 0, changesetSha256: "d".repeat(64) } }) } });
    assert.match(done, /Concluída \(confirmada pelo runtime\)/);
    assert.match(done, /Nada foi aplicado ao repositório/);
    assert.doesNotMatch(done, /Cancelar execução/);

    // Texto vindo do runtime é escapado (nomes de agente desconhecidos, por exemplo).
    // F7: parada não confirmada → alerta e nada de "Preparar execução" (o runtime recusaria).
    const unconfirmed = render({ ...initialExecutionState("available"), byTask: { [TID]: dto("failed", { reason: "sandbox-stop-unconfirmed" }) } });
    assert.match(unconfirmed, /role="alert"/);
    assert.match(unconfirmed, /a parada NÃO foi confirmada/);
    assert.doesNotMatch(unconfirmed, /Preparar execução/);

    const odd = render({ ...initialExecutionState("available"), byTask: { [TID]: dto("failed", { reason: "loop-protocol" }) } });
    assert.match(odd, /mensagem inválida do processo do agente/);
  } finally {
    await server.close();
  }
});

test("revisão de frontend F4: reconexão do SSE (ou reinício do runtime) relê as execuções exibidas; o servidor não forja o evento local", async () => {
  let gets = 0;
  const t = client((_url, init) => {
    if (init?.method === "POST") return json(201, dto());
    gets += 1;
    return json(200, dto("cancelled", { revision: 2, reason: "runtime-restarted" }));
  });
  await t.c.prepare(CID, TID, "security-reviewer");
  assert.equal(t.c.getState().byTask[TID]?.state, "awaiting-approval");
  t.emit({ name: "stream.opened", data: null });
  await tick();
  await tick();
  assert.equal(gets, 1, "uma releitura por execução exibida");
  assert.deepEqual([t.c.getState().byTask[TID]?.state, t.c.getState().byTask[TID]?.reason], ["cancelled", "runtime-restarted"]);
});

test("F10: datas da execução têm dia, mês, ano, hora e fuso; data inválida não vira 'Invalid Date'", () => {
  assert.equal(formatExecutionDate("2026-12-23T14:05:09.000Z", { timeZone: "UTC" }), "23/12/2026, 14:05 UTC");
  assert.equal(formatExecutionDate("2026-12-23T14:05:09.000Z", { timeZone: "UTC", seconds: true }), "23/12/2026, 14:05:09 UTC");
  // A abreviação do fuso depende dos dados de ICU (BRT ou GMT-3); a hora local não.
  assert.match(formatExecutionDate("2026-12-23T23:30:00.000Z", { timeZone: "America/Sao_Paulo" }), /^23\/12\/2026, 20:30 (BRT|GMT-3)$/);
  assert.equal(formatExecutionDate("não é data"), "data inválida");
});

const makeDto = dto;
test("auditoria de 2026-12-28: aprovação presa estoura o prazo e o cancelamento volta a funcionar", async () => {
  const dto = makeDto("awaiting-approval");
  let stuck = false;
  const c = new RuntimeExecutionClient({
    baseUrl: "/runtime-api",
    requestTimeoutMs: 50,
    digest: async (text) => sha(text),
    events: { subscribe: () => () => undefined },
    fetch: async (url, init) => {
      if (stuck && url.endsWith("/approve")) {
        return new Promise<Response>((_resolve, reject) => {
          const giveUp = setTimeout(() => reject(new Error("cliente sem tempo-limite")), 3000);
          init?.signal?.addEventListener("abort", () => (clearTimeout(giveUp), reject(new DOMException("tempo", "TimeoutError"))));
        });
      }
      return json(200, url.endsWith("/cancel") ? makeDto("cancelled", { reason: "cancelled-by-user", revision: 2 }) : dto);
    },
  });
  await c.load(dto.conversationId, dto.taskId);
  stuck = true;
  const started = performance.now();
  await c.approve(dto.taskId, "ABCD2345");
  assert.ok(performance.now() - started < 2000, "desistiu pelo prazo do cliente");
  assert.equal(c.getState().busy, null);
  assert.match(c.getState().errors[dto.taskId] ?? "", /Falha ao falar com o runtime/);
  await c.cancel(dto.taskId);
  assert.equal(c.getState().byTask[dto.taskId]!.state, "cancelled");
});
