/**
 * Passo 9 (ADR 0003, seção 10): provedores do chat do dashboard.
 * - DEMO: orquestrador real no navegador, em memória, sem execução.
 * - LOCAL: `RuntimeChatProvider` contra um runtime falso (que usa o DEMO como motor) e
 *   valida pelo contrato: cabeçalhos, idempotência, repetição com a mesma chave, recusa de
 *   resposta fora do contrato, eventos SSE, reinicialização do runtime e textos de erro fixos.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { agentCatalog } from "../src/data/agentCatalog.ts";
import { DemoChatProvider } from "../src/services/chat/DemoChatProvider.ts";
import { ChatHttpError, chatErrorMessage, RuntimeChatProvider, UNCONFIRMED_SEND } from "../src/services/chat/RuntimeChatProvider.ts";
import type { RuntimeHealthSignal } from "../src/services/chat/RuntimeChatProvider.ts";
import { proposedAgentIds, tasksForAgent } from "../src/services/chat/types.ts";
import { displayedAssignment } from "../src/features/chat/labels.ts";
import { parseConversationPage, parseTaskPage } from "../../../packages/contracts/src/chat.ts";

const CATALOG_IDS: readonly string[] = agentCatalog.map((agent) => agent.id);
const flush = async (rounds = 20): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
};

let uuidCounter = 0;
const uuid = (): string => `00000000-0000-4000-8000-${(uuidCounter += 1).toString(16).padStart(12, "0")}`;

// ---------------------------------------------------------------------------
// DEMO
// ---------------------------------------------------------------------------

test("DEMO: pedido vira plano com agentes do catálogo, prévia não executável e destaque; cancelar remove o destaque", async () => {
  const demo = new DemoChatProvider({ uuid });
  await demo.createConversation("Login");
  await demo.send("Corrija o bug do login e escreva testes, sem publicar.");
  const state = demo.getState();
  assert.equal(state.messages.length, 2);
  assert.deepEqual(state.messages.map((m) => m.author), ["user", "orchestrator"]);
  assert.equal(state.tasks.length, 1);
  const task = state.tasks[0]!;
  assert.equal(task.state, "planned");
  const plan = state.plans[task.id]!;
  assert.ok(plan.steps.length >= 1);
  for (const step of plan.steps) {
    assert.ok(CATALOG_IDS.includes(step.agentId), step.agentId);
    assert.equal(step.permissionPreview.executable, false);
    assert.equal(step.permissionPreview.previewOnly, true);
    const writes = ["implementation", "test", "documentation", "ci"].includes(step.kind);
    assert.equal(step.permissionPreview.engineRule === null, !writes, "escrita consulta o motor; leitura não");
    if (writes) assert.equal(step.permissionPreview.engineRule, "isolation-unavailable");
    assert.deepEqual(step.permissionPreview.blockedBy, ["A-M3", "R-01", "R-02", "R-03", "executor-not-implemented", "isolation-disabled"]);
    assert.equal(step.assignmentState, "proposed");
  }
  assert.ok(plan.constraints.some((c) => c.kind === "no-publish"));
  // O orquestrador não é um agente: nenhum passo é atribuído a ele.
  assert.ok(!plan.steps.some((step) => step.agentId === "orchestrator"));
  assert.deepEqual([...proposedAgentIds(demo.getState())].sort(), [...new Set(plan.steps.map((s) => s.agentId))].sort());

  await demo.cancel(task.id);
  assert.equal(demo.getState().tasks[0]!.state, "cancelled");
  // Paridade com o runtime (M4): o plano gravado não muda; o cartão deriva o estado exibido.
  assert.ok(demo.getState().plans[task.id]!.steps.every((s) => s.assignmentState === "proposed"));
  assert.ok(demo.getState().plans[task.id]!.steps.every((s) => displayedAssignment("cancelled", s.assignmentState) === "cancelled"));
  assert.equal(displayedAssignment("planned", "proposed"), "proposed");
  assert.equal(proposedAgentIds(demo.getState()).size, 0);
});

test("DEMO: conflito de intenção vira esclarecimento, sem plano; texto inválido é recusado sem gravar", async () => {
  const demo = new DemoChatProvider({ uuid });
  await demo.createConversation();
  await demo.send("Fix the bug, no changes.");
  assert.equal(demo.getState().tasks.length, 0);
  assert.equal(demo.getState().messages.length, 2);
  await demo.send("Revise\u{E0041} o código");
  assert.match(demo.getState().error ?? "", /recusada/);
  assert.equal(demo.getState().messages.length, 2, "nada gravado");
  assert.ok(!(demo.getState().error ?? "").includes("Revise"), "o erro não repete o texto");
  await demo.createConversation("x".repeat(500));
  assert.match(demo.getState().error ?? "", /Título recusado/);
});

test("DEMO: conversas ficam isoladas; trocar de conversa mostra só as mensagens dela", async () => {
  const demo = new DemoChatProvider({ uuid });
  await demo.createConversation("A");
  const a = demo.getState().activeConversationId!;
  await demo.send("Revise o código do login.");
  await demo.createConversation("B");
  assert.equal(demo.getState().messages.length, 0);
  assert.equal(proposedAgentIds(demo.getState()).size, 0, "destaque só da conversa aberta");
  await demo.selectConversation(a);
  assert.equal(demo.getState().messages.length, 2);
  assert.ok(proposedAgentIds(demo.getState()).size > 0);
});

// ---------------------------------------------------------------------------
// LOCAL (runtime falso)
// ---------------------------------------------------------------------------

interface Recorded {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function fakeRuntime() {
  let engine = new DemoChatProvider({ uuid });
  const requests: Recorded[] = [];
  let dropAfterHandle = false;
  const seenKeys = new Map<string, unknown>();
  let failNext: "network" | { status: number; error: string } | "bad-contract" | null = null;
  /** Falha só nos pedidos cujo caminho casa com `re` (uma vez). */
  type FailMode = "network" | "bad-contract" | "proxy-500-after-commit" | { swap: unknown };
  let failOn: { re: RegExp; mode: FailMode } | null = null;
  let health: RuntimeHealthSignal = { startedAt: "2026-12-16T10:00:00Z", chatEnabled: true, online: true, failClosed: false };
  const healthListeners = new Set<() => void>();
  const eventListeners = new Set<(event: { name: string; data: unknown }) => void>();
  const page = <T>(items: T[]) => ({ schemaVersion: "1.0", items, nextCursor: null });
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

  async function handle(method: string, path: string, body: unknown): Promise<Response> {
    const url = new URL(path, "http://x");
    const parts = url.pathname.split("/").filter(Boolean); // api, conversations, cid, ...
    if (url.pathname === "/api/conversations" && method === "GET") return json(200, page(engine.getState().conversations));
    if (url.pathname === "/api/conversations" && method === "POST") {
      await engine.createConversation((body as { title?: string }).title);
      return json(201, engine.getState().conversations[0]);
    }
    if (url.pathname === "/api/tasks") return json(200, page(engine.getState().tasks));
    const cid = parts[2]!;
    if (parts[3] === "messages" && method === "GET") {
      await engine.selectConversation(cid);
      return json(200, page(engine.getState().messages));
    }
    if (parts[3] === "messages" && method === "POST") {
      await engine.selectConversation(cid);
      await engine.send((body as { text: string }).text);
      const messages = engine.getState().messages;
      const reply = messages.at(-1)!;
      return json(201, { schemaVersion: "1.0", userMessage: messages.at(-2), reply, taskId: reply.taskId, outcome: reply.taskId ? "plan" : "clarification", reason: reply.taskId ? null : "incompatible-constraint" });
    }
    const tid = parts[4]!;
    const task = () => engine.getState().tasks.find((item) => item.id === tid);
    if (parts.length === 5) return json(200, task());
    if (parts[5] === "plan") return json(200, engine.getState().plans[tid]);
    if (parts[5] === "cancel") {
      await engine.cancel(tid);
      return json(200, task());
    }
    return json(404, { error: "not-found" });
  }

  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const path = input.replace(/^\/runtime-api/, "");
    const body = init?.body as string | undefined;
    requests.push({ method: init?.method ?? "GET", path, headers, body });
    if (failOn && failOn.re.test(path)) {
      const rule = failOn;
      failOn = null;
      if (rule.mode === "network") throw new TypeError("network down");
      if (rule.mode === "bad-contract") return json(200, { schemaVersion: "9.9" });
      if (rule.mode === "proxy-500-after-commit") {
        // O runtime grava (a chave fica registrada), a conexão cai e o proxy do Vite responde
        // 500 em texto puro, sem corpo JSON (dep-CkSfqg8D.js:35062).
        const committed = await handle(init?.method ?? "GET", path, body ? JSON.parse(body) : undefined);
        const key = headers["idempotency-key"];
        if (key) seenKeys.set(key, await committed.clone().json());
        return new Response("", { status: 500, headers: { "content-type": "text/plain" } });
      }
      return json(200, rule.mode.swap);
    }
    const mode = failNext;
    failNext = null;
    if (mode === "network") throw new TypeError("network down");
    if (mode && typeof mode === "object") return json(mode.status, { error: mode.error });
    const key = headers["idempotency-key"];
    if (key && seenKeys.has(key)) return json(201, seenKeys.get(key));
    const response = await handle(init?.method ?? "GET", path, body ? JSON.parse(body) : undefined);
    if (mode === "bad-contract") return json(response.status, { schemaVersion: "9.9" });
    if (key) seenKeys.set(key, await response.clone().json());
    if (dropAfterHandle && key) {
      dropAfterHandle = false;
      throw new TypeError("connection reset after commit");
    }
    return response;
  };

  return {
    requests,
    fetchImpl,
    failNext(mode: typeof failNext) {
      failNext = mode;
    },
    failOn(re: RegExp, mode: FailMode) {
      failOn = { re, mode };
    },
    /** Grava sem responder ao cliente: o runtime aceitou, mas a resposta se perdeu. */
    async acceptThenDrop(): Promise<void> {
      dropAfterHandle = true;
    },
    setHealth(change: Partial<RuntimeHealthSignal>) {
      health = { ...health, ...change };
      for (const listener of [...healthListeners]) listener();
    },
    emit(name: string, data: unknown) {
      for (const listener of [...eventListeners]) listener({ name, data });
    },
    restartEngine() {
      engine = new DemoChatProvider({ uuid });
    },
    engine: () => engine,
    options: {
      baseUrl: "/runtime-api",
      knownAgentIds: CATALOG_IDS,
      health: { get: () => health, subscribe: (l: () => void) => (healthListeners.add(l), () => healthListeners.delete(l)) },
      chatEvents: { subscribe: (l: (event: { name: string; data: unknown }) => void) => (eventListeners.add(l), () => eventListeners.delete(l)) },
      uuid,
    },
  };
}

