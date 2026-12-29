/**
 * Model Gateway (Bloco 3): interface comum para Ollama, OpenAI e Anthropic.
 *
 * O que ele faz: valida o pedido, aplica a guarda de conteúdo de saída, limita
 * concorrência e chamadas por minuto, chama o adaptador com tempo-limite e
 * registra METADADOS de uso (provedor, modelo, resultado, latência, tokens).
 *
 * O que ele NÃO faz nesta etapa (escopo aprovado):
 * - não lê arquivos nem tem acesso ao workspace;
 * - não é exposto por rota HTTP (nenhuma rota, nem as do chat, o aciona);
 * - não é chamado por agentes (nenhum agente executa; o Permission Engine
 *   continua decidindo negar a capacidade `model` para todos os agentes);
 * - não grava prompts nem respostas (nem em log, nem no Event Store).
 *
 * Desativado por padrão (`AGENTES_MODEL_GATEWAY_ENABLED=true` para ativar).
 */

import { MODEL_PROVIDER_IDS } from "../../../../packages/contracts/src/index.ts";
import type { ModelGatewayStatusDto, ModelProviderId } from "../../../../packages/contracts/src/index.ts";
import type { ModelGatewayConfig } from "./config.ts";
import { createContentGuard } from "./contentGuard.ts";
import { createAnthropicAdapter } from "./providers/anthropic.ts";
import { createOllamaAdapter } from "./providers/ollama.ts";
import { createOpenAiAdapter } from "./providers/openai.ts";
import { ModelGatewayError } from "./types.ts";
import type { FetchLike, ModelRequest, ModelResponse, NormalizedModelRequest, ProviderAdapter, UsageRecord } from "./types.ts";

export const MAX_MESSAGES = 32;
export const MAX_MESSAGE_CHARS = 32_000;
export const MAX_TOTAL_CHARS = 64_000;
export const MAX_SYSTEM_CHARS = 8_000;
export const MAX_OUTPUT_TOKENS = 16_000;
export const DEFAULT_OUTPUT_TOKENS = 4_096;
export const MAX_CONCURRENT_CALLS = 2;
export const MAX_USAGE_RECORDS = 200;

export interface ModelGateway {
  /** Chama um provedor. Lança `ModelGatewayError` com código estável em qualquer falha. */
  generate(provider: ModelProviderId, request: ModelRequest, options?: { signal?: AbortSignal }): Promise<ModelResponse>;
  status(): ModelGatewayStatusDto;
  /** Cópia do registro de uso (somente metadados, mais recente por último). */
  usage(): UsageRecord[];
}

export interface ModelGatewayOptions {
  fetch?: FetchLike;
  now?: () => number;
  /** Valores exatos que nunca podem sair (ex.: token do runtime, raiz do repositório). */
  protectedValues?: readonly string[];
  /** Adaptadores substitutos (somente testes). */
  adapters?: Partial<Record<ModelProviderId, ProviderAdapter>>;
}

function invalid(message: string): ModelGatewayError {
  return new ModelGatewayError("invalid-request", message);
}

/** Valida e normaliza o pedido. Nunca inclui o conteúdo nas mensagens de erro. */
export function normalizeRequest(request: unknown): NormalizedModelRequest {
  if (request === null || typeof request !== "object" || Array.isArray(request)) throw invalid("pedido precisa ser objeto");
  const { messages, system, maxOutputTokens, ...rest } = request as Record<string, unknown>;
  if (Object.keys(rest).length > 0) throw invalid("pedido com campos desconhecidos");
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) throw invalid(`messages precisa ter de 1 a ${MAX_MESSAGES} itens`);
  let total = 0;
  const normalized = messages.map((message: unknown, index: number) => {
    if (message === null || typeof message !== "object" || Array.isArray(message)) throw invalid(`messages[${index}] precisa ser objeto`);
    const { role, content, ...extra } = message as Record<string, unknown>;
    if (Object.keys(extra).length > 0) throw invalid(`messages[${index}] com campos desconhecidos`);
    if (role !== "user" && role !== "assistant") throw invalid(`messages[${index}].role inválido`);
    if (typeof content !== "string" || content.trim().length === 0 || content.length > MAX_MESSAGE_CHARS) throw invalid(`messages[${index}].content vazio ou longo demais`);
    total += content.length;
    return Object.freeze({ role, content });
  });
  if ((normalized[0] as { role: string }).role !== "user" || (normalized[normalized.length - 1] as { role: string }).role !== "user") {
    throw invalid("a conversa precisa começar e terminar com mensagem do usuário");
  }
  if (system !== undefined && (typeof system !== "string" || system.length > MAX_SYSTEM_CHARS)) throw invalid("system inválido ou longo demais");
  total += typeof system === "string" ? system.length : 0;
  if (total > MAX_TOTAL_CHARS) throw invalid("pedido longo demais");
  const tokens = maxOutputTokens ?? DEFAULT_OUTPUT_TOKENS;
  if (typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens < 1 || tokens > MAX_OUTPUT_TOKENS) throw invalid(`maxOutputTokens precisa estar entre 1 e ${MAX_OUTPUT_TOKENS}`);
  return Object.freeze({ messages: Object.freeze(normalized), system: typeof system === "string" && system.length > 0 ? system : null, maxOutputTokens: tokens });
}

