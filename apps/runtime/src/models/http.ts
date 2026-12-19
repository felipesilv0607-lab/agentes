/**
 * POST JSON a um provedor com tempo-limite, limite de tamanho da resposta,
 * sem seguir redirecionamentos (a credencial nunca vai para outro host) e com
 * classificação dos erros. Nenhuma mensagem inclui corpo de resposta, cabeçalho
 * ou credencial.
 */

import { ModelGatewayError } from "./types.ts";
import type { FetchLike, ModelProviderId } from "./types.ts";

export const MAX_PROVIDER_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface PostJsonOptions {
  provider: ModelProviderId;
  fetch: FetchLike;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
  maxResponseBytes?: number;
}

function parseRetryAfter(value: string | null): number | null {
  if (value === null || !/^\d{1,5}$/.test(value.trim())) return null;
  return Math.min(Number(value.trim()), 3600);
}

async function readLimited(response: Response, limit: number, provider: ModelProviderId): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new ModelGatewayError("bad-response", "resposta do provedor maior que o limite", { provider });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function postJson({ provider, fetch, url, headers, body, timeoutMs, signal, maxResponseBytes = MAX_PROVIDER_RESPONSE_BYTES }: PostJsonOptions): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify(body),
      signal: combined,
      redirect: "error",
    });
  } catch {
    if (timeout.aborted) throw new ModelGatewayError("timeout", "tempo-limite excedido ao chamar o provedor", { provider });
    if (signal?.aborted) throw new ModelGatewayError("unavailable", "chamada cancelada", { provider });
    throw new ModelGatewayError("unavailable", "provedor indisponível (falha de conexão)", { provider });
  }

  // Status classificado ANTES de ler o corpo: um 429/5xx com corpo grande não
  // vira `bad-response` nem perde o `retry-after` (revisão C-07). O corpo de
  // erro nunca é lido.
  const status = response.status;
  const failure = (): ModelGatewayError | null => {
    if (status === 401 || status === 403) return new ModelGatewayError("auth-failed", "credencial recusada pelo provedor", { provider, httpStatus: status });
    if (status === 429) {
      return new ModelGatewayError("rate-limited", "limite de uso do provedor atingido", { provider, httpStatus: status, retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after")) });
    }
    if (status === 408 || status === 529 || status >= 500) {
      return new ModelGatewayError("unavailable", "provedor indisponível ou sobrecarregado", { provider, httpStatus: status, retryAfterSeconds: parseRetryAfter(response.headers.get("retry-after")) });
    }
    if (status < 200 || status >= 300) return new ModelGatewayError("provider-error", "o provedor recusou o pedido", { provider, httpStatus: status });
    return null;
  };
  const error = failure();
  if (error) {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  }

  let text: string;
  try {
    text = await readLimited(response, maxResponseBytes, provider);
  } catch (readError) {
    if (readError instanceof ModelGatewayError) throw readError;
    if (timeout.aborted) throw new ModelGatewayError("timeout", "tempo-limite excedido ao ler a resposta", { provider });
    throw new ModelGatewayError("unavailable", "conexão interrompida durante a resposta", { provider });
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ModelGatewayError("bad-response", "resposta do provedor não é JSON válido", { provider, httpStatus: status });
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function badResponse(provider: ModelProviderId, detail: string): ModelGatewayError {
  return new ModelGatewayError("bad-response", `resposta do provedor fora do formato esperado: ${detail}`, { provider });
}

export function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
