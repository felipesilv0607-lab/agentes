/**
 * IdempotencyStore em memória (ADR 0003 rev. 6, seção 5.4): `(rota, chave) →
 * hash do corpo + resposta 2xx`, validade de 15 minutos, até 1 000 entradas.
 * Entradas expiradas são removidas no estágio; nada mais é removido. Só
 * respostas 2xx são gravadas (quem chama decide). Cópia na escrita, como os
 * demais armazenamentos da Unit of Work.
 */

import { createHash } from "node:crypto";
import { cloneJson } from "../../../../packages/contracts/src/index.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { StagedChange } from "../storage/unitOfWork.ts";

export const IDEMPOTENCY_TTL_MS = 15 * 60 * 1000;
export const MAX_IDEMPOTENCY_ENTRIES = 1000;

interface Entry {
  readonly hash: string;
  readonly response: unknown;
  readonly expiresAt: number;
}

export type IdempotencyLookup = { kind: "miss" } | { kind: "hit"; response: unknown } | { kind: "reused" };

export interface StagedIdempotency extends StagedChange {
  readonly store: "idempotency";
}

export interface IdempotencyStore {
  lookup(scope: string, key: string, hash: string, nowMs: number): IdempotencyLookup;
  stagePut(scope: string, key: string, hash: string, response: unknown, nowMs: number): StagedIdempotency;
  size(): number;
  rev(): number;
}

/** Hash estável do corpo (e, no cancelamento, do `If-Match`), sem guardar o corpo. */
export function requestHash(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

const entryKey = (scope: string, key: string): string => `${scope}\u0000${key}`;

/** Entrada reidratada do journal (Bloco 7). */
export interface IdempotencySeedEntry {
  readonly key: string;
  readonly hash: string;
  readonly response: unknown;
  readonly expiresAt: number;
}

/**
 * `seed`: entradas do journal (última por chave); as já expiradas em `nowMs` são
 * descartadas, como no estágio. Acima do limite → a inicialização falha.
 */
export function createIdempotencyStore(seed?: { readonly entries: readonly IdempotencySeedEntry[]; readonly nowMs: number }): IdempotencyStore {
  let entries: ReadonlyMap<string, Entry> = new Map();
  if (seed) {
    const loaded = new Map<string, Entry>();
    for (const entry of seed.entries) {
      if (typeof entry.key !== "string" || typeof entry.hash !== "string" || !Number.isSafeInteger(entry.expiresAt)) throw new RangeError("journal: idempotência persistida malformada");
      if (entry.expiresAt > seed.nowMs) loaded.set(entry.key, Object.freeze({ hash: entry.hash, response: Object.freeze(cloneJson(entry.response)), expiresAt: entry.expiresAt }));
    }
    if (loaded.size > MAX_IDEMPOTENCY_ENTRIES) throw new RangeError("journal: idempotência persistida acima do limite");
    entries = loaded;
  }
  let rev = 0;

  return Object.freeze<IdempotencyStore>({
    lookup(scope, key, hash, nowMs) {
      const entry = entries.get(entryKey(scope, key));
      if (!entry || entry.expiresAt <= nowMs) return { kind: "miss" as const };
      if (entry.hash !== hash) return { kind: "reused" as const };
      return { kind: "hit" as const, response: cloneJson(entry.response) };
    },

    stagePut(scope, key, hash, response, nowMs) {
      const next = new Map<string, Entry>();
      for (const [name, entry] of entries) if (entry.expiresAt > nowMs) next.set(name, entry);
      const entry: Entry = Object.freeze({ hash, response: Object.freeze(cloneJson(response)), expiresAt: nowMs + IDEMPOTENCY_TTL_MS });
      next.set(entryKey(scope, key), entry);
      if (next.size > MAX_IDEMPOTENCY_ENTRIES) throw new ChatError("idempotency-capacity-exceeded", 503);
      const previous = entries;
      const stagedRev = rev;
      return Object.freeze({
        store: "idempotency" as const,
        rev: stagedRev,
        journal: Object.freeze([{ op: "idempotency" as const, key: entryKey(scope, key), hash, response: entry.response, expiresAt: entry.expiresAt }]),
        currentRev: () => rev,
        publish(): void {
          if (rev !== stagedRev || entries !== previous) throw new Error("IdempotencyStore mudou desde o estágio");
          entries = next;
          rev = stagedRev + 1;
        },
        restore(): void {
          entries = previous;
          rev = stagedRev;
        },
      });
    },

    size: () => entries.size,
    rev: () => rev,
  });
}