function makeLocal(now?: () => number) {
  const runtime = fakeRuntime();
  const provider = new RuntimeChatProvider({ ...runtime.options, fetch: runtime.fetchImpl, ...(now ? { now } : {}) });
  return { runtime, provider };
}

test("LOCAL: disponibilidade segue o status do runtime (desligado, offline, falha fechada)", async () => {
  const { runtime, provider } = makeLocal();
  runtime.setHealth({ chatEnabled: false });
  provider.start();
  assert.equal(provider.getState().availability, "disabled");
  runtime.setHealth({ online: false });
  assert.equal(provider.getState().availability, "offline");
  runtime.setHealth({ online: true, chatEnabled: true, failClosed: true });
  assert.equal(provider.getState().availability, "offline");
  runtime.setHealth({ failClosed: false });
  assert.equal(provider.getState().availability, "available");
  // Sem chat disponível, nenhuma ação chega ao runtime.
  runtime.setHealth({ chatEnabled: false });
  const before = runtime.requests.length;
  await provider.createConversation();
  await provider.send("Revise o código.");
  assert.equal(runtime.requests.length, before);
  provider.stop();
});

test("LOCAL: envio com cabeçalho do dashboard e Idempotency-Key; plano carregado e validado; cancelar com If-Match", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation("Login");
  await provider.send("Corrija o bug do login e escreva testes.");
  await flush();
  const state = provider.getState();
  assert.equal(state.messages.length, 2);
  assert.equal(state.tasks.length, 1);
  const task = state.tasks[0]!;
  assert.ok(state.plans[task.id], "plano carregado");
  for (const request of runtime.requests) {
    assert.equal(request.headers["x-agentes-dashboard"], "1");
    assert.equal(request.headers.authorization, undefined, "o navegador nunca envia token");
    if (request.method === "POST") {
      assert.match(request.headers["idempotency-key"] ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(request.headers["content-type"], "application/json");
    }
  }
  // Nenhuma rota de aprovação ou execução é chamada.
  assert.ok(runtime.requests.every((r) => !/approve|execute|run\b/.test(r.path)));

  await provider.cancel(task.id);
  await flush();
  const cancel = runtime.requests.find((r) => r.path.endsWith("/cancel"))!;
  assert.equal(cancel.headers["if-match"], `"${task.version}"`);
  assert.equal(provider.getState().tasks[0]!.state, "cancelled");
  assert.equal(proposedAgentIds(provider.getState()).size, 0);
  provider.stop();
});

