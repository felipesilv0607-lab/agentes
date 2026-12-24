/**
 * Fonte PUBLICADO: último snapshot público validado, lido do repositório de
 * dados (GitHub Pages), somente leitura e sem credenciais.
 *
 * - `latest.json` e `index.json` são tratados como não confiáveis: limite de
 *   tamanho e parser estrito do contrato antes de qualquer uso;
 * - o estado exibido é SEMPRE o último estado conhecido, nunca o atual;
 * - se o snapshot for mais antigo que `staleAfterSeconds`, o runtime é exibido
 *   como offline;
 * - falha de leitura não é preenchida com dados simulados: o último snapshot
 *   válido continua na tela (se houver) e o aviso explica a situação.
 */

import {
  MAX_PUBLIC_INDEX_BYTES,
  MAX_PUBLIC_SNAPSHOT_BYTES,
  parsePublicSnapshot,
  parsePublicSnapshotIndex,
} from "../../../../../packages/contracts/src/index.ts";
import type { PublicSnapshotDto } from "../../../../../packages/contracts/src/index.ts";
import { eventItemsFromSnapshot, healthFromSnapshot } from "./health.ts";
import { readTextLimited } from "./http.ts";
import { ageSeconds, CATALOG_IDS, emptyAgentSnapshot, formatDateTime, toAgentSnapshot } from "./mapping.ts";
import type { DashboardData, DashboardDataProvider } from "./types.ts";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type TimerId = ReturnType<typeof setTimeout>;

/** Janela padrão de atualidade: além dela, o runtime é considerado offline. */
export const DEFAULT_STALE_AFTER_SECONDS = 60 * 60;

export interface PublishedProviderOptions {
  /** URL base do repositório de dados publicado (https). */
  baseUrl: string;
  fetch?: FetchLike;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => TimerId;
  clearTimer?: (id: TimerId) => void;
  pollMs?: number;
  staleAfterSeconds?: number;
}

/** Folga para o relógio do navegador atrás do Publisher (revisão cruzada, M-2). */
const FUTURE_TOLERANCE_MS = 10 * 60_000;

export class PublishedSnapshotProvider implements DashboardDataProvider {
  #state: DashboardData;
  readonly #listeners = new Set<() => void>();
  readonly #options: Required<Omit<PublishedProviderOptions, "fetch">> & { fetch: FetchLike };
  #timer: TimerId | null = null;
  #started = false;
  #latest: PublicSnapshotDto | null = null;

  constructor(options: PublishedProviderOptions) {
    this.#options = {
      baseUrl: options.baseUrl.replace(/\/+$/, ""),
      fetch: options.fetch ?? ((input, init) => fetch(input, init)),
      now: options.now ?? (() => Date.now()),
      setTimer: options.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: options.clearTimer ?? ((id) => clearTimeout(id)),
      pollMs: options.pollMs ?? 5 * 60_000,
      staleAfterSeconds: options.staleAfterSeconds ?? DEFAULT_STALE_AFTER_SECONDS,
    };
    this.#state = {
      source: "published",
      connection: "connecting",
      agents: emptyAgentSnapshot("published"),
      agentsAreLastKnown: true,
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

