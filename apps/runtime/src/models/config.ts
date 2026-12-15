/**
 * Configuração do Model Gateway, lida de variáveis de ambiente do RUNTIME
 * (nunca do frontend). Falha fechada: valor inválido impede o início.
 *
 * - AGENTES_MODEL_GATEWAY_ENABLED           `true` ativa; qualquer outro valor (ou ausência) = desativado
 * - AGENTES_MODEL_TIMEOUT_MS                1000 a 300000 (padrão 60000)
 * - AGENTES_MODEL_MAX_CALLS_PER_MINUTE      1 a 600 (padrão 20), limite local
 * - AGENTES_OLLAMA_BASE_URL                 http em loopback (padrão http://127.0.0.1:11434)
 * - AGENTES_OLLAMA_MODEL                    obrigatório para configurar o Ollama
 * - AGENTES_OPENAI_API_KEY, AGENTES_OPENAI_MODEL        ambos obrigatórios para configurar a OpenAI
 * - AGENTES_ANTHROPIC_API_KEY               obrigatório para configurar a Anthropic
 * - AGENTES_ANTHROPIC_MODEL                 padrão `claude-opus-5-5`
 *
 * As chaves usam o prefixo AGENTES_ de propósito: o runtime não reaproveita
 * `OPENAI_API_KEY`/`ANTHROPIC_API_KEY` globais da máquina, para que nenhum
 * consumo pago aconteça sem configuração explícita para este projeto.
 * As mensagens de erro citam o nome da variável, nunca o valor.
 */

import { ConfigError } from "../config.ts";
import { Secret } from "./secret.ts";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
export const DEFAULT_MODEL_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_CALLS_PER_MINUTE = 20;

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

export interface OllamaConfig {
  baseUrl: string;
  model: string;
}

export interface HostedProviderConfig {
  model: string;
  apiKey: Secret;
}

export interface ModelGatewayConfig {
  enabled: boolean;
  timeoutMs: number;
  maxCallsPerMinute: number;
  ollama: OllamaConfig | null;
  openai: HostedProviderConfig | null;
  anthropic: HostedProviderConfig | null;
}

type Env = Readonly<Record<string, string | undefined>>;

function parseIntInRange(raw: string | undefined, name: string, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d{1,7}$/.test(raw)) throw new ConfigError(`${name} inválido`);
  const value = Number(raw);
  if (value < min || value > max) throw new ConfigError(`${name} fora do intervalo ${min}-${max}`);
  return value;
}

function parseModel(raw: string | undefined, name: string): string | null {
  if (raw === undefined || raw === "") return null;
  if (!MODEL_ID.test(raw)) throw new ConfigError(`${name} inválido (somente letras, números e . _ : / -)`);
  return raw;
}

function parseApiKey(raw: string | undefined, name: string): Secret | null {
  if (raw === undefined || raw === "") return null;
  if (raw.length < 20 || raw.length > 512 || !/^[\x21-\x7e]+$/.test(raw)) {
    throw new ConfigError(`${name} inválida (20 a 512 caracteres ASCII visíveis, sem espaços)`);
  }
  return new Secret(raw);
}

/** URL do Ollama: somente http em loopback, sem credenciais, caminho, consulta ou fragmento. */
export function parseOllamaBaseUrl(raw: string | undefined): string {
  const value = raw === undefined || raw === "" ? DEFAULT_OLLAMA_BASE_URL : raw;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError("AGENTES_OLLAMA_BASE_URL inválida");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "http:" || !loopback || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new ConfigError("AGENTES_OLLAMA_BASE_URL precisa ser http em loopback (127.0.0.1, localhost ou [::1]), sem caminho");
  }
  return url.origin;
}

export function loadModelGatewayConfig(env: Env): ModelGatewayConfig {
  const ollamaModel = parseModel(env.AGENTES_OLLAMA_MODEL, "AGENTES_OLLAMA_MODEL");
  const ollamaBaseUrl = parseOllamaBaseUrl(env.AGENTES_OLLAMA_BASE_URL);
  const openaiKey = parseApiKey(env.AGENTES_OPENAI_API_KEY, "AGENTES_OPENAI_API_KEY");
  const openaiModel = parseModel(env.AGENTES_OPENAI_MODEL, "AGENTES_OPENAI_MODEL");
  const anthropicKey = parseApiKey(env.AGENTES_ANTHROPIC_API_KEY, "AGENTES_ANTHROPIC_API_KEY");
  const anthropicModel = parseModel(env.AGENTES_ANTHROPIC_MODEL, "AGENTES_ANTHROPIC_MODEL") ?? DEFAULT_ANTHROPIC_MODEL;

  return Object.freeze({
    enabled: env.AGENTES_MODEL_GATEWAY_ENABLED === "true",
    timeoutMs: parseIntInRange(env.AGENTES_MODEL_TIMEOUT_MS, "AGENTES_MODEL_TIMEOUT_MS", 1_000, 300_000, DEFAULT_MODEL_TIMEOUT_MS),
    maxCallsPerMinute: parseIntInRange(env.AGENTES_MODEL_MAX_CALLS_PER_MINUTE, "AGENTES_MODEL_MAX_CALLS_PER_MINUTE", 1, 600, DEFAULT_MAX_CALLS_PER_MINUTE),
    ollama: ollamaModel ? Object.freeze({ baseUrl: ollamaBaseUrl, model: ollamaModel }) : null,
    openai: openaiKey && openaiModel ? Object.freeze({ model: openaiModel, apiKey: openaiKey }) : null,
    anthropic: anthropicKey ? Object.freeze({ model: anthropicModel, apiKey: anthropicKey }) : null,
  });
}

/** Configuração desativada, sem provedores (padrão quando nada é informado). */
export const DISABLED_MODEL_GATEWAY_CONFIG: ModelGatewayConfig = loadModelGatewayConfig({});
