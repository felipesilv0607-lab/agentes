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
import type { JournalCommitter } from "../storage/journal.ts";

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
  /**
   * `invalid-event`: o lote viola o contrato (erro de quem o gerou); `conflict`: o lote é válido,
   * mas não se encaixa no estado publicado (versão, duplicata ou reentrância); capacidade à parte (A6).
   */
  | { ok: false; code: "invalid-event" | "conflict" | "event-capacity-exceeded"; error: string };

export interface EventStore {
  append(event: unknown): AppendResult;
  /** Estagia um lote novo (todas as versões contíguas e inéditas); nada fica visível. */
  stageBatch(events: readonly unknown[]): StageBatchResult;
  /** Chama os assinantes com as entradas de um lote já publicado. */
  notifyPublished(staged: StagedEventBatch): void;
  /** Eventos gravados por lotes de planejamento (parte de `size()`; limite `planningReserve`). */
  planningSize(): number;
  /** Contador de publicações (append e lotes). */
  rev(): number;
  list(options?: { after?: number; limit?: number }): StoredEvent[];
  size(): number;
  subscribe(listener: (stored: StoredEvent) => void): () => void;
}

export const MAX_LIST_LIMIT = 500;
/** Tamanho máximo de um evento serializado: impede que um produtor esgote a memória com poucos eventos. */
export const MAX_EVENT_BYTES = 64 * 1024;

/**
 * A3 (ADR 0003, seção 13.5): `planningReserve` separa a capacidade. Lotes de planejamento
 * (`stageBatch`) só usam a reserva; `append` (pipeline de observabilidade) só usa o restante
 * (`maxEvents - planningReserve`). Nenhum dos dois produtores consegue esgotar o outro, o total
 * nunca passa de `maxEvents`, a sequência continua única e nada é descartado: ao atingir a sua
 * parte, o produtor recebe recusa explícita. Padrão 0: sem chat, o comportamento é o anterior.
 */
export interface EventStoreOptions {
  maxEvents: number;
  planningReserve?: number;
  now?: () => Date;
  /**
   * Bloco 7: journal durável. `append` grava antes de tornar o evento visível; falha
   * de gravação → recusa e o store entra em falha fechada (o tracker já memorizou o
   * evento) até reiniciar, quando a reprodução do journal volta a ser consistente.
   */
  journal?: JournalCommitter;
  /** Bloco 7: eventos reidratados do journal, em ordem; cada um é revalidado e re-registrado. */
  initial?: ReadonlyArray<{ readonly stored: StoredEvent; readonly origin: "append" | "planning" }>;
}

