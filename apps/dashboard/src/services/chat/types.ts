/**
 * Modelo do chat no dashboard (ADR 0003, seção 10). Três variantes de provedor:
 * - LOCAL (`RuntimeChatProvider`): rotas de chat do runtime pelo proxy do Vite;
 * - DEMO (`DemoChatProvider`): orquestrador determinístico no navegador, só no servidor
 *   de desenvolvimento, em memória da aba, sem persistência e sem execução;
 * - indisponível (`UnavailableChatProvider`): PUBLICADO e builds (o chat nunca vai ao Pages).
 * O orquestrador só planeja: escolhe entre os nove agentes do catálogo e nunca executa.
 */

import type { ConversationDto, MessageDto, PlanDto, TaskDto } from "../../../../../packages/contracts/src/chat.ts";

export type ChatKind = "local" | "demo" | "unavailable";

export type ChatAvailability =
  /** Pronto para conversar. */
  | "available"
  /** LOCAL: aguardando o status do runtime. */
  | "connecting"
  /** LOCAL: runtime sem o chat ligado (status 1.0). */
  | "disabled"
  /** LOCAL: runtime indisponível ou chat em falha fechada. */
  | "offline"
  /** PUBLICADO ou build: chat não existe nesta fonte. */
  | "unavailable"
  /** O módulo do chat não carregou neste navegador (DEMO ou LOCAL). */
  | "load-failed";

export interface ChatState {
  kind: ChatKind;
  availability: ChatAvailability;
  conversations: ConversationDto[];
  activeConversationId: string | null;
  /** Mensagens da conversa ativa, em ordem de `seq`. */
  messages: MessageDto[];
  /** Tarefas conhecidas (todas as conversas), mais recentes primeiro. */
  tasks: TaskDto[];
  /** A listagem de tarefas atingiu o limite de páginas: há tarefas mais antigas não exibidas. */
  tasksTruncated: boolean;
  /** Planos carregados, por `taskId`. */
  plans: Record<string, PlanDto>;
  /** Planos com leitura em andamento (N3: "carregando" só enquanto lê). */
  plansLoading: string[];
  loading: boolean;
  sending: boolean;
  /** Tarefa com cancelamento em andamento. */
  cancelling: string | null;
  /** Erro da última ação (texto fixo, nunca o texto da pessoa). */
  error: string | null;
  /** Aviso persistente (ex.: runtime reiniciado). */
  notice: string | null;
  /** Envio cuja resposta não chegou: pode ser repetido com a mesma chave de idempotência. */
  retryableText: string | null;
}

export interface ChatProvider {
  getState(): ChatState;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  createConversation(title?: string): Promise<void>;
  selectConversation(conversationId: string): Promise<void>;
  /** `true` quando o envio foi aceito (o rascunho pode ser limpo). */
  send(text: string): Promise<boolean>;
  /** Repete o último envio sem resposta, com a mesma chave (idempotente). */
  retry(): Promise<boolean>;
  cancel(taskId: string): Promise<void>;
  loadPlan(taskId: string): Promise<void>;
  dismissError(): void;
}

export function initialChatState(kind: ChatKind, availability: ChatAvailability): ChatState {
  return {
    kind,
    availability,
    conversations: [],
    activeConversationId: null,
    messages: [],
    tasks: [],
    tasksTruncated: false,
    plans: {},
    plansLoading: [],
    loading: false,
    sending: false,
    cancelling: null,
    error: null,
    notice: null,
    retryableText: null,
  };
}

/** Agentes propostos nos planos ativos (não cancelados) da conversa ativa: destaque no 3D. */
export function proposedAgentIds(state: ChatState): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const task of state.tasks) {
    if (task.conversationId !== state.activeConversationId || task.state !== "planned") continue;
    for (const id of task.agentIds) ids.add(id);
  }
  return ids;
}

/** Tarefas em que o agente foi proposto, com a conversa de origem (inspetor; ADR 0003, seção 10). */
export function tasksForAgent(state: ChatState, agentId: string): Array<{ task: TaskDto; conversationTitle: string }> {
  return state.tasks
    .filter((task) => task.agentIds.includes(agentId))
    .map((task) => ({ task, conversationTitle: conversationLabel(state, task.conversationId) }));
}

/** Rótulo de uma conversa (título ou texto fixo; nunca o ID cru). */
export function conversationLabel(state: ChatState, conversationId: string): string {
  return state.conversations.find((item) => item.id === conversationId)?.title ?? "Conversa sem título";
}

/** Base comum: estado imutável e assinantes. */
export abstract class ChatStore {
  protected state: ChatState;
  readonly #listeners = new Set<() => void>();

  protected constructor(state: ChatState) {
    this.state = state;
  }

  getState = (): ChatState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  protected update(change: Partial<ChatState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  dismissError(): void {
    if (this.state.error !== null) this.update({ error: null });
  }
}