  start(): void {
    if (this.#started) return;
    this.#started = true;
    void this.refresh();
  }

  stop(): void {
    this.#started = false;
    if (this.#timer) this.#options.clearTimer(this.#timer);
    this.#timer = null;
  }

  #update(change: Partial<DashboardData>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  async #getJson(name: string, maxBytes: number): Promise<unknown> {
    const response = await this.#options.fetch(`${this.#options.baseUrl}/${name}`, {
      cache: "no-store",
      credentials: "omit",
      headers: { accept: "application/json" },
      // Sem resposta em 15 s: falha (o último snapshot válido continua; revisão C2-07).
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`HTTP ${response.status}`);
    }
    // Leitura interrompida ao passar do limite, mesmo sem content-length (revisão S-05).
    return JSON.parse(await readTextLimited(response, maxBytes)) as unknown;
  }

  /** Conexão derivada da idade do snapshot: dentro da janela = online na publicação; fora = offline. */
  #connectionFor(snapshot: PublicSnapshotDto): DashboardData["connection"] {
    const age = ageSeconds(snapshot.publishedAt, this.#options.now());
    return age !== null && age <= this.#options.staleAfterSeconds ? "online" : "offline";
  }

  async refresh(): Promise<void> {
    if (this.#timer) this.#options.clearTimer(this.#timer);
    this.#timer = null;
    const messages: string[] = [];
    try {
      const snapshot = parsePublicSnapshot(await this.#getJson("latest.json", MAX_PUBLIC_SNAPSHOT_BYTES), CATALOG_IDS);
      // Revisão da PR #3, B4: snapshot mais antigo que o já exibido (cache velho da CDN, reenvio)
      // não substitui o mais novo; o painel nunca volta no tempo.
      // Revisão cruzada, M-2: data no futuro (relógio errado do Publisher, envio indevido) não é
      // exibida nem guardada como "mais recente" (senão travaria o anti-retrocesso). Tolerância: 10 min.
      if (Date.parse(snapshot.publishedAt) > this.#options.now() + FUTURE_TOLERANCE_MS) {
        this.#update({
          connection: this.#latest ? this.#connectionFor(this.#latest) : "offline",
          message: "O snapshot publicado tem data no futuro e foi ignorado" + (this.#latest ? "; exibindo o último snapshot válido." : "."),
        });
      } else if (this.#latest !== null && snapshot.publishedAt < this.#latest.publishedAt) {
        this.#update({
          connection: this.#connectionFor(this.#latest),
          message: "O snapshot publicado recebido é mais antigo que o exibido; mantendo o mais recente.",
        });
      } else {
        this.#latest = snapshot;
        let history: DashboardData["history"] = null;
        try {
          const index = parsePublicSnapshotIndex(await this.#getJson("index.json", MAX_PUBLIC_INDEX_BYTES));
          history = index.entries.map((entry) => ({ publishedAt: entry.publishedAt, eventsTotal: entry.eventsTotal, agentsByStatus: { ...entry.agentsByStatus } }));
          if (index.entries[0]?.publishedAt !== snapshot.publishedAt) messages.push("O histórico (index.json) e o último snapshot (latest.json) divergem; exibindo latest.json.");
        } catch {
          messages.push("Histórico de publicações indisponível ou inválido.");
        }
        this.#update({
          connection: this.#connectionFor(snapshot),
          // Data e hora completas: um snapshot pode ter dias, e "HH:MM" sozinho seria ambíguo (revisão C-10).
          agents: toAgentSnapshot("published", snapshot.publishedAt, snapshot.agents.map((agent) => ({ ...agent, currentTask: null })), (iso) =>
            iso === null ? "Sem atividade registrada" : formatDateTime(iso),
          ),
          agentsAreLastKnown: true,
          health: healthFromSnapshot(snapshot),
          events: { kind: "real", total: snapshot.events.total, items: eventItemsFromSnapshot(snapshot) },
          lastUpdatedAt: snapshot.publishedAt,
          healthUpdatedAt: snapshot.publishedAt,
          history,
          message: messages.length > 0 ? messages.join(" ") : null,
        });
      }
    } catch {
      // Sem dados novos válidos: mantém o último snapshot válido (se houver), sem simular nada.
      this.#update({
        connection: this.#latest ? this.#connectionFor(this.#latest) : "offline",
        message: this.#latest
          ? "Não foi possível atualizar o snapshot publicado; exibindo o último snapshot válido."
          : "Snapshot publicado indisponível ou inválido.",
      });
    }
    // A nova leitura periódica também reavalia a atualidade (online → offline quando o snapshot envelhece).
    // Uma única cadeia de leituras, mesmo com stop()/start() durante uma leitura (revisão C2-07).
    if (this.#started && this.#timer === null) this.#timer = this.#options.setTimer(() => void this.refresh(), this.#options.pollMs);
  }
}
