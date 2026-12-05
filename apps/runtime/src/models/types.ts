/**
 * Tipos do Model Gateway (Bloco 3).
 *
 * Escopo aprovado: infraestrutura de chamada a provedores com entradas
 * controladas. O gateway NÃO lê arquivos, NÃO tem acesso ao workspace e NÃO é
 * acionado por rota HTTP nem por agentes (nenhum agente executa nesta etapa).
 */

import type { ModelProviderId } from "../../../../packages/contracts/src/index.ts";

export type { ModelProviderId };

export interface ModelMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ModelRequest {
  messages: readonly ModelMessage[];
  system?: string;
  /** Teto de tokens de saída (1 a 16 000; padrão 4096). */
  maxOutputTokens?: number;
}

/** Pedido já validado e normalizado, entregue aos adaptadores. */
export interface NormalizedModelRequest {
  messages: readonly ModelMessage[];
  system: string | null;
  maxOutputTokens: number;
}

export type FinishReason = "stop" | "length" | "refusal" | "other";

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderResult {
  /** Modelo que efetivamente respondeu (pode diferir do pedido, p. ex. fallback do provedor). */
  model: string;
  text: string;
  finishReason: FinishReason;
  usage: ModelUsage | null;
}

export interface ModelResponse extends ProviderResult {
  provider: ModelProviderId;
  latencyMs: number;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ProviderCallContext {
  fetch: FetchLike;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

export interface ProviderAdapter {
  readonly id: ModelProviderId;
  readonly model: string;
  call(request: NormalizedModelRequest, context: ProviderCallContext): Promise<ProviderResult>;
}

export const MODEL_ERROR_CODES = [
  "gateway-disabled",
  "provider-not-configured",
  "invalid-request",
  "content-rejected",
  "busy",
  "local-rate-limit",
  "timeout",
  "unavailable",
  "rate-limited",
  "auth-failed",
  "provider-error",
  "bad-response",
] as const;
export type ModelErrorCode = (typeof MODEL_ERROR_CODES)[number];

/**
 * Erro do gateway. A mensagem é fixa por código e nunca contém credenciais,
 * corpo de resposta do provedor nem conteúdo do pedido.
 */
export class ModelGatewayError extends Error {
  readonly code: ModelErrorCode;
  readonly provider: ModelProviderId | null;
  readonly httpStatus: number | null;
  readonly retryAfterSeconds: number | null;

  constructor(code: ModelErrorCode, message: string, details: { provider?: ModelProviderId | null; httpStatus?: number | null; retryAfterSeconds?: number | null } = {}) {
    super(message);
    this.name = "ModelGatewayError";
    this.code = code;
    this.provider = details.provider ?? null;
    this.httpStatus = details.httpStatus ?? null;
    this.retryAfterSeconds = details.retryAfterSeconds ?? null;
  }
}

/** Registro de uso: somente metadados, nunca prompt nem resposta. */
export interface UsageRecord {
  at: string;
  provider: ModelProviderId;
  model: string;
  outcome: "ok" | ModelErrorCode;
  finishReason: FinishReason | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
}
