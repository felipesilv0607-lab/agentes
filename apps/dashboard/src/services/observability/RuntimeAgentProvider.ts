/**
 * Fonte LOCAL: dados reais do runtime em execução no computador.
 *
 * O navegador fala somente com o servidor de desenvolvimento do Vite (mesma
 * origem, caminho `/runtime-api`, com o cabeçalho `x-agentes-dashboard: 1`
 * exigido pela guarda do proxy); o proxy injeta o token no lado do servidor.
 * O token NUNCA chega ao navegador nem ao bundle.
 *
 * - REST: `/api/state`, `/api/status` e os últimos 50 de `/api/events`;
 * - SSE por `fetch` + stream: `agents.snapshot` atualiza os agentes;
 *   `heartbeat` só prova que a conexão está viva (não é atividade de agente)
 *   e dispara a atualização do status e dos eventos;
 * - sem mensagem por tempo demais (inclusive durante a fase REST), queda do
 *   stream ou dado fora do contrato: reconexão com espera exponencial (1 s,
 *   2 s, 4 s… até 30 s). Os agentes exibidos passam a ser marcados como
 *   "último estado conhecido". Uma falha só da atualização periódica não
 *   derruba um stream saudável;
 * - cada tentativa de conexão tem seu próprio controlador: callbacks de uma
 *   conexão antiga nunca alteram o estado da conexão atual.
 * Toda resposta é validada pelo contrato e lida com limite de tamanho.
 */

import { parseAgentsSnapshot, parseEventsPage, parseLocalRuntimeStatus, SSE_EVENT_NAMES } from "../../../../../packages/contracts/src/index.ts";
import type { AgentsSnapshotDto } from "../../../../../packages/contracts/src/index.ts";
import { eventItemsFromStored, healthFromStatus } from "./health.ts";
import { readTextLimited } from "./http.ts";
import { CATALOG_IDS, emptyAgentSnapshot, toAgentSnapshot } from "./mapping.ts";
import { createSseParser } from "./sse.ts";
import type { DashboardData, DashboardDataProvider } from "./types.ts";
import { STREAM_OPENED_EVENT } from "./types.ts";

export const RECENT_EVENTS_LIMIT = 50;
export const MAX_JSON_BYTES = 2 * 1024 * 1024;
/** Cabeçalho exigido pela guarda do proxy local (ver `apps/dashboard/proxyGuard.ts`). */
export const DASHBOARD_REQUEST_HEADERS = { "x-agentes-dashboard": "1" } as const;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type TimerId = ReturnType<typeof setTimeout>;

export interface RuntimeProviderOptions {
  /** Prefixo do proxy (mesma origem), ex.: `/runtime-api`. */
  baseUrl: string;
  fetch?: FetchLike;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => TimerId;
  clearTimer?: (id: TimerId) => void;
  /** Sem resposta ou mensagem SSE por este tempo → reconectar (padrão 45 s, 3 batimentos). */
  heartbeatTimeoutMs?: number;
  maxBackoffMs?: number;
  /** Intervalo mínimo entre atualizações de status/eventos disparadas por batimento. */
  refreshIntervalMs?: number;
}

class RuntimeHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

export class RuntimeAgentProvider implements DashboardDataProvider {
  #state: DashboardData;
  readonly #listeners = new Set<() => void>();
  readonly #options: Required<Omit<RuntimeProviderOptions, "fetch">> & { fetch: FetchLike };
  #controller: AbortController | null = null;
  #retryTimer: TimerId | null = null;
  #watchdog: TimerId | null = null;
  #attempts = 0;
  #started = false;
  #lastRefreshMs = 0;
  #refreshing = false;
  /** Assinantes dos eventos de chat do mesmo stream (ADR 0003, seção 10: sem segundo stream). */
  readonly #chatListeners = new Set<(event: { name: string; data: unknown }) => void>();