function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

export function createModelGateway(config: ModelGatewayConfig, options: ModelGatewayOptions = {}): ModelGateway {
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());
  const adapters: Partial<Record<ModelProviderId, ProviderAdapter>> = {
    ...(config.ollama ? { ollama: createOllamaAdapter(config.ollama) } : {}),
    ...(config.openai ? { openai: createOpenAiAdapter(config.openai) } : {}),
    ...(config.anthropic ? { anthropic: createAnthropicAdapter(config.anthropic) } : {}),
    ...options.adapters,
  };
  const guard = createContentGuard([
    ...(options.protectedValues ?? []),
    ...[config.openai, config.anthropic].flatMap((provider) => (provider ? [provider.apiKey.reveal()] : [])),
  ]);
  const usageLog: UsageRecord[] = [];
  const callTimes: number[] = [];
  let inFlight = 0;
  let total = 0;
  let failed = 0;

  function record(entry: UsageRecord): void {
    usageLog.push(Object.freeze(entry));
    if (usageLog.length > MAX_USAGE_RECORDS) usageLog.shift();
    total += 1;
    if (entry.outcome !== "ok") failed += 1;
  }

  async function generate(provider: ModelProviderId, request: ModelRequest, callOptions: { signal?: AbortSignal } = {}): Promise<ModelResponse> {
    if (!config.enabled) throw new ModelGatewayError("gateway-disabled", "Model Gateway desativado (AGENTES_MODEL_GATEWAY_ENABLED)");
    if (!(MODEL_PROVIDER_IDS as readonly string[]).includes(provider)) throw invalid("provedor desconhecido");
    const adapter = adapters[provider];
    if (!adapter) throw new ModelGatewayError("provider-not-configured", `provedor ${provider} sem configuração (credencial ou modelo ausente)`, { provider });

    const normalized = normalizeRequest(request);
    for (const text of [normalized.system ?? "", ...normalized.messages.map((message) => message.content)]) {
      const reason = guard.check(text);
      if (reason) throw new ModelGatewayError("content-rejected", `conteúdo recusado pela guarda de saída: ${reason}`, { provider });
    }

    const started = now();
    while (callTimes.length > 0 && started - (callTimes[0] as number) >= 60_000) callTimes.shift();
    if (callTimes.length >= config.maxCallsPerMinute) throw new ModelGatewayError("local-rate-limit", "limite local de chamadas por minuto atingido", { provider });
    if (inFlight >= MAX_CONCURRENT_CALLS) throw new ModelGatewayError("busy", "chamadas simultâneas demais", { provider });
    callTimes.push(started);
    inFlight += 1;
    try {
      const result = await adapter.call(normalized, { fetch: fetchImpl, timeoutMs: config.timeoutMs, signal: callOptions.signal });
      const latencyMs = Math.max(0, now() - started);
      record({ at: isoSeconds(started), provider, model: result.model, outcome: "ok", finishReason: result.finishReason, latencyMs, inputTokens: result.usage?.inputTokens ?? null, outputTokens: result.usage?.outputTokens ?? null });
      return { ...result, provider, latencyMs };
    } catch (error) {
      const failure = error instanceof ModelGatewayError ? error : new ModelGatewayError("provider-error", "falha inesperada no adaptador", { provider });
      record({ at: isoSeconds(started), provider, model: adapter.model, outcome: failure.code, finishReason: null, latencyMs: Math.max(0, now() - started), inputTokens: null, outputTokens: null });
      throw failure;
    } finally {
      inFlight -= 1;
    }
  }

  return Object.freeze({
    generate,
    status(): ModelGatewayStatusDto {
      return {
        enabled: config.enabled,
        httpRoute: "none",
        providers: MODEL_PROVIDER_IDS.map((id) => ({ id, configured: adapters[id] !== undefined, model: adapters[id]?.model ?? null })),
        calls: { total, failed },
      };
    },
    usage: () => usageLog.map((entry) => ({ ...entry })),
  });
}
