/**
 * Chat da fonte LOCAL (ADR 0003, seções 5 e 10): conversa com o runtime pelo proxy do Vite.
 *
 * - Toda resposta é lida com limite de tamanho, validada pelo contrato e conferida contra o
 *   pedido (identidade: conversa, tarefa e plano pedidos) antes de ser exibida.
 * - O navegador nunca vê token: o proxy injeta o de escrita só nas rotas de chat.
 * - Envio com `Idempotency-Key` (UUID do navegador). Sem resposta (rede), o envio fica
 *   pendente e só pode ser repetido com a MESMA chave (o runtime devolve a resposta gravada,
 *   sem duplicar); reconexão e troca de conversa não descartam o envio pendente.
 * - Tempo real: `chat.message` e `task.updated` do stream SSE já aberto pelo provedor de
 *   observabilidade, validados e filtrados por `conversationId`; tarefa nunca regride de versão.
 * - Reinicialização do runtime (troca de `startedAt`): o estado em cache é descartado e um
 *   aviso explica que, sem persistência configurada no runtime, o histórico anterior não existe mais
 *   (com `AGENTES_RUNTIME_DATA_DIR`, as conversas voltam na próxima listagem).
 * - Erros viram textos fixos: o texto da pessoa nunca aparece em mensagens de erro.
 */

import {
  MAX_TITLE_CODE_POINTS,
  normalizeConversationTitle,
  normalizeMessageText,
  parseChatMessageEvent,
  parseConversationDto,
  parseConversationPage,
  parseMessagePage,
  parsePlanDto,
  parseSendMessageResult,
  parseTaskDto,
  parseTaskPage,
  parseTaskUpdatedEvent,
} from "../../../../../packages/contracts/src/chat.ts";
import type { MessageDto, TaskDto } from "../../../../../packages/contracts/src/chat.ts";
import { LOCAL_REQUEST_TIMEOUT_MS, readTextLimited } from "../observability/http.ts";
import { ChatStore, initialChatState } from "./types.ts";
import type { ChatProvider } from "./types.ts";

export const MAX_CHAT_JSON_BYTES = 2 * 1024 * 1024;
const DASHBOARD_HEADERS = { "x-agentes-dashboard": "1" } as const;
/**
 * Validade do envio pendente (N2): a idempotência do runtime guarda a chave por 15 min
 * (`apps/runtime/src/chat/idempotency.ts`); depois disso a mesma chave gravaria de novo.
 * Com margem, o cliente só repete com a mesma chave até 14 min.
 */
export const PENDING_MAX_AGE_MS = 14 * 60 * 1000;
/** Intervalo mínimo entre recargas de tarefas disparadas por evento SSE inválido (N10). */
const INVALID_EVENT_RELOAD_MS = 5_000;
const seg = encodeURIComponent;

interface Pending {
  conversationId: string;
  text: string;
  key: string;
  createdAtMs: number;
}

/** Envio sem confirmação (rede ou proxy sem código do runtime): pode ter sido gravado (M1, 3ª revisão). */
export const UNCONFIRMED_SEND = "Sem confirmação do runtime: a mensagem pode ter sido gravada. Use “Tentar de novo” (não duplica) ou confira o histórico.";

/** Páginas por listagem: conversas (≤ 50) e mensagens (≤ 500) cabem; tarefas até 1 000. */
const MAX_PAGES = 10;
const MAX_TASK_PAGES = 20;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** O que o chat precisa saber da fonte LOCAL (vem do provedor de observabilidade). */
export interface RuntimeHealthSignal {
  /** Status lido: `null` enquanto não houver. */
  startedAt: string | null;
  /** Status 2.0 com o bloco `chat` (chat ligado no runtime). */
  chatEnabled: boolean;
  /** `true` quando o runtime está acessível (stream aberto). */
  online: boolean;
  /** Chat em falha fechada no runtime. */
  failClosed: boolean;
}

export interface RuntimeChatOptions {
  baseUrl: string;
  knownAgentIds: readonly string[];
  health: { get(): RuntimeHealthSignal; subscribe(listener: () => void): () => void };
  chatEvents: { subscribe(listener: (event: { name: string; data: unknown }) => void): () => void };
  fetch?: FetchLike;
  uuid?: () => string;
  /** Relógio (ms), para a validade do envio pendente. */
  now?: () => number;
  /** Prazo de cada pedido (só testes o mudam). Estourar conta como "sem resposta": o envio fica pendente. */
  requestTimeoutMs?: number;
}

