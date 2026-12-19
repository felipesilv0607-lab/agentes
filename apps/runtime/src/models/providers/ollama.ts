/**
 * Adaptador Ollama (`POST <base>/api/chat`, sem streaming), somente em loopback.
 * Sem credencial. O modelo é obrigatório na configuração (`AGENTES_OLLAMA_MODEL`).
 */

import { badResponse, isRecord, postJson, tokenCount } from "../http.ts";
import type { OllamaConfig } from "../config.ts";
import type { FinishReason, NormalizedModelRequest, ProviderAdapter, ProviderCallContext, ProviderResult } from "../types.ts";

function finishReason(reason: unknown): FinishReason {
  if (reason === "stop") return "stop";
  if (reason === "length") return "length";
  return "other";
}

export function createOllamaAdapter(config: OllamaConfig): ProviderAdapter {
  const url = `${config.baseUrl}/api/chat`;
  return Object.freeze({
    id: "ollama" as const,
    model: config.model,
    async call(request: NormalizedModelRequest, context: ProviderCallContext): Promise<ProviderResult> {
      const messages = [
        ...(request.system !== null ? [{ role: "system", content: request.system }] : []),
        ...request.messages.map((message) => ({ role: message.role, content: message.content })),
      ];
      const data = await postJson({
        provider: "ollama",
        fetch: context.fetch,
        url,
        headers: {},
        body: { model: config.model, messages, stream: false, options: { num_predict: request.maxOutputTokens } },
        timeoutMs: context.timeoutMs,
        signal: context.signal,
      });
      if (!isRecord(data) || !isRecord(data.message) || typeof data.message.content !== "string") throw badResponse("ollama", "message ausente");
      const input = tokenCount(data.prompt_eval_count);
      const output = tokenCount(data.eval_count);
      return {
        model: typeof data.model === "string" && data.model.length > 0 && data.model.length <= 100 ? data.model : config.model,
        text: data.message.content,
        finishReason: finishReason(data.done_reason),
        usage: input !== null && output !== null ? { inputTokens: input, outputTokens: output } : null,
      };
    },
  });
}
