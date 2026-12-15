/**
 * Event Store em memória, somente de acréscimo (append-only).
 *
 * Cada evento é validado pelo contrato (`packages/contracts`) antes de ser
 * aceito; reentregas idênticas são ignoradas e conflitos são rejeitados sem
 * alterar o estado. Há limite de capacidade: ao atingi-lo, novos eventos são
 * recusados (falha fechada), nunca descartados em silêncio; uma reentrega
 * idêntica continua sendo respondida como `duplicate`. A interface é a
 * mesma que uma futura implementação em PostgreSQL deverá cumprir.
 *
 * Caminho estagiado da 5A (ADR 0003 rev. 6, seção 4.2): `stageBatch` valida e
 * registra um lote inteiro numa bifurcação do tracker, sem efeito visível;
 * `publish` do lote só troca referências (acrescenta as entradas congeladas e
 * substitui o tracker); `restore` volta ao estado anterior; `notifyPublished`
 * chama os assinantes depois da publicação integral da unidade. `append` não
 * muda e continua disponível para os demais produtores.
 */

import { cloneJson, ContractError, createVersionTracker, jsonEqual, validateEventEnvelope } from "../../../../packages/contracts/src/index.ts";
import type { EventEnvelope, ForkableVersionTracker, RegisterResult, VersionTracker } from "../../../../packages/contracts/src/index.ts";
import type { StagedChange } from "../storage/unitOfWork.ts";

export interface StoredEvent {
  /** Sequência local (1, 2, 3…), na ordem de gravação. */
  sequence: number;
  /** Momento da gravação pelo runtime (RFC 3339, UTC). */
  recordedAt: string;
  /**
   * Resultado NO MOMENTO DA GRAVAÇÃO: `pending` quando a versão chegou fora de
   * ordem. O registro é imutável e não é atualizado quando a lacuna é preenchida;
   * o estado atual do agregado é a maior versão contígua gravada.
   */
  status: "accepted" | "pending";
  event: EventEnvelope;
}

export type AppendResult =
  | { ok: true; result: RegisterResult; stored: StoredEvent | null }
  | { ok: false; error: string };

/** Lote estagiado: entradas congeladas com as próximas sequências e a bifurcação do tracker. */
export interface StagedEventBatch extends StagedChange {
  readonly store: "events";
  readonly entries: readonly StoredEvent[];
}

export type StageBatchResult =
  | { ok: true; staged: StagedEventBatch }
  | { ok: false; code: "invalid-event" | "event-capacity-exceeded"; error: string };

export interface EventStore {
  append(event: unknown): AppendResult;
  /** Estagia um lote novo (todas as versões contíguas e inéditas); nada fica visível. */
  stageBatch(events: readonly unknown[]): StageBatchResult;
  /** Chama os assinantes com as entradas de um lote já publicado. */
  notifyPublished(staged: StagedEventBatch): void;
  /** Contador de publicações (append e lotes). */
  rev(): number;
  list(options?: { after?: number; limit?: number }): StoredEvent[];
  size(): number;
  subscribe(listener: (stored: StoredEvent) => void): () => void;
}

export const MAX_LIST_LIMIT = 500;
/** Tamanho máximo de um evento serializado: impede que um produtor esgote a memória com poucos eventos. */
export const MAX_EVENT_BYTES = 64 * 1024;

export function createInMemoryEventStore(options: { maxEvents: number; now?: () => Date }): EventStore {
  return createEventStoreObservingRegister(options, () => {});
}

/**
 * Envolve um tracker recém-criado: `beforeRegister` roda antes de cada `register`.
 * Recebe o tracker como argumento para que a fábrica não guarde nenhuma referência
 * nomeada ao tracker real (só o invólucro é alcançável a partir de `append`).
 */
function observeRegister(inner: VersionTracker, beforeRegister: () => void): VersionTracker {
  return Object.freeze({
    register(candidate: unknown): RegisterResult {
      beforeRegister();
      return inner.register(candidate);
    },
  });
}

