/**
 * Adaptador OpenAI (Chat Completions, `POST https://api.openai.com/v1/chat/completions`).
 *
 * HTTP direto, sem SDK (runtime sem dependências de produção). Endpoint fixo:
 * a chave só é enviada ao host oficial. O modelo é obrigatório na configuração
 * (`AGENTES_OPENAI_MODEL`); não há modelo padrão.
 */

import { badResponse, isRecord, postJson, tokenCount } from "../http.ts";
import type { HostedProviderConfig } from "../config.ts";
import type { FinishReason, NormalizedModelRequest, ProviderAdapter, ProviderCallContext, ProviderResult } from "../types.ts";

export const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";

function finishReason(reason: unknown, refused: boolean): FinishReason {
  if (refused || reason === "content_filter") return "refusal";
  if (reason === "stop") return "stop";
  if (reason === "length") return "length";
  return "other";
}

export function createOpenAiAdapter(config: HostedProviderConfig): ProviderAdapter {
  return Object.freeze({
    id: "openai" as const,
    model: config.model,
    async call(request: NormalizedModelRequest, context: ProviderCallContext): Promise<ProviderResult> {
      const messages = [
        ...(request.system !== null ? [{ role: "system", content: request.system }] : []),
        ...request.messages.map((message) => ({ role: message.role, content: message.content })),
      ];
      const data = await postJson({
        provider: "openai",
        fetch: context.fetch,
        url: OPENAI_CHAT_URL,
        headers: { authorization: `Bearer ${config.apiKey.reveal()}` },
        body: { model: config.model, messages, max_completion_tokens: request.maxOutputTokens },
        timeoutMs: context.timeoutMs,
        signal: context.signal,
      });
      if (!isRecord(data) || !Array.isArray(data.choices) || !isRecord(data.choices[0])) throw badResponse("openai", "choices ausente");
      const choice = data.choices[0];
      const message = isRecord(choice.message) ? choice.message : null;
      if (!message) throw badResponse("openai", "message ausente");
      const refused = typeof message.refusal === "string" && message.refusal.length > 0;
      const usage = isRecord(data.usage) ? { input: tokenCount(data.usage.prompt_tokens), output: tokenCount(data.usage.completion_tokens) } : null;
      return {
        model: typeof data.model === "string" && data.model.length > 0 && data.model.length <= 100 ? data.model : config.model,
        text: refused ? "" : typeof message.content === "string" ? message.content : "",
        finishReason: finishReason(choice.finish_reason, refused),
        usage: usage && usage.input !== null && usage.output !== null ? { inputTokens: usage.input, outputTokens: usage.output } : null,
      };
    },
  });
}
