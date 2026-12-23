/**
 * Controle de versão por agregado (docs/event-contract.md): deduplicação por
 * `(source, event_id)`, versões sequenciais por `(source, aggregate.type,
 * aggregate.id)` e eventos fora de ordem mantidos como pendentes.
 * Extraído de `scripts/contract.test.mjs`, sem mudança de comportamento.
 */

import { ensure, validateEventEnvelope } from "./events.ts";
import type { EventEnvelope } from "./events.ts";

export type RegisterResult = "accepted" | "pending" | "duplicate";

export interface VersionTracker {
  register(event: unknown): RegisterResult;
}

/**
 * Tracker com bifurcação (ADR 0003, seção 4.2, e achado K7): `fork()` devolve um
 * tracker independente com o mesmo estado. Registrar na cópia nunca altera o
 * original, inclusive em agregado já existente (nova versão, pendência ou
 * preenchimento de lacuna). Os eventos guardados são congelados no registro e
 * por isso podem ser compartilhados entre original e cópia sem serem copiados.
 */
export interface ForkableVersionTracker extends VersionTracker {
  fork(): ForkableVersionTracker;
}

/** Congela em profundidade um valor JSON recém-copiado (que não é compartilhado com ninguém). */
function deepFreezeJson<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) deepFreezeJson(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * Cópia profunda de dados JSON (objetos simples, listas e primitivos).
 *
 * As chaves são definidas com `Object.defineProperty`, nunca por atribuição:
 * `copy["__proto__"] = x` trocaria o protótipo da cópia em vez de criar a chave,
 * e o dado gravado deixaria de ser igual ao validado (revisão R-04: a chave
 * sumia do evento gravado e uma reentrega idêntica virava "conflito").
 */
export function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => cloneJson(item)) as T;
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      Object.defineProperty(copy, key, { value: cloneJson(item), enumerable: true, writable: true, configurable: true });
    }
    return copy as T;
  }
  return value;
}

/**
 * Igualdade estrita de dados JSON: mesmas chaves próprias (inclusive com valor
 * `undefined`), mesmos tipos e mesmos valores, sem depender da ordem das chaves.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => jsonEqual(item, b[index]));
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  const recordA = a as Record<string, unknown>;
  const recordB = b as Record<string, unknown>;
  return keysA.every((key) => Object.hasOwn(recordB, key) && jsonEqual(recordA[key], recordB[key]));
}

interface AggregateState {
  currentVersion: number;
  versions: Map<number, EventEnvelope>;
  pending: Map<number, EventEnvelope>;
}

export function createVersionTracker(): ForkableVersionTracker {
  return trackerFrom(new Map(), new Map());
}

/**
 * Monta um tracker sobre índices que passam a ser exclusivamente dele. Os eventos
 * dentro dos índices são congelados e podem ser compartilhados; os `Map`s e os
 * `AggregateState` nunca são.
 */
function trackerFrom(aggregates: Map<string, AggregateState>, eventsById: Map<string, EventEnvelope>): ForkableVersionTracker {
  function fork(): ForkableVersionTracker {
    const aggregatesCopy = new Map<string, AggregateState>();
    for (const [key, state] of aggregates) {
      aggregatesCopy.set(key, { currentVersion: state.currentVersion, versions: new Map(state.versions), pending: new Map(state.pending) });
    }
    return trackerFrom(aggregatesCopy, new Map(eventsById));
  }

  function register(candidate: unknown): RegisterResult {
    validateEventEnvelope(candidate);
    const event = candidate as EventEnvelope;
    const eventKey = JSON.stringify([event.source, event.event_id]);
    const existingEvent = eventsById.get(eventKey);
    if (existingEvent) {
      ensure(jsonEqual(existingEvent, event), "Mesmo event_id recebido com conteúdo diferente");
      return "duplicate";
    }

    const key = JSON.stringify([event.source, event.aggregate.type, event.aggregate.id]);
    const aggregate = aggregates.get(key) ?? { currentVersion: 0, versions: new Map(), pending: new Map() };
    const version = event.aggregate.version;

    ensure(!aggregate.versions.has(version), `Conflito: aggregate version ${version} já foi registrada`);
    ensure(!aggregate.pending.has(version), `Conflito: aggregate version ${version} já está pendente`);
    ensure(version > aggregate.currentVersion, "Versão antiga ou inválida");

    const result: RegisterResult = version > aggregate.currentVersion + 1 ? "pending" : "accepted";

    // Commit das estruturas somente depois de todas as validações. Uma única cópia
    // congelada serve aos índices: ninguém fora do tracker tem referência a ela.
    const stored = deepFreezeJson(cloneJson(event));
    if (!aggregates.has(key)) aggregates.set(key, aggregate);
    eventsById.set(eventKey, stored);

    if (result === "pending") {
      aggregate.pending.set(version, stored);
      return result;
    }

    aggregate.versions.set(version, stored);
    aggregate.currentVersion = version;
    while (aggregate.pending.has(aggregate.currentVersion + 1)) {
      const nextVersion = aggregate.currentVersion + 1;
      const nextEvent = aggregate.pending.get(nextVersion) as EventEnvelope;
      aggregate.pending.delete(nextVersion);
      aggregate.versions.set(nextVersion, nextEvent);
      aggregate.currentVersion = nextVersion;
    }
    return result;
  }

  return Object.freeze({ register, fork });
}
