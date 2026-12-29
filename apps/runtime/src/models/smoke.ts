/**
 * Teste manual de fumaça do Model Gateway: `npm run model:smoke -- <ollama|openai|anthropic>`.
 *
 * Envia UMA mensagem fixa e não sensível (nenhum arquivo, nenhum dado do
 * usuário) ao provedor indicado, usando a mesma configuração por ambiente do
 * runtime. Provedores hospedados (OpenAI, Anthropic) cobram pelo uso: execute
 * só quando quiser verificar a integração. Imprime somente metadados e os
 * primeiros caracteres da resposta; nunca imprime chaves.
 */

import { ConfigError } from "../config.ts";
import { loadModelGatewayConfig } from "./config.ts";
import { createModelGateway } from "./gateway.ts";
import { ModelGatewayError } from "./types.ts";
import type { ModelProviderId } from "./types.ts";

const FIXED_PROMPT = "Teste de integração do Agente.s. Responda somente com a palavra: ok";

async function main(): Promise<void> {
  const provider = process.argv[2];
  if (provider !== "ollama" && provider !== "openai" && provider !== "anthropic") {
    console.error("uso: npm run model:smoke -- <ollama|openai|anthropic>");
    process.exitCode = 2;
    return;
  }
  let gateway;
  try {
    gateway = createModelGateway(loadModelGatewayConfig(process.env));
  } catch (error) {
    console.error(error instanceof ConfigError ? `configuração inválida: ${error.message}` : "configuração inválida");
    process.exitCode = 1;
    return;
  }
  try {
    const response = await gateway.generate(provider as ModelProviderId, { messages: [{ role: "user", content: FIXED_PROMPT }], maxOutputTokens: 1024 });
    console.log(JSON.stringify({ provider: response.provider, model: response.model, finishReason: response.finishReason, usage: response.usage, latencyMs: response.latencyMs, textPreview: response.text.slice(0, 80) }));
  } catch (error) {
    if (error instanceof ModelGatewayError) {
      console.error(JSON.stringify({ error: error.code, message: error.message, httpStatus: error.httpStatus, retryAfterSeconds: error.retryAfterSeconds }));
    } else {
      console.error("falha inesperada");
    }
    process.exitCode = 1;
  }
}

await main();
