/**
 * Núcleo do chat da 5A, sem HTTP (ADR 0003 rev. 6, seção 4.3, etapas 8 a 11):
 * schema do corpo, posse e isolamento, idempotência, regras da rota (roteamento
 * determinístico e plano; cancelamento da seção 9.2), estágio, validação
 * cruzada, publicação e notificação pela Unit of Work.
 *
 * Tudo aqui é síncrono (seção 4.2, condição 1). Nada é executado: a prévia de
 * permissões é sempre `executable: false`, nenhum agente muda de estado e as
 * únicas transições são criação → `planned` e `planned → cancelled`. O texto
 * das mensagens fica só no ConversationStore; os eventos levam `title_ref`.
 */

import { randomUUID } from "node:crypto";
import {
  CHAT_SCHEMA_VERSION,
  ORCHESTRATOR_ACTOR,
  PREVIEW_BLOCKED_BY,
  isConversationId,
  isIdempotencyKey,
  isTaskId,
  WRITE_STEP_KINDS,
  parseCancelTaskBody,
  parseCreateConversationBody,
  parsePlanDto,
  parseSendMessageBody,
} from "../../../../packages/contracts/src/chat.ts";
import type { ChatMessageEventDto, ConversationDto, MessageDto, PlanDto, SendMessageResultDto, TaskDto, TaskUpdatedEventDto } from "../../../../packages/contracts/src/chat.ts";
import { ContractError, validateTaskHierarchy } from "../../../../packages/contracts/src/index.ts";
import type { Orchestrator, PlanDraft } from "../../../../packages/orchestrator/src/index.ts";
import type { EventStore, StagedEventBatch } from "../events/eventStore.ts";
import type { PermissionEngine } from "../permissions/engine.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { StagedChange, UnitOfWork } from "../storage/unitOfWork.ts";
import { buildCancelBatch, buildPlannedBatch, titleRef } from "../tasks/taskManager.ts";
import { projectionIsConsistent, taskDto } from "../tasks/planRepository.ts";
import type { PlanRepository, TaskRecord } from "../tasks/planRepository.ts";
import type { ConversationStore } from "./conversationStore.ts";
import { requestHash } from "./idempotency.ts";
import type { IdempotencyStore } from "./idempotency.ts";

export type ChatEvent = { name: "chat.message"; data: ChatMessageEventDto } | { name: "task.updated"; data: TaskUpdatedEventDto };

export interface ChatServiceDeps {
  eventStore: EventStore;
  conversations: ConversationStore;
  plans: PlanRepository;
  idempotency: IdempotencyStore;
  unitOfWork: UnitOfWork;
  orchestrator: Orchestrator;
  permissions: PermissionEngine;
  knownAgentIds: readonly string[];
  now?: () => Date;
  uuid?: () => string;
  /** Diagnóstico fixo de erro de geração (nunca com conteúdo do usuário). Padrão: `process.stderr`. */
  writeDiagnostic?: (line: string) => void;
}

export interface ChatService {
  createConversation(body: unknown, idempotencyKey: string): ConversationDto;
  sendMessage(conversationId: string, body: unknown, idempotencyKey: string): SendMessageResultDto;
  cancelTask(conversationId: string, taskId: string, ifMatch: number, body: unknown, idempotencyKey: string): TaskDto;
  getConversation(conversationId: string): ConversationDto;
  listConversations(): ConversationDto[];
  listMessages(conversationId: string): MessageDto[];
  listTasks(conversationId: string): TaskDto[];
  /** Tarefas raiz de todas as conversas (`GET /api/tasks`); cada item traz `conversationId`. */
  listAllTasks(): TaskDto[];
  getTask(conversationId: string, taskId: string): TaskDto;
  getPlan(conversationId: string, taskId: string): PlanDto;
  /** Assinantes dos eventos SSE de chat; chamados só na fase 4. */
  subscribe(listener: (event: ChatEvent) => void): () => void;
  /** Assinantes ativos (verificação de que streams encerrados não deixam assinante). */
  subscriberCount(): number;
}

/** Caminho genérico da prévia: o isolamento é avaliado antes do caminho (seção 8). */
const PREVIEW_PATH = "workspace";