export class ChatHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly retryAfter: number | null;
  constructor(status: number, code: string | null, retryAfter: number | null) {
    super(`HTTP ${status}`);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Resposta válida pelo contrato, mas que não corresponde ao que foi pedido (B1). */
export class ChatIdentityError extends Error {
  constructor(where: string) {
    super(`identidade divergente: ${where}`);
  }
}

function ensureSame(condition: boolean, where: string): void {
  if (!condition) throw new ChatIdentityError(where);
}

/** Texto fixo para cada código de erro do runtime (nunca o conteúdo da pessoa). */
export function chatErrorMessage(error: unknown): string {
  if (error instanceof ChatIdentityError) return "Resposta do runtime não corresponde ao pedido; nada foi exibido.";
  if (!(error instanceof ChatHttpError)) return "Falha ao falar com o runtime local. Verifique a conexão.";
  switch (error.code) {
    case "rate-limited":
      return `Muitos envios em pouco tempo. Tente de novo em ${error.retryAfter ?? 10} s.`;
    case "invalid-body":
      return "Mensagem recusada: vazia, longa demais ou com caracteres não permitidos.";
    case "conversation-capacity-exceeded":
    case "message-capacity-exceeded":
    case "event-capacity-exceeded":
    case "idempotency-capacity-exceeded":
      return "Capacidade do chat atingida. Sem persistência, reiniciar o runtime libera espaço e apaga o histórico; com persistência em disco, o espaço só volta com uma política de retenção (ainda não disponível).";
    case "storage-inconsistent":
      return "O chat do runtime entrou em falha fechada por inconsistência. Reinicie o runtime.";
    case "generation-failed":
      return "Falha interna ao gerar o plano. Nada foi gravado.";
    case "invalid-transition":
      return "Este plano não pode mais ser cancelado.";
    case "version-mismatch":
    case "concurrent-change":
      return "O plano mudou enquanto você agia. A lista foi atualizada.";
    case "conversation-not-found":
    case "task-not-found":
      return "Conversa ou tarefa não encontrada (o runtime pode ter sido reiniciado).";
    case "write-forbidden":
    case "proxy-request-not-allowed":
    case "unauthorized":
      return "O proxy local ou o runtime recusou o pedido. Confira se o chat e o token de escrita estão configurados igualmente no runtime e no dashboard, e se a página foi aberta por 127.0.0.1.";
    default:
      return error.status >= 500 ? "O runtime local recusou o pedido (erro interno ou indisponível)." : "O runtime local recusou o pedido.";
  }
}

const byNewest = (a: TaskDto, b: TaskDto): number => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1);

