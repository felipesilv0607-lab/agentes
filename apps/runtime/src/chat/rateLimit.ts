/**
 * Rate limiting das rotas de escrita do chat (ADR 0003 rev. 6, seção 5.4).
 * Baldes globais (há um único token de escrita): mensagens 10/min (rajada 5),
 * conversas 20/h, cancelamentos 30/min e teto de escrita 60/min. Cada escrita
 * consome do seu balde e do teto, só se os dois tiverem saldo. Repetições
 * idempotentes também contam (a verificação é anterior à leitura do corpo).
 * Relógio injetado; sem temporizadores.
 *
 * As rotas de execução (5B) têm limitador próprio (`createExecutionRateLimiter`): preparar e
 * aprovar dividem um balde, e CANCELAR tem o seu. Assim nada que se escreva no chat ou na execução
 * esgota a cota de parar uma execução (PD-10). Sem o teto de escrita, que só existe por causa do
 * cofre de idempotência, que essas rotas não usam.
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

export type ExecutionWriteKind = "start" | "cancel";

export const EXECUTION_RATE_LIMITS: Readonly<Record<ExecutionWriteKind, BucketSpec>> = Object.freeze({
  start: Object.freeze({ capacity: 30, perMs: 30 / MINUTE }),
  cancel: Object.freeze({ capacity: 30, perMs: 30 / MINUTE }),
});

export interface ExecutionRateLimiter {
  take(kind: ExecutionWriteKind, nowMs: number): RateDecision;
}

/** Consome um crédito de TODOS os baldes pedidos, ou de nenhum. */
function createBuckets<K extends string>(limits: Readonly<Record<K, BucketSpec>>): (names: readonly K[], nowMs: number) => RateDecision {
  const buckets = new Map<K, { tokens: number; at: number }>();

  const level = (name: K, nowMs: number): { tokens: number; at: number } => {
    const spec = limits[name];
    const bucket = buckets.get(name) ?? { tokens: spec.capacity, at: nowMs };
    // Relógio que volta não recarrega o balde.
    const elapsed = Math.max(0, nowMs - bucket.at);
    return { tokens: Math.min(spec.capacity, bucket.tokens + elapsed * spec.perMs), at: Math.max(bucket.at, nowMs) };
  };

  const wait = (name: K, tokens: number): number => Math.max(1, Math.ceil((1 - tokens) / limits[name].perMs / 1000));

  return (names, nowMs) => {
    const levels = names.map((name) => ({ name, ...level(name, nowMs) }));
    const empty = levels.filter((bucket) => bucket.tokens < 1);
    for (const { name, tokens, at } of levels) buckets.set(name, { tokens: empty.length === 0 ? tokens - 1 : tokens, at });
    return empty.length === 0 ? { ok: true } : { ok: false, retryAfterSeconds: Math.max(...empty.map((bucket) => wait(bucket.name, bucket.tokens))) };
  };
}

/** `limits` só para testes do teto; o runtime usa `RATE_LIMITS`. */
export function createRateLimiter(limits: Readonly<Record<WriteKind | "write", BucketSpec>> = RATE_LIMITS): RateLimiter {
  const take = createBuckets(limits);
  return Object.freeze({ take: (kind: WriteKind, nowMs: number): RateDecision => take([kind, "write"], nowMs) });
}

/** Limitador das rotas de execução: baldes independentes entre si e do chat. */
export function createExecutionRateLimiter(): ExecutionRateLimiter {
  const take = createBuckets(EXECUTION_RATE_LIMITS);
  return Object.freeze({ take: (kind: ExecutionWriteKind, nowMs: number): RateDecision => take([kind], nowMs) });
}
