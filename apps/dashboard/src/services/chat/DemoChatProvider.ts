/**
 * Chat DEMO (ADR 0003, seção 10; H6): o orquestrador determinístico roda no navegador,
 * escolhendo entre os nove agentes do catálogo. Sem persistência (memória da aba), sem
 * runtime e sem execução. A prévia de escrita consulta o MESMO Permission Engine do runtime
 * (código puro), com o isolamento desligado como no runtime, e a regra exibida é a real.
 * Existe só no servidor de desenvolvimento (`npm run dev`); builds e o Pages nunca o incluem.
 */

import {
  CHAT_SCHEMA_VERSION,
  MAX_CONVERSATIONS,
  MAX_MESSAGES_PER_CONVERSATION,
  MAX_TITLE_CODE_POINTS,
  normalizeConversationTitle,
  normalizeMessageText,
  parsePlanDto,
  PREVIEW_BLOCKED_BY,
  WRITE_STEP_KINDS,
} from "../../../../../packages/contracts/src/chat.ts";
import type { ConversationDto, MessageDto, PlanDto, TaskDto } from "../../../../../packages/contracts/src/chat.ts";
import { createOrchestrator } from "../../../../../packages/orchestrator/src/index.ts";
import type { Orchestrator } from "../../../../../packages/orchestrator/src/index.ts";
import { createPermissionEngine } from "../../../../runtime/src/permissions/engine.ts";
import type { PermissionEngine } from "../../../../runtime/src/permissions/engine.ts";
import { agentCatalog } from "../../data/agentCatalog.ts";
import { ChatStore, initialChatState } from "./types.ts";
import type { ChatProvider } from "./types.ts";

/** Ordem do contrato (seção 5.2): `createdAt` decrescente e, no empate, `id` decrescente. */
function sortNewest<T extends { createdAt: string; id: string }>(items: T[]): T[] {
  return items.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1));
}

export interface DemoChatOptions {
  now?: () => Date;
  uuid?: () => string;
}

export class DemoChatProvider extends ChatStore implements ChatProvider {
  readonly #orchestrator: Orchestrator;
  readonly #permissions: PermissionEngine;
  readonly #now: () => Date;
  readonly #uuid: () => string;
  readonly #knownAgentIds: readonly string[];
  /** Todas as mensagens da aba, por conversa (nada sai da memória). */
  readonly #messages = new Map<string, MessageDto[]>();

  constructor(options: DemoChatOptions = {}) {
    super(initialChatState("demo", "available"));
    // Falha fechada: regras inválidas para o catálogo impedem o chat DEMO de existir.
    this.#orchestrator = createOrchestrator(agentCatalog);
    this.#permissions = createPermissionEngine(agentCatalog, { isolationEnabled: false });
    this.#knownAgentIds = agentCatalog.map((agent) => agent.id);
    this.#now = options.now ?? (() => new Date());
    this.#uuid = options.uuid ?? (() => crypto.randomUUID());
  }

  start(): void {}
  stop(): void {}