export function createChatService(deps: ChatServiceDeps): ChatService {
  const now = deps.now ?? (() => new Date());
  const uuid = deps.uuid ?? randomUUID;
  const writeDiagnostic = deps.writeDiagnostic ?? ((line: string) => process.stderr.write(`${line}\n`));
  /** A6: 500 sem detalhes para o cliente; o operador recebe só a etapa que falhou. */
  const generationFailed = (stage: "plan" | "batch"): ChatError => {
    try {
      writeDiagnostic(`agentes-runtime chat generation-failed: ${stage}`);
    } catch {
      // O diagnóstico nunca muda a resposta.
    }
    return new ChatError("generation-failed", 500);
  };
  const listeners = new Set<(event: ChatEvent) => void>();
  const { conversations, plans, idempotency, unitOfWork, eventStore } = deps;

  const id = (kind: "conv" | "msg" | "task" | "step" | "asg"): string => `${kind}_${uuid()}`;
  /** Contrato de chat: UTC com precisão de segundos (`YYYY-MM-DDTHH:MM:SSZ`). */
  const stamp = (): string => now().toISOString().replace(/\.\d{3}Z$/, "Z");

  const parseBody = <T>(parse: () => T): T => {
    try {
      return parse();
    } catch (error) {
      if (error instanceof ContractError) throw new ChatError("invalid-body", 400);
      throw error;
    }
  };

  // Seção 6.3: ID fora do formato → 404 do tipo, sem busca com o valor bruto.
  const requireConversation = (conversationId: string): ConversationDto => {
    const conversation = isConversationId(conversationId) ? conversations.get(conversationId) : null;
    if (!conversation) throw new ChatError("conversation-not-found", 404);
    return conversation;
  };

  const requireTask = (conversationId: string, taskId: string): TaskRecord => {
    requireConversation(conversationId);
    const record = isTaskId(taskId) ? plans.get(conversationId, taskId) : null;
    if (!record) throw new ChatError("task-not-found", 404);
    if (!projectionIsConsistent(record)) {
      unitOfWork.failClosed("projection-invariant");
      throw new ChatError("storage-inconsistent", 503);
    }
    return record;
  };

  /** Invariante da projeção verificada a cada leitura de tarefa (seção 9.2). */
  const checkedTaskDto = (record: TaskRecord): TaskDto => {
    if (!projectionIsConsistent(record)) {
      unitOfWork.failClosed("projection-invariant");
      throw new ChatError("storage-inconsistent", 503);
    }
    return taskDto(record);
  };

  /** Idempotência (etapa 10): repetição com o mesmo hash devolve a resposta gravada, sem efeitos. */
  const replay = <T>(scope: string, key: string, hash: string): T | null => {
    // Defesa em profundidade: a rota (etapa 5) também valida; o núcleo não confia nela.
    if (!isIdempotencyKey(key)) throw new ChatError("invalid-header", 400);
    const found = idempotency.lookup(scope, key, hash, now().getTime());
    if (found.kind === "reused") throw new ChatError("idempotency-key-reused", 422);
    return found.kind === "hit" ? (found.response as T) : null;
  };

  const emit = (events: readonly ChatEvent[]): void => {
    for (const event of events) {
      for (const listener of listeners) {
        try {
          listener(structuredClone(event));
        } catch {
          // Um assinante com erro não interrompe os demais.
        }
      }
    }
  };

  const stageEvents = (events: readonly unknown[]): StagedEventBatch => {
    const staged = eventStore.stageBatch(events);
    if (staged.ok) return staged.staged;
    // A6: lote gerado que viola o contrato é erro de geração (500), não de armazenamento;
    // conflito com o estado publicado continua sendo inconsistência de armazenamento (503).
    if (staged.code === "event-capacity-exceeded") throw new ChatError("event-capacity-exceeded", 503);
    if (staged.code === "invalid-event") throw generationFailed("batch");
    throw new ChatError("storage-inconsistent", 503);
  };

  /** Plano com IDs e prévia (seção 8): escrita consulta o Permission Engine; leitura, nunca. */
  function materializePlan(draft: PlanDraft, rulesVersion: number, conversationId: string): PlanDto {
    const taskId = id("task");
    const stepIds = draft.steps.map(() => id("step"));
    const plan: PlanDto = {
      schemaVersion: CHAT_SCHEMA_VERSION,
      taskId,
      conversationId,
      rulesVersion,
      mode: draft.mode,
      intents: draft.intents,
      constraints: draft.constraints,
      excluded: draft.excluded,
      steps: draft.steps.map((step, index) => {
        const write = (WRITE_STEP_KINDS as readonly string[]).includes(step.kind);
        const engineRule = write ? deps.permissions.evaluate(step.agentId, { kind: "write", target: "isolated-workspace", path: PREVIEW_PATH }).rule : null;
        return {
          id: stepIds[index]!,
          taskId: id("task"),
          order: step.order,
          phase: step.phase,
          agentId: step.agentId,
          role: step.role,
          kind: step.kind,
          dependsOn: step.dependsOn.map((order) => stepIds[order - 1]!),
          justification: step.justification,
          permissionPreview: { previewOnly: true, executable: false, action: step.previewAction, engineRule, blockedBy: [...PREVIEW_BLOCKED_BY] },
          assignmentState: "proposed",
        };
      }),
      notices: draft.notices,
    };
    // Defesa em profundidade: o plano gravado sempre cumpre o contrato e a hierarquia.
    // Violação é erro de geração do próprio runtime (A6): 500 `generation-failed`, nada é
    // gravado e o chat não entra em falha fechada (nenhum armazenamento foi tocado).
    try {
      parsePlanDto(plan, deps.knownAgentIds);
      validateTaskHierarchy([{ task_id: taskId, root_task_id: taskId }, ...plan.steps.map((step) => ({ task_id: step.taskId, root_task_id: taskId, parent_task_id: taskId }))]);
    } catch {
      throw generationFailed("plan");
    }
    return plan;
  }

  return Object.freeze({
    createConversation(body: unknown, idempotencyKey: string): ConversationDto {
      unitOfWork.assertAvailable();
      const { title } = parseBody(() => parseCreateConversationBody(body));
      const scope = "POST /api/conversations";
      const hash = requestHash([title]);
      const previous = replay<ConversationDto>(scope, idempotencyKey, hash);
      if (previous) return previous;
      const at = stamp();
      const { staged, conversation } = conversations.stageCreate({ id: id("conv"), title, createdAt: at });
      const stagedKey = idempotency.stagePut(scope, idempotencyKey, hash, conversation, now().getTime());
      unitOfWork.commit([staged, stagedKey], () => {}, () => {});
      return conversation;
    },

    sendMessage(conversationId: string, body: unknown, idempotencyKey: string): SendMessageResultDto {
      unitOfWork.assertAvailable();
      const { text } = parseBody(() => parseSendMessageBody(body));
      requireConversation(conversationId);
      const scope = `POST /api/conversations/${conversationId}/messages`;
      const hash = requestHash([text]);
      const previous = replay<SendMessageResultDto>(scope, idempotencyKey, hash);
      if (previous) return previous;

      const routed = deps.orchestrator.route(text);
      const at = stamp();
      const userMessageId = id("msg");
      const changes: StagedChange[] = [];
      let plan: PlanDto | null = null;
      let record: TaskRecord | null = null;
      let eventBatch: StagedEventBatch | null = null;
      let eventCount = 0;
      if (routed.outcome === "plan" && routed.plan) {
        plan = materializePlan(routed.plan, routed.rulesVersion, conversationId);
        const batch = buildPlannedBatch({ plan, conversationId, messageId: userMessageId, at, eventId: uuid, assignmentId: () => id("asg") });
        eventCount = batch.events.length;
        record = batch.record;
        eventBatch = stageEvents(batch.events);
        changes.push(eventBatch, plans.stagePut(record));
      }
      const taskId = plan?.taskId ?? null;
      const appended = conversations.stageAppend(
        conversationId,
        [
          { id: userMessageId, author: "user", text, taskId },
          { id: id("msg"), author: "orchestrator", text: routed.reply, taskId },
        ],
        at,
      );
      const [userMessage, reply] = appended.messages as [MessageDto, MessageDto];
      const result: SendMessageResultDto = { schemaVersion: CHAT_SCHEMA_VERSION, userMessage, reply, taskId, outcome: routed.outcome, reason: routed.reason };
      changes.push(appended.staged, idempotency.stagePut(scope, idempotencyKey, hash, result, now().getTime()));

      unitOfWork.commit(
        changes,
        () => {
          // Fase 2: validação cruzada (seção 4.2).
          if (plan === null) return;
          const events = eventBatch!.entries.map((stored) => stored.event);
          const consistent =
            eventCount === 1 + 2 * plan.steps.length &&
            events.length === eventCount &&
            events.every((event) => event.root_task_id === plan.taskId) &&
            events[0]!.payload.title_ref === titleRef(conversationId, userMessage.id) &&
            userMessage.conversationId === conversationId &&
            plan.conversationId === conversationId &&
            record!.assignments.every((assignment) => plan.steps.some((step) => step.taskId === assignment.taskId && step.agentId === assignment.agentId));
          if (!consistent) throw new ChatError("storage-inconsistent", 503);
        },
        () => {
          if (eventBatch) eventStore.notifyPublished(eventBatch);
          const events: ChatEvent[] = [
            { name: "chat.message", data: { schemaVersion: CHAT_SCHEMA_VERSION, conversationId, message: userMessage } },
            { name: "chat.message", data: { schemaVersion: CHAT_SCHEMA_VERSION, conversationId, message: reply } },
          ];
          if (record) events.push({ name: "task.updated", data: { schemaVersion: CHAT_SCHEMA_VERSION, conversationId, change: "created", task: taskDto(record) } });
          emit(events);
        },
      );
      return structuredClone(result);
    },

    cancelTask(conversationId: string, taskId: string, ifMatch: number, body: unknown, idempotencyKey: string): TaskDto {
      unitOfWork.assertAvailable();
      parseBody(() => parseCancelTaskBody(body));
      if (!Number.isSafeInteger(ifMatch) || ifMatch < 1) throw new ChatError("invalid-header", 400);
      const record = requireTask(conversationId, taskId);
      const scope = `POST /api/conversations/${conversationId}/tasks/${taskId}/cancel`;
      const hash = requestHash([{}, ifMatch]);
      const previous = replay<TaskDto>(scope, idempotencyKey, hash);
      if (previous) return previous;
      const at = stamp();

      // 9.2, item 1: cancelamento já realizado → resposta atual, sem eventos; a chave é gravada.
      if (record.state === "cancelled") {
        const current = taskDto(record);
        unitOfWork.commit([idempotency.stagePut(scope, idempotencyKey, hash, current, now().getTime())], () => {}, () => {});
        return current;
      }
      // Itens 2 e 3: versão e pré-condições de estado.
      if (ifMatch !== record.version) throw new ChatError("version-mismatch", 412);
      if (record.state !== "planned") throw new ChatError("invalid-transition", 409);
      if (!record.children.every((child) => child.state === "planned") || !record.assignments.every((assignment) => assignment.state === "proposed")) {
        unitOfWork.failClosed("projection-invariant");
        throw new ChatError("storage-inconsistent", 503);
      }
      const batch = buildCancelBatch(record, at, uuid);
      const eventBatch = stageEvents(batch.events);
      const updated = taskDto(batch.record);
      unitOfWork.commit(
        [eventBatch, plans.stageReplace(batch.record), idempotency.stagePut(scope, idempotencyKey, hash, updated, now().getTime())],
        () => {
          if (batch.events.length !== 1 + 2 * record.plan.steps.length || !projectionIsConsistent(batch.record)) throw new ChatError("storage-inconsistent", 503);
        },
        () => {
          eventStore.notifyPublished(eventBatch);
          emit([{ name: "task.updated", data: { schemaVersion: CHAT_SCHEMA_VERSION, conversationId, change: "cancelled", task: updated } }]);
        },
      );
      return structuredClone(updated);
    },

    getConversation(conversationId: string): ConversationDto {
      unitOfWork.assertAvailable();
      return requireConversation(conversationId);
    },

    listConversations(): ConversationDto[] {
      unitOfWork.assertAvailable();
      return conversations.list();
    },

    listMessages(conversationId: string): MessageDto[] {
      unitOfWork.assertAvailable();
      requireConversation(conversationId);
      return conversations.messages(conversationId);
    },

    listTasks(conversationId: string): TaskDto[] {
      unitOfWork.assertAvailable();
      requireConversation(conversationId);
      return plans.list(conversationId).map(checkedTaskDto);
    },

    listAllTasks(): TaskDto[] {
      unitOfWork.assertAvailable();
      // Ordem do contrato (seção 5.4): `createdAt` decrescente, desempate por `id` decrescente.
      return conversations
        .list()
        .flatMap((conversation) => plans.list(conversation.id).map(checkedTaskDto))
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.createdAt < b.createdAt ? 1 : -1));
    },

    getTask(conversationId: string, taskId: string): TaskDto {
      unitOfWork.assertAvailable();
      return taskDto(requireTask(conversationId, taskId));
    },

    getPlan(conversationId: string, taskId: string): PlanDto {
      unitOfWork.assertAvailable();
      return structuredClone(requireTask(conversationId, taskId).plan);
    },

    subscribe(listener: (event: ChatEvent) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    subscriberCount: () => listeners.size,
  });
}

/** Ator registrado nas respostas do orquestrador (nunca em eventos: sem `actor_agent_id`). */
export const REPLY_ACTOR = ORCHESTRATOR_ACTOR;