/** Pedido que nunca responde: só termina se o cliente desistir (o intervalo mantém o teste vivo). */
const hang = (init: RequestInit | undefined): Promise<Response> =>
  new Promise((_resolve, reject) => {
    const alive = setInterval(() => undefined, 1000);
    const giveUp = setTimeout(() => (clearInterval(alive), reject(new Error("cliente sem tempo-limite"))), 3000);
    init?.signal?.addEventListener("abort", () => (clearInterval(alive), clearTimeout(giveUp), reject(new DOMException("tempo", "TimeoutError"))));
  });

test("auditoria de 2026-12-28: pedido preso estoura o prazo; o envio fica repetível com a mesma chave e o cancelamento destrava", async () => {
  const runtime = fakeRuntime();
  let stuck = false;
  const keys: Array<string | undefined> = [];
  const provider = new RuntimeChatProvider({
    ...runtime.options,
    requestTimeoutMs: 50,
    fetch: (input, init) => {
      if (init?.method === "POST") keys.push((init.headers as Record<string, string>)["idempotency-key"]);
      return stuck ? hang(init) : runtime.fetchImpl(input, init);
    },
  });
  provider.start();
  await flush();
  await provider.createConversation();
  stuck = true;
  assert.equal(await provider.send("Revise o código do login."), false);
  assert.deepEqual([provider.getState().sending, provider.getState().error, provider.getState().retryableText], [false, UNCONFIRMED_SEND, "Revise o código do login."]);
  stuck = false;
  assert.equal(await provider.retry(), true);
  assert.equal(keys.at(-1), keys.at(-2), "mesma chave de idempotência");
  await flush();
  const task = provider.getState().tasks[0]!;
  stuck = true;
  await provider.cancel(task.id);
  assert.equal(provider.getState().cancelling, null, "o botão volta a funcionar");
  stuck = false;
  await provider.cancel(task.id);
  assert.equal(provider.getState().tasks[0]!.state, "cancelled");
  provider.stop();
});

