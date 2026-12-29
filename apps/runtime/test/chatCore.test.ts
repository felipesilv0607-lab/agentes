/**
 * Núcleo do chat sem HTTP (ADR 0003 rev. 6, passo 5 da seção 15.1): Unit of
 * Work (falha por etapa, restauração, falha fechada, notificação só após a
 * publicação), isolamento entre conversas, cancelamento da seção 9.2,
 * idempotência, capacidade, rate limiting e ausência de texto nos eventos.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseChatMessageEvent, parsePlanDto, parseSendMessageResult, parseTaskDto, parseTaskUpdatedEvent } from "../../../packages/contracts/src/chat.ts";
import { validateEventEnvelope } from "../../../packages/contracts/src/index.ts";
import { createOrchestrator } from "../../../packages/orchestrator/src/index.ts";
import { loadRuntimeCatalog } from "../src/catalog.ts";
import { createChatService } from "../src/chat/chatService.ts";
import type { ChatEvent } from "../src/chat/chatService.ts";
import { createConversationStore, MAX_CONVERSATIONS, MAX_MESSAGES_PER_CONVERSATION, MAX_TEXT_BYTES_TOTAL } from "../src/chat/conversationStore.ts";
import type { ConversationStore } from "../src/chat/conversationStore.ts";
import { createIdempotencyStore, IDEMPOTENCY_CLOCK_SKEW_MS, IDEMPOTENCY_TTL_MS, MAX_IDEMPOTENCY_ENTRIES } from "../src/chat/idempotency.ts";
import type { IdempotencyStore } from "../src/chat/idempotency.ts";
import { createRateLimiter, RATE_LIMITS, WRITE_CEILING_PER_MINUTE } from "../src/chat/rateLimit.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createInMemoryEventStore } from "../src/events/eventStore.ts";
import type { EventStore } from "../src/events/eventStore.ts";
import type { Orchestrator } from "../../../packages/orchestrator/src/index.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";
import { ChatError, createUnitOfWork } from "../src/storage/unitOfWork.ts";
import type { StagedChange } from "../src/storage/unitOfWork.ts";
import { assertTransition, PLANNING_SOURCE } from "../src/tasks/taskManager.ts";
import { createPlanRepository } from "../src/tasks/planRepository.ts";

const catalog = loadRuntimeCatalog(DEFAULT_REPO_ROOT);
const AGENTS = catalog.ids;
const E1 = "Implemente, mas não altere os testes.";
const E7 = "Adicione validação de e-mail no cadastro.";
const key = (n: number): string => `00000000-0000-4000-9000-${n.toString(16).padStart(12, "0")}`;

function makeCore(
  options: {
    maxEvents?: number;
    planningReserve?: number;
    wrapConversations?: (store: ConversationStore) => ConversationStore;
    wrapIdempotency?: (store: IdempotencyStore) => IdempotencyStore;
    wrapEvents?: (store: EventStore) => EventStore;
    wrapOrchestrator?: (orchestrator: Orchestrator) => Orchestrator;
  } = {},
) {
  let counter = 0;
  let clock = Date.UTC(2026, 11, 14, 12, 0, 0);
  const diagnostics: string[] = [];
  const baseEvents = createInMemoryEventStore({ maxEvents: options.maxEvents ?? 10_000, planningReserve: options.planningReserve ?? options.maxEvents ?? 10_000, now: () => new Date(clock) });
  const eventStore = options.wrapEvents ? options.wrapEvents(baseEvents) : baseEvents;
  const baseOrchestrator = createOrchestrator(catalog.agents);
  const baseConversations = createConversationStore();
  const conversations = options.wrapConversations ? options.wrapConversations(baseConversations) : baseConversations;
  const plans = createPlanRepository();
  const baseIdempotency = createIdempotencyStore();
  const idempotency = options.wrapIdempotency ? options.wrapIdempotency(baseIdempotency) : baseIdempotency;
  const unitOfWork = createUnitOfWork({ writeDiagnostic: (line) => diagnostics.push(line) });
  const service = createChatService({
    eventStore,
    conversations,
    plans,
    idempotency,
    unitOfWork,
    orchestrator: options.wrapOrchestrator ? options.wrapOrchestrator(baseOrchestrator) : baseOrchestrator,
    permissions: createPermissionEngine(catalog.agents, { isolationEnabled: false }),
    knownAgentIds: AGENTS,
    now: () => new Date(clock),
    uuid: () => {
      counter += 1;
      return `00000000-0000-4000-8000-${counter.toString(16).padStart(12, "0")}`;
    },
    writeDiagnostic: (line) => diagnostics.push(line),
  });
  const events: ChatEvent[] = [];
  service.subscribe((event) => events.push(event));
  const stored: unknown[] = [];
  eventStore.subscribe((entry) => stored.push(entry));
  return {
    service,
    eventStore,
    conversations: baseConversations,
    plans,
    idempotency: baseIdempotency,
    unitOfWork,
    diagnostics,
    events,
    stored,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const expectChatError = (fn: () => unknown, code: string, status: number): void => {
  assert.throws(fn, (error: unknown) => error instanceof ChatError && error.code === code && error.status === status);
};

function snapshot(core: ReturnType<typeof makeCore>) {
  return {
    events: core.eventStore.size(),
    eventRev: core.eventStore.rev(),
    conversations: core.conversations.list(),
    messages: core.conversations.list().map((c) => core.conversations.messages(c.id)),
    idempotency: core.idempotency.size(),
    plansRev: core.plans.rev(),
    notifications: core.events.length,
    storedNotifications: core.stored.length,
  };
}

describe("núcleo do chat: criação de plano", () => {
  it("E1 gera plano, 1 + 2 × passos eventos de planejamento e mensagens com seq consecutivas", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const result = core.service.sendMessage(conversation.id, { text: E1 }, key(2));
    parseSendMessageResult(result);
    assert.equal(result.outcome, "plan");
    assert.deepEqual([result.userMessage.seq, result.reply.seq], [1, 2]);
    assert.equal(result.userMessage.text, E1);

    const plan = core.service.getPlan(conversation.id, result.taskId!);
    parsePlanDto(plan, AGENTS);
    assert.deepEqual(plan.steps.map((s) => s.agentId), ["developer", "code-reviewer"]);
    for (const step of plan.steps) {
      assert.equal(step.permissionPreview.executable, false);
      assert.equal(step.permissionPreview.engineRule, step.permissionPreview.action === "read" ? null : "isolation-unavailable");
    }

    const events = core.eventStore.list({ limit: 500 }).map((s) => s.event);
    assert.equal(events.length, 1 + 2 * plan.steps.length);
    for (const event of events) {
      validateEventEnvelope(event);
      assert.equal(event.source, PLANNING_SOURCE);
      assert.equal(event.actor_agent_id, undefined);
      assert.equal(event.root_task_id, result.taskId);
    }
    assert.equal(events[0]!.payload.title_ref, `agentes://conversations/${conversation.id}/messages/${result.userMessage.id}`);
    assert.deepEqual(events.filter((e) => e.event_type === "assignment").map((e) => e.payload.state), ["proposed", "proposed"]);

    const task = core.service.getTask(conversation.id, result.taskId!);
    parseTaskDto(task, AGENTS as string[]);
    assert.deepEqual([task.state, task.version, task.stepCount], ["planned", 1, 2]);
    assert.equal(core.service.getConversation(conversation.id).lastTaskId, result.taskId);
  });

  it("plano no limite (E7): 5 passos e 11 eventos", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const result = core.service.sendMessage(conversation.id, { text: E7 }, key(2));
    assert.equal(core.service.getTask(conversation.id, result.taskId!).stepCount, 5);
    assert.equal(core.eventStore.size(), 11);
  });

  it("clarification e forbidden gravam só as duas mensagens: sem tarefa, sem eventos", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({ title: "Pedidos" }, key(1));
    const clarification = core.service.sendMessage(conversation.id, { text: "Não altere os testes." }, key(2));
    const forbidden = core.service.sendMessage(conversation.id, { text: "Faça o deploy da versão." }, key(3));
    assert.deepEqual([clarification.outcome, clarification.reason, clarification.taskId], ["clarification", "no-intent", null]);
    assert.deepEqual([forbidden.outcome, forbidden.reason, forbidden.taskId], ["forbidden", "publish-forbidden", null]);
    assert.equal(core.eventStore.size(), 0);
    assert.deepEqual(core.service.listTasks(conversation.id), []);
    assert.deepEqual(core.service.listMessages(conversation.id).map((m) => [m.seq, m.author]), [[1, "user"], [2, "orchestrator"], [3, "user"], [4, "orchestrator"]]);
  });

  it("notificação só depois da publicação integral: assinantes já veem todos os armazenamentos", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const seen: unknown[] = [];
    core.service.subscribe((event) => seen.push([event.name, core.eventStore.size(), core.conversations.messages(conversation.id).length, core.idempotency.size()]));
    core.eventStore.subscribe(() => seen.push(["stored", core.conversations.messages(conversation.id).length, core.idempotency.size()]));
    core.service.sendMessage(conversation.id, { text: E1 }, key(2));
    assert.deepEqual(seen.slice(0, 5), Array(5).fill(["stored", 2, 2]));
    assert.deepEqual(seen.slice(5), [["chat.message", 5, 2, 2], ["chat.message", 5, 2, 2], ["task.updated", 5, 2, 2]]);
    for (const event of core.events.slice(-3)) {
      if (event.name === "chat.message") parseChatMessageEvent(event.data);
      else parseTaskUpdatedEvent(event.data, AGENTS as string[]);
    }
  });

  it("o texto das conversas nunca chega ao Event Store", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({ title: "titulo-canario-91" }, key(1));
    core.service.sendMessage(conversation.id, { text: `${E7} canario-texto-77` }, key(2));
    core.service.sendMessage(conversation.id, { text: "Implemente o filtro canario-texto-77." }, key(3));
    const all = JSON.stringify(core.eventStore.list({ limit: 500 }));
    assert.ok(core.eventStore.size() > 0);
    assert.ok(!all.includes("canario"));
    assert.ok(!all.includes("titulo"));
  });

  it("corpo inválido → invalid-body, sem efeitos e sem eco do texto", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const before = snapshot(core);
    for (const body of [{}, { text: "" }, { text: "a‮b" }, { text: "x", extra: 1 }, { text: "a".repeat(4001) }, null, []]) {
      expectChatError(() => core.service.sendMessage(conversation.id, body, key(2)), "invalid-body", 400);
    }
    expectChatError(() => core.service.createConversation({ title: "" }, key(3)), "invalid-body", 400);
    expectChatError(() => core.service.cancelTask(conversation.id, "task_x", 1, { a: 1 }, key(4)), "invalid-body", 400);
    assert.deepEqual(snapshot(core), before);
  });
});

describe("núcleo do chat: revisão Q4", () => {
  it("chave de idempotência e If-Match inválidos → invalid-header no próprio núcleo, sem efeitos", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const result = core.service.sendMessage(conversation.id, { text: E1 }, key(2));
    const before = snapshot(core);
    for (const bad of ["", "x", key(3).toUpperCase().replace("4000", "1000"), `${key(3)}\u0000`]) {
      expectChatError(() => core.service.sendMessage(conversation.id, { text: E1 }, bad), "invalid-header", 400);
      expectChatError(() => core.service.createConversation({}, bad), "invalid-header", 400);
    }
    for (const ifMatch of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expectChatError(() => core.service.cancelTask(conversation.id, result.taskId!, ifMatch, {}, key(4)), "invalid-header", 400);
    }
    assert.deepEqual(snapshot(core), before);
  });

  it("tarefas no mesmo segundo seguem a ordem do contrato (createdAt e id decrescentes), mesmo inseridas fora de ordem", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const template = core.plans; // repositório real
    const at = "2026-12-14T12:00:00Z";
    const record = (n: number, createdAt = at) => ({
      id: `task_00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
      conversationId: conversation.id,
      state: "planned" as const,
      version: 1,
      createdAt,
      endedAt: null,
      titleRef: "agentes://x",
      children: [],
      assignments: [],
      plan: { steps: [] } as unknown as import("../../../packages/contracts/src/chat.ts").PlanDto,
    });
    for (const [n, when] of [[0x009, at], [0x001, at], [0x005, "2026-12-14T11:59:59Z"], [0x003, at]] as const) template.stagePut(record(n, when)).publish();
    assert.deepEqual(template.list(conversation.id).map((t) => t.id.slice(-3)), ["009", "003", "001", "005"]);
  });

  it("Unit of Work: armazenamento cuja publicação falhou não é restaurado", () => {
    const uow = createUnitOfWork({ writeDiagnostic: () => {} });
    const calls: string[] = [];
    const ok = (store: StagedChange["store"]): StagedChange => ({ store, rev: 0, currentRev: () => 0, publish: () => calls.push(`p:${store}`), restore: () => calls.push(`r:${store}`) });
    const failing: StagedChange = { store: "conversations", rev: 0, currentRev: () => 0, publish: () => { throw new Error("x"); }, restore: () => calls.push("r:conversations") };
    expectChatError(() => uow.commit([ok("events"), ok("plans"), failing, ok("idempotency")], () => {}, () => calls.push("notify")), "storage-inconsistent", 503);
    assert.deepEqual(calls, ["p:events", "p:plans", "r:plans", "r:events"]);
    assert.equal(uow.failClosedReason(), null);
  });
});

describe("núcleo do chat: isolamento entre conversas (seção 6.3)", () => {
  it("conversa inexistente e tarefa de outra conversa respondem como inexistentes", () => {
    const core = makeCore();
    const a = core.service.createConversation({}, key(1));
    const b = core.service.createConversation({}, key(2));
    const result = core.service.sendMessage(a.id, { text: E1 }, key(3));
    const ghost = "conv_00000000-0000-4000-8000-0000000fffff";
    expectChatError(() => core.service.sendMessage(ghost, { text: E1 }, key(4)), "conversation-not-found", 404);
    expectChatError(() => core.service.listMessages(ghost), "conversation-not-found", 404);
    expectChatError(() => core.service.getTask(b.id, result.taskId!), "task-not-found", 404);
    expectChatError(() => core.service.getPlan(b.id, result.taskId!), "task-not-found", 404);
    expectChatError(() => core.service.cancelTask(b.id, result.taskId!, 1, {}, key(5)), "task-not-found", 404);
    assert.deepEqual(core.service.listMessages(b.id), []);
    assert.deepEqual(core.service.listTasks(b.id), []);
    assert.equal(core.conversations.message(b.id, result.userMessage.id), null);
    assert.equal(core.service.listConversations().length, 2);
  });
});

describe("núcleo do chat: idempotência (seção 5.4)", () => {
  it("mesma chave e mesmo corpo → mesma resposta, sem efeitos nem notificações; corpo diferente → 422", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    assert.deepEqual(core.service.createConversation({}, key(1)), conversation);
    const first = core.service.sendMessage(conversation.id, { text: E1 }, key(2));
    const before = snapshot(core);
    assert.deepEqual(core.service.sendMessage(conversation.id, { text: E1 }, key(2)), first);
    assert.deepEqual(snapshot(core), before);
    expectChatError(() => core.service.sendMessage(conversation.id, { text: E7 }, key(2)), "idempotency-key-reused", 422);
    assert.deepEqual(snapshot(core), before);
  });

  it("a chave vale por rota: a mesma chave em outra conversa é outra requisição", () => {
    const core = makeCore();
    const a = core.service.createConversation({}, key(1));
    const b = core.service.createConversation({}, key(2));
    core.service.sendMessage(a.id, { text: E1 }, key(9));
    const other = core.service.sendMessage(b.id, { text: E1 }, key(9));
    assert.equal(other.userMessage.conversationId, b.id);
    assert.equal(core.eventStore.size(), 10);
  });

  it("após 15 minutos a chave é tratada como nova e as entradas expiradas são removidas no estágio", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    core.service.sendMessage(conversation.id, { text: "Olá." }, key(2));
    assert.equal(core.idempotency.size(), 2);
    core.advance(IDEMPOTENCY_TTL_MS);
    const again = core.service.sendMessage(conversation.id, { text: "Olá." }, key(2));
    assert.deepEqual([again.userMessage.seq, core.idempotency.size()], [3, 1]);
  });

  it("capacidade: 1 001 chaves válidas → idempotency-capacity-exceeded; invariante 60 × 15 ≤ 1 000", () => {
    assert.ok(WRITE_CEILING_PER_MINUTE * (IDEMPOTENCY_TTL_MS / 60_000) <= MAX_IDEMPOTENCY_ENTRIES);
    const store = createIdempotencyStore();
    for (let i = 0; i < MAX_IDEMPOTENCY_ENTRIES; i += 1) store.stagePut("r", key(i), "h", {}, 0).publish();
    expectChatError(() => store.stagePut("r", key(5000), "h", {}, 1), "idempotency-capacity-exceeded", 503);
    assert.equal(store.size(), MAX_IDEMPOTENCY_ENTRIES);
  });
});

describe("núcleo do chat: cancelamento (seção 9.2)", () => {
  it("If-Match divergente → 412; correto → um lote com raiz, filhas e atribuições canceladas com o mesmo ended_at", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const result = core.service.sendMessage(conversation.id, { text: E1 }, key(2));
    expectChatError(() => core.service.cancelTask(conversation.id, result.taskId!, 2, {}, key(3)), "version-mismatch", 412);
    assert.equal(core.eventStore.size(), 5);
    core.advance(1000);
    const cancelled = core.service.cancelTask(conversation.id, result.taskId!, 1, {}, key(4));
    parseTaskDto(cancelled, AGENTS as string[]);
    assert.deepEqual([cancelled.state, cancelled.version], ["cancelled", 2]);
    const batch = core.eventStore.list({ after: 5, limit: 500 }).map((s) => s.event);
    assert.equal(batch.length, 5);
    assert.ok(batch.every((e) => e.payload.state === "cancelled" && e.payload.ended_at === cancelled.endedAt));
    assert.deepEqual(core.events.at(-1)!.name, "task.updated");
    parseTaskUpdatedEvent(core.events.at(-1)!.data, AGENTS as string[]);
  });

  it("cancelamento repetido com chave nova → 200 com a tarefa atual, sem eventos; If-Match não é comparado", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const result = core.service.sendMessage(conversation.id, { text: E1 }, key(2));
    const cancelled = core.service.cancelTask(conversation.id, result.taskId!, 1, {}, key(3));
    const size = core.eventStore.size();
    assert.deepEqual(core.service.cancelTask(conversation.id, result.taskId!, 99, {}, key(4)), cancelled);
    assert.deepEqual(core.service.cancelTask(conversation.id, result.taskId!, 1, {}, key(3)), cancelled);
    assert.equal(core.eventStore.size(), size);
    expectChatError(() => core.service.cancelTask(conversation.id, result.taskId!, 2, {}, key(3)), "idempotency-key-reused", 422);
  });

  it("a tabela da 5A só permite planned → cancelled", () => {
    assertTransition("planned", "cancelled");
    for (const [from, to] of [["planned", "queued"], ["planned", "running"], ["cancelled", "cancelled"], ["cancelled", "planned"], ["queued", "running"]] as const) {
      expectChatError(() => assertTransition(from, to), "invalid-transition", 409);
    }
  });
});

describe("núcleo do chat: atomicidade por etapa (seção 4.2)", () => {
  it("capacidade do Event Store: 503 event-capacity-exceeded e nada gravado", () => {
    const core = makeCore({ maxEvents: 4 });
    const conversation = core.service.createConversation({}, key(1));
    const before = snapshot(core);
    expectChatError(() => core.service.sendMessage(conversation.id, { text: E1 }, key(2)), "event-capacity-exceeded", 503);
    assert.deepEqual(snapshot(core), before);
  });

  it("capacidade de mensagens: a mensagem 501 é recusada sem gravar nada", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    for (let i = 0; i < MAX_MESSAGES_PER_CONVERSATION / 2; i += 1) core.service.sendMessage(conversation.id, { text: `Olá ${i}.` }, key(100 + i));
    const before = snapshot(core);
    expectChatError(() => core.service.sendMessage(conversation.id, { text: E1 }, key(99)), "message-capacity-exceeded", 503);
    assert.deepEqual(snapshot(core), before);
  });

  it("orçamento de texto de 2 MiB: o envio que o excederia é recusado sem gravar nada", () => {
    const core = makeCore();
    const conversation = core.service.createConversation({}, key(1));
    const big = "\u{1F600}".repeat(4000);
    let sent = 0;
    for (;;) {
      const before = snapshot(core);
      try {
        core.service.sendMessage(conversation.id, { text: big }, key(1000 + sent));
        sent += 1;
      } catch (error) {
        assert.ok(error instanceof ChatError && error.code === "message-capacity-exceeded");
        assert.deepEqual(snapshot(core), before);
        break;
      }
    }
    assert.ok(sent > 100 && sent < 132, String(sent));
    assert.ok(core.conversations.usage().textBytes <= MAX_TEXT_BYTES_TOTAL);
  });

  it("capacidade de conversas: a conversa 51 é recusada", () => {
    const core = makeCore();
    for (let i = 0; i < MAX_CONVERSATIONS; i += 1) core.service.createConversation({}, key(i));
    expectChatError(() => core.service.createConversation({}, key(999)), "conversation-capacity-exceeded", 503);
    assert.equal(core.service.listConversations().length, MAX_CONVERSATIONS);
  });

  it("A6: plano ou lote gerado que viola o contrato → 500 generation-failed; nada gravado, sem falha fechada", () => {
    const brokenPlan = (orchestrator: Orchestrator): Orchestrator => ({
      ...orchestrator,
      route(text: string) {
        const result = orchestrator.route(text);
        if (result.plan) result.plan.steps[0]!.agentId = "agente-inexistente";
        return result;
      },
    });
    const rejectingEvents = (store: EventStore): EventStore => ({ ...store, stageBatch: () => ({ ok: false, code: "invalid-event", error: "x" }) });
    const conflictingEvents = (store: EventStore): EventStore => ({ ...store, stageBatch: () => ({ ok: false, code: "conflict", error: "x" }) });
    for (const [label, core, code, status, diagnostic] of [
      ["plano inválido", makeCore({ wrapOrchestrator: brokenPlan }), "generation-failed", 500, "agentes-runtime chat generation-failed: plan"],
      ["lote inválido", makeCore({ wrapEvents: rejectingEvents }), "generation-failed", 500, "agentes-runtime chat generation-failed: batch"],
      ["conflito de versão", makeCore({ wrapEvents: conflictingEvents }), "storage-inconsistent", 503, null],
    ] as const) {
      const conversation = core.service.createConversation({}, key(1));
      const before = { events: core.eventStore.size(), idempotency: core.idempotency.size(), notified: core.events.length };
      expectChatError(() => core.service.sendMessage(conversation.id, { text: E7 }, key(2)), code, status);
      assert.deepEqual({ events: core.eventStore.size(), idempotency: core.idempotency.size(), notified: core.events.length }, before, label);
      assert.equal(core.conversations.get(conversation.id)!.messageCount, 0, label);
      assert.equal(core.unitOfWork.failClosedReason(), null, label);
      // Diagnóstico fixo, sem texto do usuário; conflito não gera diagnóstico de geração.
      assert.deepEqual(core.diagnostics, diagnostic === null ? [] : [diagnostic], label);
      // Mensagem sem plano continua funcionando: o chat não ficou indisponível.
      assert.equal(core.service.sendMessage(conversation.id, { text: "Olá." }, key(3)).outcome, "clarification", label);
    }
  });

  it("falha na publicação de um armazenamento posterior → restauração completa, 503, sem notificação", () => {
    let fail = true;
    const core = makeCore({
      wrapConversations: (store) => ({
        ...store,
        stageAppend: (...args) => {
          const result = store.stageAppend(...args);
          const staged = result.staged;
          return {
            ...result,
            staged: { ...staged, store: staged.store, rev: staged.rev, currentRev: staged.currentRev, restore: staged.restore, publish: () => (fail ? (() => { throw new Error("falha simulada"); })() : staged.publish()) },
          };
        },
      }),
    });
    const conversation = core.service.createConversation({}, key(1));
    const before = snapshot(core);
    expectChatError(() => core.service.sendMessage(conversation.id, { text: E1 }, key(2)), "storage-inconsistent", 503);
    assert.deepEqual(snapshot(core), before);
    assert.equal(core.unitOfWork.failClosedReason(), null);
    fail = false;
    const result = core.service.sendMessage(conversation.id, { text: E1 }, key(2));
    assert.equal(result.outcome, "plan");
    assert.equal(core.eventStore.size(), 5);
  });

  it("restauração que falha → demais armazenamentos restaurados, falha fechada; stderr só com o código; tudo → 503", () => {
    const boom = (): never => {
      throw new Error("falha simulada");
    };
    let armed = false;
    const core = makeCore({
      wrapConversations: (store) => ({
        ...store,
        stageAppend: (...args) => {
          const result = store.stageAppend(...args);
          return { ...result, staged: { ...result.staged, store: "conversations" as const, rev: result.staged.rev, currentRev: result.staged.currentRev, publish: result.staged.publish, restore: boom } };
        },
      }),
      wrapIdempotency: (store) => ({
        ...store,
        stagePut: (...args) => {
          const staged = store.stagePut(...args);
          return armed ? { ...staged, store: "idempotency" as const, rev: staged.rev, currentRev: staged.currentRev, restore: staged.restore, publish: boom } : staged;
        },
      }),
    });
    const conversation = core.service.createConversation({}, key(1));
    armed = true;
    expectChatError(() => core.service.sendMessage(conversation.id, { text: `${E1} segredo-xyz` }, key(2)), "storage-inconsistent", 503);
    assert.equal(core.unitOfWork.failClosedReason(), "restore-failed");
    assert.deepEqual(core.diagnostics, ["agentes-runtime chat fail-closed: restore-failed"]);
    // A4: a falha de um restore não impede os demais (Event Store e planos voltam ao estado anterior).
    assert.deepEqual([core.eventStore.size(), core.eventStore.rev(), core.plans.rev()], [0, 0, 0]);
    assert.equal(core.stored.length, 0);
    const all: Array<() => unknown> = [
      () => core.service.listConversations(),
      () => core.service.createConversation({}, key(3)),
      () => core.service.getConversation(conversation.id),
      () => core.service.listMessages(conversation.id),
      () => core.service.listTasks(conversation.id),
      () => core.service.getTask(conversation.id, "task_x"),
      () => core.service.getPlan(conversation.id, "task_x"),
      () => core.service.sendMessage(conversation.id, { text: E1 }, key(4)),
      () => core.service.cancelTask(conversation.id, "task_x", 1, {}, key(5)),
    ];
    for (const call of all) expectChatError(call, "storage-inconsistent", 503);
    assert.ok(!core.diagnostics.join("").includes("segredo"));
  });

  it("Unit of Work: rev divergente → 409 concurrent-change; validação cruzada recusa sem publicar; assinante com erro não desfaz", () => {
    const uow = createUnitOfWork({ writeDiagnostic: () => {} });
    let published = 0;
    const change = (rev: number, current: number): StagedChange => ({ store: "plans", rev, currentRev: () => current, publish: () => (published += 1), restore: () => {} });
    expectChatError(() => uow.commit([change(1, 2)], () => {}, () => {}), "concurrent-change", 409);
    assert.throws(() => uow.commit([change(1, 1)], () => {
      throw new ChatError("storage-inconsistent", 503);
    }, () => {}), ChatError);
    assert.equal(published, 0);
    uow.commit([change(1, 1)], () => {}, () => {
      throw new Error("assinante");
    });
    assert.equal(published, 1);
    expectChatError(() => uow.commit([change(1, 1), change(1, 1)], () => {}, () => {}), "storage-inconsistent", 503);
  });
});

describe("Event Store: caminho estagiado", () => {
  const taskEvent = (id: string, version: number, state = "planned") => ({
    event_id: `${id}-v${version}`,
    source: PLANNING_SOURCE,
    event_type: "task",
    schema_version: "1.0",
    occurred_at: "2026-12-14T12:00:00Z",
    task_id: id,
    root_task_id: id,
    aggregate: { type: "task", id, version },
    payload: { state, created_at: "2026-12-14T12:00:00Z" },
  });

  it("estágio sem efeito visível; publish acrescenta; restore volta inclusive o tracker; notifica só lote publicado", () => {
    const store = createInMemoryEventStore({ maxEvents: 100, planningReserve: 100 });
    const seen: number[] = [];
    store.subscribe((entry) => seen.push(entry.sequence));
    const staged = store.stageBatch([taskEvent("a", 1), taskEvent("b", 1)]);
    assert.ok(staged.ok);
    assert.deepEqual([store.size(), store.rev(), store.list().length], [0, 0, 0]);
    store.notifyPublished(staged.staged);
    assert.deepEqual(seen, []);
    staged.staged.publish();
    assert.deepEqual([store.size(), store.rev()], [2, 1]);
    staged.staged.restore();
    assert.deepEqual([store.size(), store.rev()], [0, 0]);
    // Tracker restaurado: os mesmos eventos voltam a ser aceitos como novos.
    const again = store.stageBatch([taskEvent("a", 1), taskEvent("b", 1)]);
    assert.ok(again.ok);
    again.staged.publish();
    store.notifyPublished(again.staged);
    assert.deepEqual(seen, [1, 2]);
    assert.equal(store.append(taskEvent("a", 1)).ok, true);
    assert.equal(store.rev(), 1, "duplicata não muda rev");
  });

  it("lote com duplicata, versão fora de ordem, evento inválido ou acima da capacidade é recusado sem efeito", () => {
    const store = createInMemoryEventStore({ maxEvents: 3, planningReserve: 2 });
    store.append(taskEvent("a", 1));
    const rev = store.rev();
    // A6: contrato violado → `invalid-event` (erro de quem gerou); não encaixa no estado publicado → `conflict`.
    const cases: [unknown[], string][] = [
      [[taskEvent("a", 1)], "conflict"],
      [[taskEvent("c", 2)], "conflict"],
      [[{ ...taskEvent("a", 1), event_id: "outro-a1" }], "conflict"],
      [[{ ...taskEvent("a", 1), payload: { state: "cancelled", created_at: "2026-12-14T12:00:00Z" } }], "conflict"],
      [[taskEvent("x", 1), taskEvent("x", 1)], "invalid-event"],
      [[taskEvent("y", 1), taskEvent("y", 3)], "invalid-event"],
      [[taskEvent("w", 1), { ...taskEvent("w", 1), event_id: "w-v1-bis" }], "invalid-event"],
      [[{ ...taskEvent("d", 1), source: "" }], "invalid-event"],
      [[], "invalid-event"],
    ];
    for (const [batch, code] of cases) {
      const result = store.stageBatch(batch);
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.code, code);
    }
    const full = store.stageBatch([taskEvent("e", 1), taskEvent("f", 1), taskEvent("g", 1)]);
    assert.deepEqual(full.ok ? null : full.code, "event-capacity-exceeded");
    assert.deepEqual([store.size(), store.rev()], [1, rev]);
  });

  it("publicação recusada se o store mudou desde o estágio (append entre estágio e publicação)", () => {
    const store = createInMemoryEventStore({ maxEvents: 10, planningReserve: 5 });
    const staged = store.stageBatch([taskEvent("a", 1)]);
    assert.ok(staged.ok);
    store.append(taskEvent("z", 1));
    assert.notEqual(staged.staged.currentRev(), staged.staged.rev);
    assert.throws(() => staged.staged.publish());
    assert.equal(store.size(), 1);
  });
});

describe("rate limiting (seção 5.4)", () => {
  it("mensagens: rajada 5, depois 10/min com Retry-After; teto de escrita 60/min; relógio para trás não recarrega", () => {
    const limiter = createRateLimiter();
    for (let i = 0; i < 5; i += 1) assert.deepEqual(limiter.take("message", 0), { ok: true });
    assert.deepEqual(limiter.take("message", 0), { ok: false, retryAfterSeconds: 6 });
    assert.deepEqual(limiter.take("message", -60_000), { ok: false, retryAfterSeconds: 6 });
    assert.deepEqual(limiter.take("message", 6_000), { ok: true });

    const ceiling = createRateLimiter();
    let granted = 0;
    for (let i = 0; i < 100; i += 1) {
      if (ceiling.take("cancel", 0).ok) granted += 1;
      if (ceiling.take("conversation", 0).ok) granted += 1;
    }
    assert.equal(granted, 50, "30 cancelamentos + 20 conversas");
    for (let i = 0; i < 20; i += 1) if (ceiling.take("message", 60_000 * 10).ok) granted += 1;
    assert.equal(granted, 55);

    // Com os números da seção 5.4 o teto nunca é o limite efetivo (rajadas 55 ≤ 60; taxas ~40,3/min ≤ 60/min):
    // ele é defesa em profundidade e entra no invariante da idempotência. Testado com teto reduzido.
    const bursts = RATE_LIMITS.message.capacity + RATE_LIMITS.conversation.capacity + RATE_LIMITS.cancel.capacity;
    const perMinute = (RATE_LIMITS.message.perMs + RATE_LIMITS.conversation.perMs + RATE_LIMITS.cancel.perMs) * 60_000;
    assert.ok(bursts <= RATE_LIMITS.write.capacity && perMinute <= WRITE_CEILING_PER_MINUTE);
    const small = createRateLimiter({ ...RATE_LIMITS, write: { capacity: 3, perMs: 3 / 60_000 } });
    assert.deepEqual([small.take("cancel", 0).ok, small.take("message", 0).ok, small.take("conversation", 0).ok], [true, true, true]);
    assert.deepEqual(small.take("cancel", 0), { ok: false, retryAfterSeconds: 20 });

    const conversations = createRateLimiter();
    for (let i = 0; i < 20; i += 1) assert.equal(conversations.take("conversation", 0).ok, true);
    assert.deepEqual(conversations.take("conversation", 0), { ok: false, retryAfterSeconds: 180 });
  });
});

describe("núcleo do chat: determinismo", () => {
  it("dois núcleos com o mesmo relógio e os mesmos IDs produzem os mesmos resultados", () => {
    const run = () => {
      const core = makeCore();
      const conversation = core.service.createConversation({}, key(1));
      return [E1, E7, "Corrija o bug do login.", "Faça o deploy."].map((text, i) => core.service.sendMessage(conversation.id, { text }, key(10 + i)));
    };
    assert.deepEqual(run(), run());
  });
});

it("B1: semente com validade além do TTL (relógio recuou) é aceita e LIMITADA a um TTL a partir de agora; além da tolerância, recusada", () => {
  const now = 1_000_000_000;
  const entry = { key: "POST /api/conversations\u000077777777-7777-4777-8777-777777777777", hash: "b".repeat(64), response: { ok: true }, expiresAt: now + IDEMPOTENCY_TTL_MS + 60 * 60 * 1000 };
  const store = createIdempotencyStore({ entries: [entry], nowMs: now });
  assert.equal(store.lookup("POST /api/conversations", "77777777-7777-4777-8777-777777777777", "b".repeat(64), now + IDEMPOTENCY_TTL_MS - 1).kind, "hit");
  assert.equal(store.lookup("POST /api/conversations", "77777777-7777-4777-8777-777777777777", "b".repeat(64), now + IDEMPOTENCY_TTL_MS).kind, "miss", "nunca além de um TTL a partir de agora");
  assert.throws(() => createIdempotencyStore({ entries: [{ ...entry, expiresAt: now + IDEMPOTENCY_TTL_MS + IDEMPOTENCY_CLOCK_SKEW_MS + 1 }], nowMs: now }), RangeError);
  assert.throws(() => createIdempotencyStore({ entries: [{ ...entry, expiresAt: Number.MAX_SAFE_INTEGER }], nowMs: now }), RangeError);
});