/**
 * @internal Somente para testes (revisão de segurança A-B6, F2 e C2): `onRegister` é
 * chamado, sem argumentos, imediatamente antes de cada `tracker.register`, que não é
 * visível pela interface `EventStore`. O tracker é sempre o real, criado aqui. O
 * observador não recebe o evento nem o tracker, seus erros são ignorados (asserções
 * não devem ficar dentro dele) e um `append` no mesmo store durante a observação é
 * recusado (falha fechada contra reentrância). `@internal` é só documentação: a função
 * continua exportada. Um teste estático detecta usos literais do nome em
 * `apps/runtime/src` fora deste arquivo (proteção contra regressão, não controle de acesso).
 */
export function createEventStoreObservingRegister(options: { maxEvents: number; now?: () => Date }, onRegister: () => void): EventStore {
  // C1: lido uma única vez e validado; um getter ou uma alteração posterior do objeto
  // `options` não muda o limite. Falha fechada na criação: com `NaN`,
  // `events.length >= maxEvents` nunca seria verdadeiro e o limite deixaria de existir.
  const maxEvents: unknown = options.maxEvents;
  if (typeof maxEvents !== "number" || !Number.isSafeInteger(maxEvents) || maxEvents < 0) {
    throw new RangeError("maxEvents precisa ser um inteiro maior ou igual a 0");
  }
  let observing = false;
  // Tracker publicado: substituído pela bifurcação de um lote publicado e restaurado
  // se a unidade falhar. O observador de testes continua sem acesso a ele.
  let published: ForkableVersionTracker = createVersionTracker();
  let rev = 0;
  const tracker = observeRegister({ register: (candidate: unknown) => published.register(candidate) }, () => {
    observing = true;
    try {
      onRegister();
    } catch {
      // O observador nunca interfere no registro.
    } finally {
      observing = false;
    }
  });
  const events: StoredEvent[] = [];
  const listeners = new Set<(stored: StoredEvent) => void>();
  /** Lotes emitidos por este store e se estão publicados (lote alheio nunca notifica). */
  const publishedFlags = new WeakMap<StagedEventBatch, () => boolean>();
  const now = options.now ?? (() => new Date());

  /**
   * Armazenamento cheio (revisão A-B6): valida o envelope e procura, em `events`,
   * o mesmo `(source, event_id)`. Igual → `duplicate`; diferente → erro de
   * integridade; ausente → capacidade. NÃO chama `tracker.register`, que
   * memoriza o evento: um evento recusado por capacidade nunca pode passar a
   * constar como já recebido. `events` contém exatamente os eventos que o
   * tracker conhece (aceitos e pendentes são gravados; duplicatas, nunca).
   */
  function appendWhenFull(parsed: unknown): AppendResult {
    try {
      validateEventEnvelope(parsed);
      const event = parsed as EventEnvelope;
      const existing = events.find((stored) => stored.event.source === event.source && stored.event.event_id === event.event_id);
      if (!existing) return { ok: false, error: "capacidade do Event Store atingida" };
      if (!jsonEqual(existing.event, event)) return { ok: false, error: "Mesmo event_id recebido com conteúdo diferente" };
      return { ok: true, result: "duplicate", stored: null };
    } catch (error) {
      return { ok: false, error: error instanceof ContractError ? error.message : "evento inválido" };
    }
  }

  return Object.freeze({
    append(candidate: unknown): AppendResult {
      // Reentrância pelo observador de testes: a capacidade e a sequência do append em
      // curso já foram calculadas; aceitar outro append agora as invalidaria.
      if (observing) return { ok: false, error: "append reentrante durante a observação do registro" };
      // O objeto recebido é lido UMA vez (JSON.stringify); tudo o mais usa a cópia
      // reconstruída: o que é medido, validado, deduplicado e gravado é o mesmo dado.
      // Getters, toJSON, NaN/Infinity e objetos não JSON não conseguem divergir.
      let serialized: string | undefined;
      let parsed: unknown;
      try {
        serialized = JSON.stringify(candidate);
        if (serialized === undefined) return { ok: false, error: "evento ausente ou não serializável como JSON" };
        if (Buffer.byteLength(serialized, "utf8") > MAX_EVENT_BYTES) return { ok: false, error: `evento maior que ${MAX_EVENT_BYTES} bytes` };
        parsed = JSON.parse(serialized);
      } catch {
        return { ok: false, error: "evento não serializável como JSON" };
      }
      if (events.length >= maxEvents) return appendWhenFull(parsed);
      // Preparar tudo o que pode falhar ANTES de registrar no tracker (que memoriza o evento).
      let stored: StoredEvent;
      try {
        stored = Object.freeze({ sequence: events.length + 1, recordedAt: now().toISOString(), status: "accepted" as const, event: cloneJson(parsed as EventEnvelope) });
      } catch {
        return { ok: false, error: "evento não pôde ser copiado" };
      }
      let result: RegisterResult;
      try {
        result = tracker.register(parsed);
      } catch (error) {
        return { ok: false, error: error instanceof ContractError ? error.message : "evento inválido" };
      }
      if (result === "duplicate") return { ok: true, result, stored: null };
      stored = Object.freeze({ ...stored, status: result });
      events.push(stored);
      rev += 1;
      for (const listener of listeners) {
        try {
          listener(cloneJson(stored));
        } catch {
          // Um assinante com erro não interrompe a gravação nem os demais assinantes.
        }
      }
      return { ok: true, result, stored: cloneJson(stored) };
    },

    stageBatch(candidates: readonly unknown[]): StageBatchResult {
      const invalid = (error: string): StageBatchResult => ({ ok: false, code: "invalid-event", error });
      if (observing) return invalid("lote reentrante durante a observação do registro");
      if (!Array.isArray(candidates) || candidates.length === 0) return invalid("lote vazio");
      if (events.length + candidates.length > maxEvents) return { ok: false, code: "event-capacity-exceeded", error: "capacidade do Event Store atingida" };
      const stagedRev = rev;
      const previousTracker = published;
      const previousLength = events.length;
      const fork = published.fork();
      const recordedAt = now().toISOString();
      const entries: StoredEvent[] = [];
      for (const candidate of candidates) {
        let parsed: EventEnvelope;
        try {
          const serialized = JSON.stringify(candidate);
          if (serialized === undefined) return invalid("evento ausente ou não serializável como JSON");
          if (Buffer.byteLength(serialized, "utf8") > MAX_EVENT_BYTES) return invalid(`evento maior que ${MAX_EVENT_BYTES} bytes`);
          parsed = JSON.parse(serialized) as EventEnvelope;
        } catch {
          return invalid("evento não serializável como JSON");
        }
        let result: RegisterResult;
        try {
          result = fork.register(parsed);
        } catch (error) {
          return invalid(error instanceof ContractError ? error.message : "evento inválido");
        }
        // Lote de planejamento: só eventos inéditos e contíguos (nada pendente nem repetido).
        if (result !== "accepted") return invalid(`evento do lote não aceito: ${result}`);
        entries.push(Object.freeze({ sequence: previousLength + entries.length + 1, recordedAt, status: "accepted" as const, event: cloneJson(parsed) }));
      }
      const frozenEntries = Object.freeze(entries);
      let isPublished = false;
      const staged: StagedEventBatch = Object.freeze({
        store: "events" as const,
        rev: stagedRev,
        entries: frozenEntries,
        currentRev: () => rev,
        publish(): void {
          if (rev !== stagedRev || events.length !== previousLength) throw new Error("estado do Event Store mudou desde o estágio");
          events.push(...frozenEntries);
          published = fork;
          rev = stagedRev + 1;
          isPublished = true;
        },
        restore(): void {
          events.length = previousLength;
          published = previousTracker;
          rev = stagedRev;
          isPublished = false;
        },
      });
      publishedFlags.set(staged, () => isPublished);
      return { ok: true, staged };
    },

    notifyPublished(staged: StagedEventBatch): void {
      if (publishedFlags.get(staged)?.() !== true) return;
      for (const stored of staged.entries) {
        for (const listener of listeners) {
          try {
            listener(cloneJson(stored));
          } catch {
            // Um assinante com erro não interrompe os demais.
          }
        }
      }
    },

    rev: () => rev,

    list({ after = 0, limit = 100 } = {}): StoredEvent[] {
      const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), MAX_LIST_LIMIT);
      const start = Math.max(0, Math.trunc(after));
      return events.slice(start, start + safeLimit).map((stored) => cloneJson(stored));
    },

    size: () => events.length,

    subscribe(listener: (stored: StoredEvent) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}