test("LOCAL: sem resposta (rede), repetir usa a MESMA chave e não duplica; recusa do runtime não é repetível", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  runtime.failNext("network");
  await provider.send("Revise o código do login.");
  assert.equal(provider.getState().retryableText, "Revise o código do login.");
  assert.match(provider.getState().error ?? "", /Sem confirmação do runtime/);
  const firstKey = runtime.requests.at(-1)!.headers["idempotency-key"];
  await provider.retry();
  await flush();
  assert.equal(runtime.requests.filter((r) => r.method === "POST" && r.path.endsWith("/messages")).at(-1)!.headers["idempotency-key"], firstKey);
  assert.equal(provider.getState().messages.length, 2);
  assert.equal(provider.getState().retryableText, null);

  runtime.failNext({ status: 429, error: "rate-limited" });
  await provider.send("Revise de novo.");
  assert.match(provider.getState().error ?? "", /Muitos envios/);
  assert.equal(provider.getState().retryableText, null);
  assert.ok(!(provider.getState().error ?? "").includes("Revise de novo"), "erro nunca repete o texto");
  provider.stop();
});

test("LOCAL: resposta fora do contrato é recusada e nada é exibido", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  runtime.failNext("bad-contract");
  await provider.send("Revise o código.");
  assert.equal(provider.getState().messages.length, 0);
  assert.ok(provider.getState().error);
  provider.stop();
});