function mergeMessages(current: readonly MessageDto[], incoming: readonly MessageDto[]): MessageDto[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

/** Insere ou atualiza; uma versão mais antiga nunca substitui a atual (B2). */
function upsertTask(tasks: readonly TaskDto[], task: TaskDto): TaskDto[] {
  const current = tasks.find((item) => item.id === task.id);
  if (current && current.version > task.version) return [...tasks];
  return [...tasks.filter((item) => item.id !== task.id), task].sort(byNewest);
}

export class RuntimeChatProvider extends ChatStore implements ChatProvider {
  readonly #options: Required<Omit<RuntimeChatOptions, "fetch" | "uuid" | "now">> & { fetch: FetchLike; uuid: () => string; now: () => number };
  #lastInvalidReload = Number.NEGATIVE_INFINITY;
  #unsubscribe: Array<() => void> = [];
  #startedAt: string | null = null;
  #started = false;
  /**
   * Envio sem resposta: texto e chave, para repetir de forma idempotente. Existe enquanto o
   * envio está em voo e depois de uma falha SEM resposta; some com resposta (aceito ou recusado).
   */
  /**
   * Envios sem resposta, POR CONVERSA (3ª revisão, M1): enviar em outra conversa não apaga o
   * pendente desta; voltar e repetir o mesmo texto usa a mesma chave (nunca duplica).
   */
  readonly #pending = new Map<string, Pending>();
  /** Geração do estado: respostas de antes de uma reinicialização são descartadas. */
  #generation = 0;

  constructor(options: RuntimeChatOptions) {
    super(initialChatState("local", "connecting"));
    this.#options = {
      baseUrl: options.baseUrl.replace(/\/$/, ""),
      knownAgentIds: options.knownAgentIds,
      health: options.health,
      chatEvents: options.chatEvents,
      fetch: options.fetch ?? ((input, init) => fetch(input, init)),
      uuid: options.uuid ?? (() => crypto.randomUUID()),
      // Relógio monotônico: ajuste do relógio do sistema não muda a validade do pendente.
      now: options.now ?? (() => performance.now()),
      requestTimeoutMs: options.requestTimeoutMs ?? LOCAL_REQUEST_TIMEOUT_MS,
    };
  }

  start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#unsubscribe = [this.#options.health.subscribe(() => this.#onHealth()), this.#options.chatEvents.subscribe((event) => this.#onChatEvent(event))];
    this.#onHealth();
  }

  stop(): void {
    this.#started = false;
    for (const off of this.#unsubscribe) off();
    this.#unsubscribe = [];
  }

  /** Texto repetível só para a conversa aberta e só quando o envio falhou sem resposta. */
  #retryableFor(conversationId: string | null, sending: boolean): string | null {
    const pending = conversationId === null ? undefined : this.#pending.get(conversationId);
    return pending !== undefined && !sending ? pending.text : null;
  }

  // -------------------------------------------------------------------------
  // HTTP
  // -------------------------------------------------------------------------

  async #request(method: "GET" | "POST", path: string, init: { body?: unknown; key?: string; ifMatch?: string } = {}): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json", ...DASHBOARD_HEADERS };
    let body: string | undefined;
    if (method === "POST") {
      body = JSON.stringify(init.body ?? {});
      headers["content-type"] = "application/json";
      if (init.key) headers["idempotency-key"] = init.key;
      if (init.ifMatch) headers["if-match"] = init.ifMatch;
    }
    const response = await this.#options.fetch(`${this.#options.baseUrl}${path}`, { method, headers, body, cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(this.#options.requestTimeoutMs) });
    const text = await readTextLimited(response, MAX_CHAT_JSON_BYTES);
    if (!response.ok) {
      let code: string | null = null;
      try {
        const parsed = JSON.parse(text) as { error?: unknown };
        if (typeof parsed.error === "string" && /^[a-z-]{1,64}$/.test(parsed.error)) code = parsed.error;
      } catch {
        // corpo sem JSON: só o status
      }
      const retryAfter = Number(response.headers.get("retry-after"));
      throw new ChatHttpError(response.status, code, Number.isSafeInteger(retryAfter) && retryAfter > 0 ? retryAfter : null);
    }
    return JSON.parse(text) as unknown;
  }

  async #listAll<T>(path: string, parse: (value: unknown) => { items: T[]; nextCursor: string | null }, maxPages = MAX_PAGES): Promise<{ items: T[]; truncated: boolean }> {
    const items: T[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < maxPages; page += 1) {
      const separator = path.includes("?") ? "&" : "?";
      const result = parse(await this.#request("GET", cursor ? `${path}${separator}cursor=${encodeURIComponent(cursor)}` : path));
      items.push(...result.items);
      cursor = result.nextCursor;
      if (cursor === null) break;
    }
    return { items, truncated: cursor !== null };
  }

  /** Executa uma ação; erro vira texto fixo. Resultado de geração antiga é descartado. */
  async #run(action: (generation: number) => Promise<void>): Promise<void> {
    const generation = this.#generation;
    try {
      await action(generation);
    } catch (error) {
      if (generation !== this.#generation) return;
      this.update({ error: chatErrorMessage(error), loading: false });
      if (error instanceof ChatHttpError && (error.code === "version-mismatch" || error.code === "concurrent-change")) void this.#reloadTasks().catch(() => undefined);
    }
  }

  // -------------------------------------------------------------------------
  // Disponibilidade e reinicialização
  // -------------------------------------------------------------------------

  #onHealth(): void {
    if (!this.#started) return;
    const health = this.#options.health.get();
    if (health.startedAt !== null && this.#startedAt !== null && health.startedAt !== this.#startedAt) {
      // Runtime reiniciado: tudo em memória no runtime se perdeu; o cache também (inclusive o
      // envio pendente, cuja chave não existe no runtime novo).
      this.#generation += 1;
      this.#pending.clear();
      this.state = { ...initialChatState("local", "connecting"), notice: "O runtime foi reiniciado: a tela foi recarregada. Sem persistência configurada, o histórico anterior não existe mais." };
    }
    if (health.startedAt !== null) this.#startedAt = health.startedAt;
    const availability = !health.online ? "offline" : health.startedAt === null ? "connecting" : !health.chatEnabled ? "disabled" : health.failClosed ? "offline" : "available";
    const becameAvailable = availability === "available" && this.state.availability !== "available";
    if (availability !== this.state.availability) this.update({ availability });
    if (becameAvailable) void this.#loadInitial();
  }

  /** Carga inicial e recarga após reconexão: mescla, não apaga o que já está na tela (M1). */
  async #loadInitial(): Promise<void> {
    this.update({ loading: true });
    await this.#run(async (generation) => {
      const { items: conversations } = await this.#listAll("/api/conversations?limit=50", parseConversationPage);
      if (generation !== this.#generation) return;
      this.update({ conversations, loading: false });
      await this.#reloadTasks();
      const active = this.state.activeConversationId ?? conversations[0]?.id ?? null;
      if (active) await this.selectConversation(active);
    });
  }

  async #reloadTasks(): Promise<void> {
    const generation = this.#generation;
    const { items, truncated } = await this.#listAll("/api/tasks?limit=50", (value) => parseTaskPage(value, this.#options.knownAgentIds), MAX_TASK_PAGES);
    if (generation !== this.#generation) return;
    let tasks: TaskDto[] = [];
    for (const task of items) tasks = upsertTask(tasks, task);
    // Versões mais novas já conhecidas (ex.: cancelamento durante a listagem) prevalecem.
    for (const known of this.state.tasks) tasks = upsertTask(tasks, known);
    this.update({ tasks, tasksTruncated: truncated });
  }

  async #reloadConversations(): Promise<void> {
    const generation = this.#generation;
    const { items: conversations } = await this.#listAll("/api/conversations?limit=50", parseConversationPage);
    if (generation !== this.#generation) return;
    this.update({ conversations });
  }

  // -------------------------------------------------------------------------
  // Ações
  // -------------------------------------------------------------------------

  async createConversation(title?: string): Promise<void> {
    if (this.state.availability !== "available") return;
    let body: { title?: string } = {};
    if (title !== undefined && title.trim() !== "") {
      try {
        body = { title: normalizeConversationTitle(title.trim()) };
      } catch {
        this.update({ error: `Título recusado: até ${MAX_TITLE_CODE_POINTS} caracteres, uma linha, sem caracteres invisíveis.` });
        return;
      }
    }
    await this.#run(async (generation) => {
      const created = parseConversationDto(await this.#request("POST", "/api/conversations", { body, key: this.#options.uuid() }));
      if (generation !== this.#generation) return;
      this.update({
        conversations: [created, ...this.state.conversations.filter((item) => item.id !== created.id)],
        activeConversationId: created.id,
        messages: [],
        error: null,
        retryableText: this.#retryableFor(created.id, this.state.sending),
      });
    });
  }

  async selectConversation(conversationId: string): Promise<void> {
    const same = conversationId === this.state.activeConversationId;
    // Mesma conversa (recarga por reconexão): mantém as mensagens na tela e mescla (M1).
    this.update({
      activeConversationId: conversationId,
      messages: same ? this.state.messages : [],
      loading: true,
      retryableText: this.#retryableFor(conversationId, this.state.sending),
      ...(same ? {} : { error: null }),
    });
    const generation = this.#generation;
    const stale = (): boolean => generation !== this.#generation || this.state.activeConversationId !== conversationId;
    try {
      const { items } = await this.#listAll(`/api/conversations/${seg(conversationId)}/messages?limit=100`, parseMessagePage);
      if (stale()) return;
      ensureSame(items.every((message) => message.conversationId === conversationId), "mensagens de outra conversa");
      // Mescla com o que chegou pelo SSE durante a carga (B2).
      // O envio pendente é mantido mesmo se já aparecer gravado: repetir com a mesma chave
      // devolve a resposta gravada (sem duplicar) enquanto a chave vale no runtime (N2).
      const messages = mergeMessages(this.state.messages, items);
      this.update({ messages, loading: false, retryableText: this.#retryableFor(conversationId, this.state.sending) });
      const latest = this.state.tasks.find((task) => task.conversationId === conversationId);
      if (latest && !this.state.plans[latest.id]) await this.loadPlan(latest.id);
    } catch (error) {
      // Erro de uma conversa que já não está aberta não contamina a atual (B3).
      if (stale()) return;
      this.update({ error: chatErrorMessage(error), loading: false });
    }
  }

  async send(text: string): Promise<boolean> {
    const conversationId = this.state.activeConversationId;
    if (conversationId === null || this.state.availability !== "available" || this.state.sending) return false;
    let normalized: string;
    try {
      normalized = normalizeMessageText(text);
    } catch {
      this.update({ error: "Mensagem recusada: vazia, longa demais ou com caracteres não permitidos." });
      return false;
    }
    const existing = this.#pending.get(conversationId);
    if (existing !== undefined && existing.text === normalized) {
      // O mesmo texto ainda sem resposta: repete com a MESMA chave (nunca duplica).
      return this.#expired(existing) ? false : this.#sendPending(existing);
    }
    const pending: Pending = { conversationId, text: normalized, key: this.#options.uuid(), createdAtMs: this.#options.now() };
    this.#pending.set(conversationId, pending);
    return this.#sendPending(pending);
  }

  async retry(): Promise<boolean> {
    const active = this.state.activeConversationId;
    const pending = active === null ? undefined : this.#pending.get(active);
    if (pending === undefined || this.state.sending || this.state.availability !== "available") return false;
    return this.#expired(pending) ? false : this.#sendPending(pending);
  }

  /**
   * N2: pendente velho demais não é repetido (a chave pode ter expirado no runtime e gravar de
   * novo). Descarta o pendente e pede para conferir o histórico; nunca reenvia sozinho.
   */
  #expired(pending: Pending): boolean {
    if (this.#options.now() - pending.createdAtMs <= PENDING_MAX_AGE_MS) return false;
    this.#dropPending(pending);
    this.update({
      retryableText: null,
      error: "O envio anterior ficou sem resposta por muito tempo e pode ter sido gravado. Confira o histórico (recarregue a conversa) antes de enviar de novo.",
    });
    return true;
  }

  /** `true` quando o runtime aceitou o envio (201). Leituras posteriores não mudam isso (M2). */
  #dropPending(pending: Pending): void {
    if (this.#pending.get(pending.conversationId) === pending) this.#pending.delete(pending.conversationId);
  }

  async #sendPending(pending: Pending): Promise<boolean> {
    this.update({ sending: true, error: null, retryableText: null });
    const generation = this.#generation;
    let result;
    try {
      result = parseSendMessageResult(await this.#request("POST", `/api/conversations/${seg(pending.conversationId)}/messages`, { body: { text: pending.text }, key: pending.key }));
      ensureSame(result.userMessage.conversationId === pending.conversationId, "resposta de outra conversa");
    } catch (error) {
      if (generation !== this.#generation) return false;
      // Sem resposta do RUNTIME (rede, ou erro do proxy sem código, como o 500 do Vite quando a
      // conexão cai depois da gravação; N1): o envio continua pendente, repetível com a mesma
      // chave. Recusa do runtime (com código) ou resposta de outra conversa: descartado. Resposta
      // 2xx fora do contrato mantém o pendente: repetir com a mesma chave devolve a resposta gravada.
      const refused = (error instanceof ChatHttpError && error.code !== null) || error instanceof ChatIdentityError;
      if (refused) this.#dropPending(pending);
      const active = this.state.activeConversationId;
      const text = refused ? chatErrorMessage(error) : UNCONFIRMED_SEND;
      this.update({ sending: false, error: active === pending.conversationId ? text : null, retryableText: this.#retryableFor(active, false) });
      return false;
    }
    if (generation !== this.#generation) return false;
    this.#dropPending(pending);
    const isActive = this.state.activeConversationId === pending.conversationId;
    this.update({
      sending: false,
      messages: isActive ? mergeMessages(this.state.messages, [result.userMessage, result.reply]) : this.state.messages,
      retryableText: this.#retryableFor(this.state.activeConversationId, false),
    });
    void this.#reloadConversations().catch(() => undefined);
    if (result.taskId !== null) {
      const taskId = result.taskId;
      try {
        const task = parseTaskDto(await this.#request("GET", `/api/conversations/${seg(pending.conversationId)}/tasks/${seg(taskId)}`), this.#options.knownAgentIds);
        ensureSame(task.id === taskId && task.conversationId === pending.conversationId, "tarefa diferente da pedida");
        if (generation !== this.#generation) return true;
        this.update({ tasks: upsertTask(this.state.tasks, task) });
        await this.#fetchPlan(task, generation);
      } catch {
        // N4: o envio foi aceito; só a leitura do plano falhou. A lista é recarregada para a
        // tarefa aparecer com o botão "Carregar plano".
        if (generation === this.#generation) {
          this.#markPlanLoading(taskId, false);
          this.update({ error: "Mensagem enviada, mas o plano não pôde ser carregado. Use “Carregar plano” na lista." });
          void this.#reloadTasks().catch(() => undefined);
        }
      }
    }
    return true;
  }

  async cancel(taskId: string): Promise<void> {
    const task = this.state.tasks.find((item) => item.id === taskId);
    if (!task || task.state !== "planned" || this.state.cancelling !== null) return;
    this.update({ cancelling: taskId, error: null });
    await this.#run(async (generation) => {
      try {
        const updated = parseTaskDto(
          await this.#request("POST", `/api/conversations/${seg(task.conversationId)}/tasks/${seg(task.id)}/cancel`, { body: {}, key: this.#options.uuid(), ifMatch: `"${task.version}"` }),
          this.#options.knownAgentIds,
        );
        ensureSame(updated.id === task.id && updated.conversationId === task.conversationId, "tarefa diferente da cancelada");
        if (generation !== this.#generation) return;
        this.update({ tasks: upsertTask(this.state.tasks, updated) });
        await this.loadPlan(task.id);
      } finally {
        if (generation === this.#generation) this.update({ cancelling: null });
      }
    });
  }

  async loadPlan(taskId: string): Promise<void> {
    const task = this.state.tasks.find((item) => item.id === taskId);
    if (!task) return;
    await this.#run(async (generation) => {
      try {
        await this.#fetchPlan(task, generation);
      } catch (error) {
        this.#markPlanLoading(taskId, false);
        throw error;
      }
    });
  }

  /** Lê e valida o plano; lança em caso de falha (quem chama decide o texto do erro). */
  async #fetchPlan(task: TaskDto, generation: number): Promise<void> {
    this.#markPlanLoading(task.id, true);
    const plan = parsePlanDto(await this.#request("GET", `/api/conversations/${seg(task.conversationId)}/tasks/${seg(task.id)}/plan`), this.#options.knownAgentIds);
    ensureSame(plan.taskId === task.id && plan.conversationId === task.conversationId, "plano de outra tarefa");
    if (generation !== this.#generation) return;
    this.update({ plans: { ...this.state.plans, [task.id]: plan }, plansLoading: this.state.plansLoading.filter((id) => id !== task.id) });
  }

  /** N3: "carregando" só enquanto há leitura em andamento. */
  #markPlanLoading(taskId: string, loading: boolean): void {
    const has = this.state.plansLoading.includes(taskId);
    if (loading && !has) this.update({ plansLoading: [...this.state.plansLoading, taskId] });
    if (!loading && has) this.update({ plansLoading: this.state.plansLoading.filter((id) => id !== taskId) });
  }

  // -------------------------------------------------------------------------
  // Tempo real
  // -------------------------------------------------------------------------

  #onChatEvent(event: { name: string; data: unknown }): void {
    if (!this.#started || this.state.availability !== "available") return;
    try {
      if (event.name === "chat.message") {
        const parsed = parseChatMessageEvent(event.data);
        if (parsed.conversationId === this.state.activeConversationId) this.update({ messages: mergeMessages(this.state.messages, [parsed.message]) });
        void this.#reloadConversations().catch(() => undefined);
      } else if (event.name === "task.updated") {
        const parsed = parseTaskUpdatedEvent(event.data, this.#options.knownAgentIds);
        this.update({ tasks: upsertTask(this.state.tasks, parsed.task) });
        if (this.state.plans[parsed.task.id]) void this.loadPlan(parsed.task.id);
      }
    } catch {
      // Evento fora do contrato: ignorado; a leitura REST corrige o estado, no máximo uma vez a
      // cada 5 s (uma rajada de eventos inválidos não vira rajada de listagens; N10).
      const nowMs = this.#options.now();
      if (nowMs - this.#lastInvalidReload >= INVALID_EVENT_RELOAD_MS) {
        this.#lastInvalidReload = nowMs;
        void this.#reloadTasks().catch(() => undefined);
      }
    }
  }
}