export function createInMemoryEventStore(options: EventStoreOptions): EventStore {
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
export function createEventStoreObservingRegister(options: EventStoreOptions, onRegister: () => void): EventStore {
  // C1: lido uma única vez e validado; um getter ou uma alteração posterior do objeto
  // `options` não muda o limite. Falha fechada na criação: com `NaN`,
  // `events.length >= maxEvents` nunca seria verdadeiro e o limite deixaria de existir.
  const maxEvents: unknown = options.maxEvents;
  if (typeof maxEvents !== "number" || !Number.isSafeInteger(maxEvents) || maxEvents < 0) {
    throw new RangeError("maxEvents precisa ser um inteiro maior ou igual a 0");
  }
  const planningReserve: unknown = options.planningReserve ?? 0;
  if (typeof planningReserve !== "number" || !Number.isSafeInteger(planningReserve) || planningReserve < 0 || planningReserve > maxEvents) {
    throw new RangeError("planningReserve precisa ser um inteiro entre 0 e maxEvents");
  }
  const appendCapacity = maxEvents - planningReserve;
  /** Eventos gravados por lotes publicados; os demais vieram de `append`. */
  let planningCount = 0;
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
  const journal = options.journal ?? null;
  /** Bloco 7: gravação durável falhou depois do registro no tracker → recusa tudo até reiniciar. */
  let broken = false;
  // Reidratação (Bloco 7): mesma validação e mesmo tracker de uma gravação nova; qualquer
  // divergência (sequência, contrato, status) impede a inicialização.
  for (const [index, item] of (options.initial ?? []).entries()) {
    const stored = item.stored;
    const keys = stored && typeof stored === "object" ? Object.keys(stored) : [];
    if (keys.length !== 4 || stored.sequence !== index + 1 || (stored.status !== "accepted" && stored.status !== "pending") || typeof stored.recordedAt !== "string" || !!Number.isNaN(Date.parse(stored.recordedAt))) {
      throw new RangeError("journal: evento persistido fora de ordem ou malformado");
    }
    validateEventEnvelope(stored.event);
    if (published.register(stored.event) !== stored.status) throw new RangeError("journal: evento persistido diverge do registro");
    events.push(Object.freeze({ sequence: stored.sequence, recordedAt: stored.recordedAt, status: stored.status, event: cloneJson(stored.event) }));
    if (item.origin === "planning") planningCount += 1;
  }
  if (events.length > maxEvents) throw new RangeError("journal: eventos persistidos excedem maxEvents");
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
      if (broken) return { ok: false, error: "Event Store em falha fechada (persistência); reinicie o runtime" };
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
      if (events.length >= maxEvents || events.length - planningCount >= appendCapacity) return appendWhenFull(parsed);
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
      const visible = stored;
      const makeVisible = (): void => {
        events.push(visible);
        rev += 1;
      };
      if (journal === null) makeVisible();
      else {
        try {
          journal.commit([{ op: "events", origin: "append", entries: [visible] }], makeVisible);
        } catch {
          // COMMIT pode falhar depois de `makeVisible`: desfaz e entra em falha fechada.
          if (events[events.length - 1] === visible) {
            events.pop();
            rev -= 1;
          }
          broken = true;
          return { ok: false, error: "persistência indisponível; Event Store em falha fechada até reiniciar" };
        }
      }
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
      const conflict = (error: string): StageBatchResult => ({ ok: false, code: "conflict", error });
      if (observing) return conflict("lote reentrante durante a observação do registro");
      if (broken) return conflict("Event Store em falha fechada (persistência)");
      if (!Array.isArray(candidates) || candidates.length === 0) return invalid("lote vazio");
      if (events.length + candidates.length > maxEvents || planningCount + candidates.length > planningReserve) {
        return { ok: false, code: "event-capacity-exceeded", error: "capacidade do Event Store atingida" };
      }
      const previousPlanningCount = planningCount;
      const stagedRev = rev;
      const previousTracker = published;
      const previousLength = events.length;
      const fork = published.fork();
      const recordedAt = now().toISOString();
      const entries: StoredEvent[] = [];
      /** Eventos e agregados já vistos NESTE lote: repetição ou lacuna interna é erro de geração. */
      const batchEventIds = new Set<string>();
      const batchAggregates = new Set<string>();
      const batchVersions = new Set<string>();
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
        // A6: o contrato do envelope é verificado à parte; o que o tracker recusar depois
        // disso é conflito com o estado publicado (versão ou event_id já registrados).
        try {
          validateEventEnvelope(parsed);
        } catch (error) {
          return invalid(error instanceof ContractError ? error.message : "evento inválido");
        }
        const eventKey = `${parsed.source}\u0000${parsed.event_id}`;
        const aggregateKey = `${parsed.source}\u0000${parsed.aggregate.type}\u0000${parsed.aggregate.id}`;
        const versionKey = `${aggregateKey}\u0000${parsed.aggregate.version}`;
        if (batchEventIds.has(eventKey) || batchVersions.has(versionKey)) return invalid("evento ou versão repetidos dentro do lote");
        let result: RegisterResult;
        try {
          result = fork.register(parsed);
        } catch {
          return conflict("evento do lote em conflito com o estado publicado");
        }
        // Lote de planejamento: só eventos inéditos e contíguos (nada pendente nem repetido).
        // Lacuna dentro do próprio lote é erro de geração; contra o publicado, conflito.
        if (result === "pending" && batchAggregates.has(aggregateKey)) return invalid("versões não contíguas dentro do lote");
        if (result !== "accepted") return conflict(`evento do lote não aceito: ${result}`);
        batchEventIds.add(eventKey);
        batchAggregates.add(aggregateKey);
        batchVersions.add(versionKey);
        entries.push(Object.freeze({ sequence: previousLength + entries.length + 1, recordedAt, status: "accepted" as const, event: cloneJson(parsed) }));
      }
      const frozenEntries = Object.freeze(entries);
      let isPublished = false;
      const staged: StagedEventBatch = Object.freeze({
        store: "events" as const,
        rev: stagedRev,
        entries: frozenEntries,
        journal: Object.freeze([{ op: "events" as const, origin: "planning" as const, entries: frozenEntries }]),
        currentRev: () => rev,
        publish(): void {
          if (rev !== stagedRev || events.length !== previousLength) throw new Error("estado do Event Store mudou desde o estágio");
          events.push(...frozenEntries);
          planningCount = previousPlanningCount + frozenEntries.length;
          published = fork;
          rev = stagedRev + 1;
          isPublished = true;
        },
        restore(): void {
          // A3-1: só desfaz o próprio lote. Se algo foi gravado depois dele, recusa (a unidade
          // entra em falha fechada `restore-failed`) em vez de apagar um evento já notificado.
          const expectedLength = isPublished ? previousLength + frozenEntries.length : previousLength;
          const expectedRev = isPublished ? stagedRev + 1 : stagedRev;
          if (events.length !== expectedLength || rev !== expectedRev) throw new Error("estado do Event Store mudou desde a publicação do lote");
          events.length = previousLength;
          planningCount = previousPlanningCount;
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

    planningSize: () => planningCount,

    subscribe(listener: (stored: StoredEvent) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}