test("LOCAL: eventos SSE validados; da conversa aberta entram na lista; inválidos são ignorados", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  const cid = provider.getState().activeConversationId!;
  // Mensagem gravada por outra aba: chega pelo stream.
  await runtime.engine().selectConversation(cid);
  await runtime.engine().send("Escreva testes do login.");
  const [userMessage, reply] = runtime.engine().getState().messages.slice(-2);
  runtime.emit("chat.message", { schemaVersion: "1.0", conversationId: cid, message: userMessage });
  runtime.emit("chat.message", { schemaVersion: "1.0", conversationId: cid, message: reply });
  runtime.emit("chat.message", { schemaVersion: "1.0", conversationId: cid, message: reply }); // duplicado
  runtime.emit("chat.message", { schemaVersion: "1.0", conversationId: cid, message: { ...reply, text: 42 } }); // inválido
  await flush();
  assert.equal(provider.getState().messages.length, 2);
  const task = runtime.engine().getState().tasks[0]!;
  runtime.emit("task.updated", { schemaVersion: "1.0", conversationId: cid, change: "created", task });
  await flush();
  assert.equal(provider.getState().tasks[0]!.id, task.id);
  runtime.emit("task.updated", { schemaVersion: "1.0", conversationId: cid, change: "created", task: { ...task, agentIds: ["agente-inventado"] } });
  await flush();
  assert.deepEqual(provider.getState().tasks[0]!.agentIds, task.agentIds, "agente fora do catálogo nunca é aceito");
  provider.stop();
});

test("LOCAL: reinicialização do runtime (startedAt muda) apaga o cache, avisa e descarta respostas antigas", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation("Antes");
  await provider.send("Revise o código.");
  await flush();
  assert.equal(provider.getState().conversations.length, 1);
  runtime.restartEngine();
  runtime.setHealth({ startedAt: "2026-12-16T11:00:00Z" });
  assert.match(provider.getState().notice ?? "", /reiniciado/);
  assert.equal(provider.getState().messages.length, 0);
  assert.equal(provider.getState().tasks.length, 0);
  await flush();
  assert.equal(provider.getState().conversations.length, 0, "o runtime novo não tem conversas");
  assert.equal(provider.getState().availability, "available");
  provider.stop();
});

test("LOCAL: textos de erro são fixos por código e nunca trazem conteúdo do runtime", () => {
  assert.match(chatErrorMessage(new ChatHttpError(503, "storage-inconsistent", null)), /falha fechada/);
  assert.match(chatErrorMessage(new ChatHttpError(500, "generation-failed", null)), /Nada foi gravado/);
  assert.match(chatErrorMessage(new ChatHttpError(403, "proxy-request-not-allowed", null)), /recusou/);
  assert.match(chatErrorMessage(new ChatHttpError(429, "rate-limited", 7)), /7 s/);
  assert.match(chatErrorMessage(new ChatHttpError(418, "<script>", null)), /^O runtime local recusou o pedido\.$/);
  assert.match(chatErrorMessage(new TypeError("x")), /Falha ao falar/);
});

test("B11: DEMO lista conversas e tarefas na ordem do contrato (mesmo segundo → id decrescente)", async () => {
  const fixed = new Date("2026-12-16T10:00:00Z");
  // UUIDs aleatórios: a ordem de inserção quase nunca coincide com a do contrato (1/720).
  const demo = new DemoChatProvider({ uuid: () => crypto.randomUUID(), now: () => fixed });
  for (let i = 0; i < 6; i++) {
    await demo.createConversation();
    await demo.send("Revise o código do login.");
  }
  const page = <T>(items: T[]) => ({ schemaVersion: "1.0", items, nextCursor: null });
  parseConversationPage(page(demo.getState().conversations));
  parseTaskPage(page(demo.getState().tasks), CATALOG_IDS);
});

test("M5: tarefas por agente trazem a conversa de origem", async () => {
  const demo = new DemoChatProvider({ uuid });
  await demo.createConversation("Login");
  await demo.send("Revise o código do login.");
  const agentId = demo.getState().tasks[0]!.agentIds[0]!;
  const list = tasksForAgent(demo.getState(), agentId);
  assert.equal(list.length, 1);
  assert.equal(list[0]!.conversationTitle, "Login");
  assert.equal(tasksForAgent(demo.getState(), "agente-inexistente").length, 0);
});

