/**
 * Utilitários de validação estrita compartilhados pelos contratos de status e
 * do snapshot público. Módulo puro (sem Node, sem DOM).
 */

import { ensure, isObject, isRfc3339Timestamp } from "./events.ts";

/** Exige exatamente as chaves listadas (nem a mais, nem a menos). Rejeita `__proto__` próprio. */
export function exactKeys(value: unknown, keys: readonly string[], where: string): Record<string, unknown> {
  ensure(isObject(value), `${where}: precisa ser objeto`);
  const own = Object.keys(value);
  for (const key of own) ensure(keys.includes(key), `${where}: chave desconhecida: ${key}`);
  for (const key of keys) ensure(Object.hasOwn(value, key), `${where}: chave ausente: ${key}`);
  return value;
}

/** Inteiro não negativo até 10^12. */
export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
}

export function ensureCount(value: unknown, where: string): number {
  ensure(isCount(value), `${where}: precisa ser inteiro não negativo`);
  return value;
}

export function ensureOneOf<T extends string>(value: unknown, allowed: readonly T[], where: string): T {
  ensure(typeof value === "string" && (allowed as readonly string[]).includes(value), `${where}: valor não permitido`);
  return value as T;
}

/** Versão semântica simples (`1.2.3`). */
export function isSemver(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value);
}

/** Timestamp RFC 3339 em UTC (`Z`), sem frações de segundo. */
export function isUtcTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) && isRfc3339Timestamp(value);
}

/** Timestamp UTC arredondado ao minuto (segundos `00`), usado em dados públicos. */
export function isMinuteTimestamp(value: unknown): value is string {
  return isUtcTimestamp(value) && value.endsWith(":00Z");
}