  constructor(options: RuntimeProviderOptions) {
    this.#options = {
      baseUrl: options.baseUrl.replace(/\/$/, ""),
      fetch: options.fetch ?? ((input, init) => fetch(input, init)),
      now: options.now ?? (() => Date.now()),
      setTimer: options.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: options.clearTimer ?? ((id) => clearTimeout(id)),
      heartbeatTimeoutMs: options.heartbeatTimeoutMs ?? 45_000,
      maxBackoffMs: options.maxBackoffMs ?? 30_000,
      refreshIntervalMs: options.refreshIntervalMs ?? 10_000,
    };
    this.#state = {
      source: "local",
      connection: "connecting",
      agents: emptyAgentSnapshot("runtime"),
      agentsAreLastKnown: false,
      health: null,
      events: { kind: "unavailable" },
      lastUpdatedAt: null,
      lastHeartbeatAt: null,
      healthUpdatedAt: null,
      history: null,
      message: null,
    };
  }

  getState = (): DashboardData => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * `chat.message` e `task.updated` recebidos no stream (só chegam com o chat ligado, quando o
   * proxy abre o stream com o token de escrita). O dado é JSON ainda não validado: quem assina
   * valida pelo contrato. Erro de um assinante não derruba o stream.
   */
  subscribeChatEvents = (listener: (event: { name: string; data: unknown }) => void): (() => void) => {
    this.#chatListeners.add(listener);
    return () => this.#chatListeners.delete(listener);
  };

  start(): void {
    if (this.#started) return;
    this.#started = true;
    void this.#connect();
  }

  stop(): void {
    this.#started = false;
    this.#controller?.abort();
    this.#controller = null;
    if (this.#retryTimer) this.#options.clearTimer(this.#retryTimer);
    this.#clearWatchdog();
    this.#retryTimer = null;
  }

  #isCurrent(controller: AbortController): boolean {
    return this.#started && this.#controller === controller;
  }

  #update(change: Partial<DashboardData>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  #nowIso(): string {
    return new Date(this.#options.now()).toISOString();
  }

  #clearWatchdog(): void {
    if (this.#watchdog) this.#options.clearTimer(this.#watchdog);
    this.#watchdog = null;
  }

  #armWatchdog(controller: AbortController): void {
    this.#clearWatchdog();
    this.#watchdog = this.#options.setTimer(() => controller.abort(), this.#options.heartbeatTimeoutMs);
  }

  async #getJson(path: string, signal: AbortSignal): Promise<unknown> {
    const response = await this.#options.fetch(`${this.#options.baseUrl}${path}`, {
      signal,
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json", ...DASHBOARD_REQUEST_HEADERS },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new RuntimeHttpError(response.status);
    }
    return JSON.parse(await readTextLimited(response, MAX_JSON_BYTES)) as unknown;
  }

  async #refreshStatusAndEvents(controller: AbortController): Promise<void> {
    this.#lastRefreshMs = this.#options.now();
    // 1.0 (padrão) ou 2.0 (chat ativo; ADR 0003, seção 12.2). Qualquer outra versão é recusada.
    const status = parseLocalRuntimeStatus(await this.#getJson("/api/status", controller.signal));
    const after = Math.max(0, status.events.stored - RECENT_EVENTS_LIMIT);
    const page = parseEventsPage(await this.#getJson(`/api/events?after=${after}&limit=${RECENT_EVENTS_LIMIT}`, controller.signal));
    if (!this.#isCurrent(controller)) return;
    this.#update({
      health: healthFromStatus(status),
      events: { kind: "real", total: page.total, items: eventItemsFromStored(page.events) },
      lastUpdatedAt: this.#nowIso(),
      healthUpdatedAt: this.#nowIso(),
    });
  }

  #applySnapshot(controller: AbortController, snapshot: AgentsSnapshotDto): void {
    if (!this.#isCurrent(controller)) return;
    this.#update({ agents: toAgentSnapshot("runtime", snapshot.updatedAt, snapshot.agents), agentsAreLastKnown: false, lastUpdatedAt: this.#nowIso() });
  }

  async #connect(): Promise<void> {
    if (!this.#started) return;
    const controller = new AbortController();
    this.#controller = controller;
    // O tempo-limite vale também para a fase REST (revisão C-03).
    this.#armWatchdog(controller);
    this.#update({ connection: this.#attempts === 0 && this.#state.agents.agents.length === 0 ? "connecting" : "reconnecting" });
    try {
      this.#applySnapshot(controller, parseAgentsSnapshot(await this.#getJson("/api/state", controller.signal), CATALOG_IDS));
      await this.#refreshStatusAndEvents(controller);
      await this.#readStream(controller);
      throw new Error("stream encerrado");
    } catch (error) {
      // Sempre encerra a conexão HTTP desta tentativa (stream e atualizações em
      // andamento): sem isso um dado fora do contrato deixaria o stream aberto,
      // ocupando uma vaga de SSE no runtime a cada nova tentativa (revisão C2-02).
      controller.abort();
      // Conexão antiga (após stop()/start() ou reconexão): não toca no estado atual (revisão C-01).
      if (!this.#isCurrent(controller)) return;
      this.#controller = null;
      this.#scheduleRetry(error);
    }
  }

  async #readStream(controller: AbortController): Promise<void> {
    const response = await this.#options.fetch(`${this.#options.baseUrl}/api/events/stream`, {
      signal: controller.signal,
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "text/event-stream", ...DASHBOARD_REQUEST_HEADERS },
    });
    if (!response.ok || !response.body) throw new RuntimeHttpError(response.status);
    if (!this.#isCurrent(controller)) return;
    this.#attempts = 0;
    this.#update({ connection: "online", message: null });
    this.#armWatchdog(controller);
    // O status inicial foi lido antes de o stream abrir (streams ativos = 0);
    // atualiza logo em seguida para o painel refletir a conexão atual.
    this.#refreshInBackground(controller);
    // F4: (re)conexão — eventos perdidos enquanto o stream esteve fechado são relidos por quem assina.
    for (const listener of [...this.#chatListeners]) {
      try {
        listener({ name: STREAM_OPENED_EVENT, data: null });
      } catch {
        // Assinante com erro não interfere no stream.
      }
    }
    const parser = createSseParser(
      (message) => {
        if (!this.#isCurrent(controller)) return;
        this.#armWatchdog(controller);
        if (message.event === SSE_EVENT_NAMES.agentsSnapshot) {
          this.#applySnapshot(controller, parseAgentsSnapshot(JSON.parse(message.data), CATALOG_IDS));
        } else if (message.event === SSE_EVENT_NAMES.chatMessage || message.event === SSE_EVENT_NAMES.taskUpdated || message.event === SSE_EVENT_NAMES.executionUpdated) {
          let data: unknown;
          try {
            data = JSON.parse(message.data);
          } catch {
            return;
          }
          for (const listener of [...this.#chatListeners]) {
            try {
              listener({ name: message.event, data });
            } catch {
              // Assinante com erro não interfere no stream.
            }
          }
        } else if (message.event === SSE_EVENT_NAMES.heartbeat) {
          this.#update({ lastHeartbeatAt: this.#nowIso() });
          if (this.#options.now() - this.#lastRefreshMs >= this.#options.refreshIntervalMs) this.#refreshInBackground(controller);
        }
      },
      () => controller.abort(),
    );
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      parser.push(value);
    }
  }

  /** Atualiza status e eventos sem bloquear o stream. Falha não derruba o stream (revisão C-04). */
  #refreshInBackground(controller: AbortController): void {
    if (this.#refreshing) return;
    this.#refreshing = true;
    this.#refreshStatusAndEvents(controller)
      .then(() => {
        if (this.#isCurrent(controller) && this.#state.message !== null) this.#update({ message: null });
      })
      .catch(() => {
        if (this.#isCurrent(controller)) this.#update({ message: "Falha ao atualizar status ou eventos; nova tentativa no próximo batimento." });
      })
      .finally(() => {
        this.#refreshing = false;
      });
  }

  #scheduleRetry(error: unknown): void {
    this.#clearWatchdog();
    if (this.#retryTimer) this.#options.clearTimer(this.#retryTimer);
    this.#attempts += 1;
    const unauthorized = error instanceof RuntimeHttpError && (error.status === 401 || error.status === 403);
    const delay = unauthorized ? this.#options.maxBackoffMs : Math.min(1000 * 2 ** (this.#attempts - 1), this.#options.maxBackoffMs);
    const seconds = Math.round(delay / 1000);
    this.#update({
      connection: unauthorized ? "misconfigured" : "offline",
      agentsAreLastKnown: this.#state.agents.agents.length > 0,
      message: unauthorized
        ? `O runtime ou o proxy local recusou o pedido. Defina AGENTES_RUNTIME_TOKEN (o mesmo do runtime) antes de "npm run dev:local". Nova tentativa em ${seconds} s.`
        : `Runtime local indisponível ou conexão interrompida. Nova tentativa em ${seconds} s.`,
    });
    this.#retryTimer = this.#options.setTimer(() => {
      this.#retryTimer = null;
      void this.#connect();
    }, delay);
  }
}