test("M1: reconexão sem reinício mantém o envio pendente; repetir usa a MESMA chave e não duplica", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  // O runtime grava, mas a resposta se perde (conexão caiu depois do commit).
  await runtime.acceptThenDrop();
  assert.equal(await provider.send("Revise o código do login."), false);
  const key = runtime.requests.at(-1)!.headers["idempotency-key"];
  assert.equal(provider.getState().retryableText, "Revise o código do login.");
  // Stream cai e volta (sem troca de startedAt): recarga não pode descartar o pendente.
  runtime.setHealth({ online: false });
  runtime.setHealth({ online: true });
  await flush();
  assert.equal(provider.getState().retryableText, "Revise o código do login.", "botão de repetir continua");
  assert.equal(provider.getState().messages.length, 2, "a recarga mostra o que o runtime gravou");
  // A pessoa aperta Enter de novo com o mesmo texto: mesma chave, nenhuma duplicata.
  assert.equal(await provider.send("Revise o código do login."), true);
  const posts = runtime.requests.filter((r) => r.method === "POST" && r.path.endsWith("/messages"));
  assert.ok(posts.every((r) => r.headers["idempotency-key"] === key));
  await flush();
  assert.equal(runtime.engine().getState().tasks.length, 1, "um único plano no runtime");
  assert.equal(provider.getState().messages.length, 2);
  provider.stop();
});

test("M2: falha ao ler o plano depois de envio aceito não parece falha do envio", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  runtime.failOn(/\/tasks\/task_[^/]+$/, "network");
  assert.equal(await provider.send("Corrija o bug do login."), true, "envio aceito");
  assert.match(provider.getState().error ?? "", /Mensagem enviada/);
  assert.equal(provider.getState().retryableText, null, "nada a repetir");
  assert.equal(await provider.retry(), false);
  assert.equal(runtime.engine().getState().tasks.length, 1);
  provider.stop();
});

test("B1: plano ou tarefa de outra identidade é recusado", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  await provider.send("Corrija o bug do login.");
  await flush();
  const first = provider.getState().tasks[0]!;
  await provider.send("Escreva testes do login.");
  await flush();
  const second = provider.getState().tasks.find((t) => t.id !== first.id)!;
  // O runtime devolve o plano da PRIMEIRA tarefa quando o cliente pede o da segunda.
  const wrongPlan = runtime.engine().getState().plans[first.id];
  const before = provider.getState().plans[second.id];
  runtime.failOn(new RegExp(`/tasks/${second.id}/plan$`), { swap: wrongPlan });
  await provider.loadPlan(second.id);
  assert.match(provider.getState().error ?? "", /não corresponde ao pedido/);
  assert.equal(provider.getState().plans[second.id], before, "plano exibido não muda");
  provider.stop();
});

test("B2: task.updated antigo não faz a tarefa regredir de versão", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  await provider.send("Corrija o bug do login.");
  await flush();
  const planned = provider.getState().tasks[0]!;
  await provider.cancel(planned.id);
  await flush();
  assert.equal(provider.getState().tasks[0]!.state, "cancelled");
  runtime.emit("task.updated", { schemaVersion: "1.0", conversationId: planned.conversationId, change: "created", task: planned });
  await flush();
  assert.equal(provider.getState().tasks[0]!.state, "cancelled", "versão 1 atrasada é ignorada");
  provider.stop();
});

test("B3: erro ao carregar uma conversa que já foi trocada não contamina a atual", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation("A");
  const a = provider.getState().activeConversationId!;
  await provider.createConversation("B");
  const b = provider.getState().activeConversationId!;
  runtime.failOn(new RegExp(`${a}/messages`), "network");
  const loadingA = provider.selectConversation(a);
  const loadingB = provider.selectConversation(b);
  await Promise.all([loadingA, loadingB]);
  assert.equal(provider.getState().activeConversationId, b);
  assert.equal(provider.getState().error, null);
  provider.stop();
});

test("N1: 500 do proxy sem código (conexão caiu depois da gravação) mantém o envio pendente; repetir não duplica", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  runtime.failOn(/\/messages$/, "proxy-500-after-commit");
  assert.equal(await provider.send("Revise o código do login."), false);
  assert.equal(provider.getState().retryableText, "Revise o código do login.", "pendente mantido");
  assert.equal(await provider.send("Revise o código do login."), true, "mesma chave devolve a resposta gravada");
  await flush();
  assert.equal(runtime.engine().getState().tasks.length, 1, "um único plano");
  // Recusa com código do runtime continua descartando o pendente.
  runtime.failNext({ status: 400, error: "invalid-body" });
  assert.equal(await provider.send("Outro pedido."), false);
  assert.equal(provider.getState().retryableText, null);
  provider.stop();
});

