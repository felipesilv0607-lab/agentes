/**
 * Rate limiting das rotas de escrita do chat (ADR 0003 rev. 6, seção 5.4).
 * Baldes globais (há um único token de escrita): mensagens 10/min (rajada 5),
 * conversas 20/h, cancelamentos 30/min e teto de escrita 60/min. Cada escrita
 * consome do seu balde e do teto, só se os dois tiverem saldo. Repetições
 * idempotentes também contam (a verificação é anterior à leitura do corpo).
 * Relógio injetado; sem temporizadores.
 */

export type WriteKind = "message" | "conversation" | "cancel";

export interface BucketSpec {
  capacity: number;
  perMs: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const RATE_LIMITS: Readonly<Record<WriteKind | "write", BucketSpec>> = Object.freeze({
  message: Object.freeze({ capacity: 5, perMs: 10 / MINUTE }),
  conversation: Object.freeze({ capacity: 20, perMs: 20 / HOUR }),
  cancel: Object.freeze({ capacity: 30, perMs: 30 / MINUTE }),
  write: Object.freeze({ capacity: 60, perMs: 60 / MINUTE }),
});

/** Teto de escrita por minuto: entra no invariante da idempotência (60 × 15 ≤ 1 000). */
export const WRITE_CEILING_PER_MINUTE = 60;

export type RateDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

export interface RateLimiter {
  take(kind: WriteKind, nowMs: number): RateDecision;
}

/** `limits` só para testes do teto; o runtime usa `RATE_LIMITS`. */
export function createRateLimiter(limits: Readonly<Record<WriteKind | "write", BucketSpec>> = RATE_LIMITS): RateLimiter {
  const buckets = new Map<string, { tokens: number; at: number }>();

  const level = (name: WriteKind | "write", nowMs: number): { tokens: number; at: number } => {
    const spec = limits[name];
    const bucket = buckets.get(name) ?? { tokens: spec.capacity, at: nowMs };
    // Relógio que volta não recarrega o balde.
    const elapsed = Math.max(0, nowMs - bucket.at);
    return { tokens: Math.min(spec.capacity, bucket.tokens + elapsed * spec.perMs), at: Math.max(bucket.at, nowMs) };
  };

  const wait = (name: WriteKind | "write", tokens: number): number => Math.max(1, Math.ceil((1 - tokens) / limits[name].perMs / 1000));

  return Object.freeze({
    take(kind: WriteKind, nowMs: number): RateDecision {
      const own = level(kind, nowMs);
      const ceiling = level("write", nowMs);
      if (own.tokens < 1 || ceiling.tokens < 1) {
        buckets.set(kind, own);
        buckets.set("write", ceiling);
        return { ok: false, retryAfterSeconds: Math.max(own.tokens < 1 ? wait(kind, own.tokens) : 0, ceiling.tokens < 1 ? wait("write", ceiling.tokens) : 0) };
      }
      buckets.set(kind, { tokens: own.tokens - 1, at: own.at });
      buckets.set("write", { tokens: ceiling.tokens - 1, at: ceiling.at });
      return { ok: true };
    },
  });
}
