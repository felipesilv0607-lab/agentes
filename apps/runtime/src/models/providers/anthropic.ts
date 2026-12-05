/**
 * Adaptador Anthropic (Messages API, `POST https://api.anthropic.com/v1/messages`).
 *
 * HTTP direto, sem o SDK oficial: o runtime não tem dependências de produção
 * (ADR 0001) e o gateway é neutro entre provedores. Formato conferido na
 * referência da API (versão `2026-10-21`: sem `temperature`/`top_p`/`top_k`).
 *
 * - Endpoint fixo (não configurável): a chave só é enviada ao host oficial.
 * - Modelos com fallback no servidor recebem `fallbacks: "default"` (beta
 *   `server-side-fallback-2026-07-01`): diante de uma recusa por classificador,
 *   o próprio servidor tenta um modelo alternativo. O modelo que respondeu é
 *   lido de `response.model` e registrado no uso.
 * - `stop_reason: "refusal"` vira `finishReason: "refusal"` (sem texto).
 */

import { badResponse, isRecord, postJson, tokenCount } from "../http.ts";
import type { HostedProviderConfig } from "../config.ts";
import type { FinishReason, NormalizedModelRequest, ProviderAdapter, ProviderCallContext, ProviderResult } from "../types.ts";

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_API_VERSION = "2026-10-21";
export const ANTHROPIC_FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** Modelos que aceitam o parâmetro `fallbacks` no servidor. */
export const MODELS_WITH_SERVER_FALLBACK: readonly string[] = ["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1"];

function finishReason(stopReason: unknown): FinishReason {
  if (stopReason === "end_turn" || stopReason === "stop_sequence") return "stop";
  if (stopReason === "max_tokens") return "length";
  if (stopReason === "refusal") return "refusal";
  return "other";
}

export function createAnthropicAdapter(config: HostedProviderConfig): ProviderAdapter {
  const useFallback = MODELS_WITH_SERVER_FALLBACK.includes(config.model);
  return Object.freeze({
    id: "anthropic" as const,
    model: config.model,
    async call(request: NormalizedModelRequest, context: ProviderCallContext): Promise<ProviderResult> {
      const body: Record<string, unknown> = {
        model: config.model,
        max_tokens: request.maxOutputTokens,
        messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
      };
      if (request.system !== null) body.system = request.system;
      if (useFallback) body.fallbacks = "default";
      const headers: Record<string, string> = { "x-api-key": config.apiKey.reveal(), "anthropic-version": ANTHROPIC_API_VERSION };
      if (useFallback) headers["anthropic-beta"] = ANTHROPIC_FALLBACK_BETA;

      const data = await postJson({ provider: "anthropic", fetch: context.fetch, url: ANTHROPIC_MESSAGES_URL, headers, body, timeoutMs: context.timeoutMs, signal: context.signal });
      if (!isRecord(data) || !Array.isArray(data.content)) throw badResponse("anthropic", "content ausente");
      const text = data.content
        .filter((block): block is { type: "text"; text: string } => isRecord(block) && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text)
        .join("");
      const usage = isRecord(data.usage) ? { input: tokenCount(data.usage.input_tokens), output: tokenCount(data.usage.output_tokens) } : null;
      return {
        model: typeof data.model === "string" && data.model.length > 0 && data.model.length <= 100 ? data.model : config.model,
        text,
        finishReason: finishReason(data.stop_reason),
        usage: usage && usage.input !== null && usage.output !== null ? { inputTokens: usage.input, outputTokens: usage.output } : null,
      };
    },
  });
}