test("N2: envio pendente mais velho que a validade da chave não é repetido; pede para conferir o histórico", async () => {
  let clock = 1_000_000;
  const { runtime, provider } = makeLocal(() => clock);
  provider.start();
  await flush();
  await provider.createConversation();
  runtime.failOn(/\/messages$/, "network");
  assert.equal(await provider.send("Revise o código do login."), false);
  const postsBefore = runtime.requests.filter((r) => r.method === "POST").length;
  clock += 14 * 60 * 1000 + 1;
  assert.equal(await provider.retry(), false);
  assert.match(provider.getState().error ?? "", /pode ter sido gravado/);
  assert.equal(provider.getState().retryableText, null);
  assert.equal(runtime.requests.filter((r) => r.method === "POST").length, postsBefore, "nada reenviado");
  provider.stop();
});

test("N3/N4: falha ao ler o PLANO após envio aceito: texto de envio aceito, nada \"carregando\" para sempre", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  runtime.failOn(/\/plan$/, "network");
  assert.equal(await provider.send("Corrija o bug do login."), true);
  await flush();
  const state = provider.getState();
  assert.match(state.error ?? "", /Mensagem enviada/);
  assert.equal(state.tasks.length, 1, "a tarefa aparece na lista (com \"Carregar plano\")");
  assert.deepEqual(state.plansLoading, [], "nenhum plano fica \"carregando\"");
  await provider.loadPlan(state.tasks[0]!.id);
  assert.ok(provider.getState().plans[state.tasks[0]!.id]);
  assert.deepEqual(provider.getState().plansLoading, []);
  provider.stop();
});

test("N5: repetir não faz nada com o chat indisponível", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  runtime.failOn(/\/messages$/, "network");
  await provider.send("Revise o código do login.");
  runtime.setHealth({ online: false });
  const before = runtime.requests.length;
  assert.equal(await provider.retry(), false);
  assert.equal(runtime.requests.length, before);
  provider.stop();
});

test("N8: no DEMO, trocar de conversa limpa o erro", async () => {
  const demo = new DemoChatProvider({ uuid });
  await demo.createConversation();
  const a = demo.getState().activeConversationId!;
  await demo.createConversation();
  await demo.send("");
  assert.ok(demo.getState().error);
  await demo.selectConversation(a);
  assert.equal(demo.getState().error, null);
});

test("N3: falha em \"Carregar plano\" não deixa o cartão \"carregando\" para sempre", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  await provider.send("Corrija o bug do login.");
  await flush();
  const taskId = provider.getState().tasks[0]!.id;
  runtime.failOn(/\/plan$/, "network");
  await provider.loadPlan(taskId);
  assert.deepEqual(provider.getState().plansLoading, []);
  assert.ok(provider.getState().error);
  provider.stop();
});

test("3ª revisão M1: envio sem confirmação em A sobrevive a envio aceito em B; voltar e repetir não duplica", async () => {
  const { runtime, provider } = makeLocal();
  provider.start();
  await flush();
  await provider.createConversation();
  const a = provider.getState().activeConversationId!;
  runtime.failOn(/\/messages$/, "proxy-500-after-commit");
  assert.equal(await provider.send("Corrija o bug do login."), false);
  assert.equal(provider.getState().error, UNCONFIRMED_SEND, "texto diz que pode ter sido gravado");
  await provider.createConversation();
  assert.equal(await provider.send("Revise o código."), true);
  await flush();
  await provider.selectConversation(a);
  await flush();
  assert.equal(provider.getState().retryableText, "Corrija o bug do login.", "pendente de A preservado");
  assert.equal(await provider.send("Corrija o bug do login."), true);
  await flush();
  const tasksInA = runtime.engine().getState().tasks.filter((t: { conversationId: string }) => t.conversationId === a);
  assert.equal(tasksInA.length, 1, "um único plano em A");
  provider.stop();
});