  /** Mesmo formato do runtime: RFC 3339 UTC sem milissegundos (contrato). */
  #stamp(): string {
    return this.#now().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  #id(prefix: string): string {
    return `${prefix}_${this.#uuid()}`;
  }

  async createConversation(title?: string): Promise<void> {
    if (this.state.conversations.length >= MAX_CONVERSATIONS) {
      this.update({ error: `Limite de ${MAX_CONVERSATIONS} conversas da demonstração atingido. Recarregue a página para recomeçar.` });
      return;
    }
    let normalized: string | null = null;
    if (title !== undefined && title.trim() !== "") {
      try {
        normalized = normalizeConversationTitle(title.trim());
      } catch {
        this.update({ error: `Título recusado: até ${MAX_TITLE_CODE_POINTS} caracteres, uma linha, sem caracteres invisíveis.` });
        return;
      }
    }
    const at = this.#stamp();
    const conversation: ConversationDto = { schemaVersion: CHAT_SCHEMA_VERSION, id: this.#id("conv"), title: normalized, createdAt: at, updatedAt: at, messageCount: 0, lastTaskId: null };
    this.#messages.set(conversation.id, []);
    this.update({ conversations: sortNewest([conversation, ...this.state.conversations]), activeConversationId: conversation.id, messages: [], error: null });
  }

  async selectConversation(conversationId: string): Promise<void> {
    if (!this.#messages.has(conversationId)) return;
    this.update({ activeConversationId: conversationId, messages: [...(this.#messages.get(conversationId) ?? [])], retryableText: null, error: null });
  }

  /** Erro inesperado do orquestrador ou do contrato vira texto fixo; nada é gravado (B6). */
  async send(text: string): Promise<boolean> {
    try {
      return this.#sendInner(text);
    } catch {
      this.update({ error: "Falha interna ao gerar o plano. Nada foi gravado." });
      return false;
    }
  }

  #sendInner(text: string): boolean {
    const conversationId = this.state.activeConversationId;
    const history = conversationId ? this.#messages.get(conversationId) : undefined;
    if (!conversationId || !history) return false;
    let normalized: string;
    try {
      normalized = normalizeMessageText(text);
    } catch {
      this.update({ error: "Mensagem recusada: vazia, longa demais ou com caracteres não permitidos." });
      return false;
    }
    if (history.length + 2 > MAX_MESSAGES_PER_CONVERSATION) {
      this.update({ error: "Limite de mensagens desta conversa atingido. Crie outra conversa." });
      return false;
    }
    const at = this.#stamp();
    const routed = this.#orchestrator.route(normalized);
    let task: TaskDto | null = null;
    let plan: PlanDto | null = null;
    if (routed.plan) {
      const taskId = this.#id("task");
      const stepIds = routed.plan.steps.map(() => this.#id("step"));
      plan = parsePlanDto(
        {
          schemaVersion: CHAT_SCHEMA_VERSION,
          taskId,
          conversationId,
          rulesVersion: routed.rulesVersion,
          mode: routed.plan.mode,
          intents: routed.plan.intents,
          constraints: routed.plan.constraints,
          excluded: routed.plan.excluded,
          steps: routed.plan.steps.map((step, index) => {
            const write = (WRITE_STEP_KINDS as readonly string[]).includes(step.kind);
            return {
            id: stepIds[index],
            taskId: this.#id("task"),
            order: step.order,
            phase: step.phase,
            agentId: step.agentId,
            role: step.role,
            kind: step.kind,
            dependsOn: step.dependsOn.map((order) => stepIds[order - 1]),
            justification: step.justification,
            // Mesma regra do runtime (seção 8): escrita consulta o motor; leitura, nunca.
            permissionPreview: {
              previewOnly: true,
              executable: false,
              action: step.previewAction,
              engineRule: write ? this.#permissions.evaluate(step.agentId, { kind: "write", target: "isolated-workspace", path: "workspace" }).rule : null,
              blockedBy: [...PREVIEW_BLOCKED_BY],
            },
            assignmentState: "proposed",
            };
          }),
          notices: routed.plan.notices,
        },
        this.#knownAgentIds,
      );
      task = {
        schemaVersion: CHAT_SCHEMA_VERSION,
        id: taskId,
        conversationId,
        state: "planned",
        version: 1,
        createdAt: at,
        endedAt: null,
        stepCount: plan.steps.length,
        agentIds: [...new Set(plan.steps.map((step) => step.agentId))],
      };
    }
    const seq = history.length + 1;
    const userMessage: MessageDto = { schemaVersion: CHAT_SCHEMA_VERSION, id: this.#id("msg"), conversationId, seq, author: "user", text: normalized, createdAt: at, taskId: task?.id ?? null };
    const reply: MessageDto = { schemaVersion: CHAT_SCHEMA_VERSION, id: this.#id("msg"), conversationId, seq: seq + 1, author: "orchestrator", text: routed.reply, createdAt: at, taskId: task?.id ?? null };
    history.push(userMessage, reply);
    this.update({
      messages: this.state.activeConversationId === conversationId ? [...history] : this.state.messages,
      conversations: this.state.conversations.map((item) => (item.id === conversationId ? { ...item, updatedAt: at, messageCount: history.length, lastTaskId: task?.id ?? item.lastTaskId } : item)),
      tasks: task ? sortNewest([task, ...this.state.tasks]) : this.state.tasks,
      plans: plan && task ? { ...this.state.plans, [task.id]: plan } : this.state.plans,
      error: null,
    });
    return true;
  }

  async retry(): Promise<boolean> {
    return false;
  }

  async cancel(taskId: string): Promise<void> {
    const task = this.state.tasks.find((item) => item.id === taskId);
    if (!task || task.state !== "planned") return;
    const at = this.#stamp();
    const cancelled: TaskDto = { ...task, state: "cancelled", version: task.version + 1, endedAt: at };
    // Mesma semântica do runtime (M4): o plano gravado não muda; o cancelamento é estado da
    // tarefa, e o cartão deriva dele o estado exibido de cada passo.
    this.update({ tasks: this.state.tasks.map((item) => (item.id === taskId ? cancelled : item)) });
  }

  async loadPlan(): Promise<void> {}
}
