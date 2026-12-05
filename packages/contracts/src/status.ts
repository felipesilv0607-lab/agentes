/**
 * Contrato de `GET /api/status` (versão 1.0): saúde, capacidade e postura de
 * segurança do runtime local. Rota autenticada, somente leitura.
 *
 * Nunca contém caminhos locais, hostname, PID, porta, token, chaves de
 * provedores, variáveis de ambiente, prompts nem conteúdo de eventos. Os
 * contadores de recusa existem só aqui (uso local) e nunca entram no snapshot
 * público.
 *
 * O consumidor DEVE validar com `parseRuntimeStatus` antes de usar.
 */

import { API_SCHEMA_VERSION, AGENT_STATUSES } from "./api.ts";
import type { AgentStatus } from "./api.ts";
import { ensure, SCHEMA_VERSION } from "./events.ts";
import { ensureCount, exactKeys, isSemver, isUtcTimestamp } from "./strict.ts";

export const STATUS_SCHEMA_VERSION = "1.0";

export const MODEL_PROVIDER_IDS = ["ollama", "openai", "anthropic"] as const;
export type ModelProviderId = (typeof MODEL_PROVIDER_IDS)[number];

/**
 * Postura de segurança efetivamente configurada no processo do runtime.
 * Valores fixos por tipo: o contrato não aceita uma postura mais permissiva
 * sem nova versão (por exemplo, não existe `executors: "enabled"` na 1.0).
 */
export interface SecurityPostureDto {
  /** O servidor só escuta em 127.0.0.1 ou ::1. */
  bind: "loopback";
  /** Rotas da API exigem token Bearer (exceto /health). */
  authentication: "bearer-token";
  /** Nenhum agente executa tarefas. */
  agentExecution: "disabled";
  /** Não existe executor de ferramentas ou de tarefas. */
  executors: "not-implemented";
  /** Isolamento da Arquitetura B: desativado (não configurável por ambiente). */
  isolation: "disabled";
  /** Docker não é usado. */
  docker: "not-implemented";
  /** Permission Engine só decide; nenhum executor aplica as decisões. */
  permissionEngine: "decides-only";
  /** Não existe rota de controle (somente GET). */
  control: "read-only-api";
}

export const SECURITY_POSTURE: Readonly<SecurityPostureDto> = Object.freeze({
  bind: "loopback",
  authentication: "bearer-token",
  agentExecution: "disabled",
  executors: "not-implemented",
  isolation: "disabled",
  docker: "not-implemented",
  permissionEngine: "decides-only",
  control: "read-only-api",
});

export interface ModelProviderStatusDto {
  id: ModelProviderId;
  /** Credencial/URL e modelo presentes na configuração (o valor da credencial nunca aparece). */
  configured: boolean;
  /** Identificador do modelo configurado, ou `null`. */
  model: string | null;
}

export interface ModelGatewayStatusDto {
  /** `AGENTES_MODEL_GATEWAY_ENABLED=true`. Desativado por padrão. */
  enabled: boolean;
  /** Nenhuma rota HTTP aciona modelos; nenhum agente chama o gateway nesta etapa. */
  httpRoute: "none";
  providers: ModelProviderStatusDto[];
  calls: { total: number; failed: number };
}

export interface RuntimeStatusDto {
  schemaVersion: typeof STATUS_SCHEMA_VERSION;
  runtime: {
    version: string;
    apiSchemaVersion: typeof API_SCHEMA_VERSION;
    eventSchemaVersion: typeof SCHEMA_VERSION;
    startedAt: string;
    now: string;
    uptimeSeconds: number;
  };
  agents: { total: number; byStatus: Record<AgentStatus, number> };
  events: { stored: number; capacity: number; maxEventBytes: number };
  streams: { active: number; max: number };
  connections: { open: number; max: number };
  /** Requisições recusadas desde o início (somente uso local; nunca publicadas). */
  rejected: { unauthorized: number; hostNotAllowed: number; originNotAllowed: number; tooManyStreams: number };
  security: SecurityPostureDto;
  modelGateway: ModelGatewayStatusDto;
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

export function parseAgentStatusCounts(value: unknown, where: string): Record<AgentStatus, number> {
  const raw = exactKeys(value, AGENT_STATUSES, where);
  const counts = {} as Record<AgentStatus, number>;
  for (const status of AGENT_STATUSES) counts[status] = ensureCount(raw[status], `${where}.${status}`);
  return counts;
}

export function parseSecurityPosture(value: unknown, where = "security"): SecurityPostureDto {
  const raw = exactKeys(value, Object.keys(SECURITY_POSTURE), where);
  for (const [key, expected] of Object.entries(SECURITY_POSTURE)) {
    ensure(raw[key] === expected, `${where}.${key}: valor não suportado nesta versão`);
  }
  return { ...SECURITY_POSTURE };
}

function parseModelGateway(value: unknown): ModelGatewayStatusDto {
  const raw = exactKeys(value, ["enabled", "httpRoute", "providers", "calls"], "modelGateway");
  ensure(typeof raw.enabled === "boolean", "modelGateway.enabled precisa ser booleano");
  ensure(raw.httpRoute === "none", "modelGateway.httpRoute: valor não suportado");
  ensure(Array.isArray(raw.providers) && raw.providers.length === MODEL_PROVIDER_IDS.length, "modelGateway.providers inválido");
  const providers = raw.providers.map((item: unknown, index: number): ModelProviderStatusDto => {
    const p = exactKeys(item, ["id", "configured", "model"], `modelGateway.providers[${index}]`);
    ensure(p.id === MODEL_PROVIDER_IDS[index], `modelGateway.providers[${index}].id fora da ordem`);
    ensure(typeof p.configured === "boolean", "modelGateway.providers.configured precisa ser booleano");
    ensure(p.model === null || (typeof p.model === "string" && MODEL_ID.test(p.model)), "modelGateway.providers.model inválido");
    return { id: p.id as ModelProviderId, configured: p.configured, model: p.model as string | null };
  });
  const calls = exactKeys(raw.calls, ["total", "failed"], "modelGateway.calls");
  return {
    enabled: raw.enabled,
    httpRoute: "none",
    providers,
    calls: { total: ensureCount(calls.total, "calls.total"), failed: ensureCount(calls.failed, "calls.failed") },
  };
}

/** Valida e devolve uma cópia do status. Lança `ContractError` diante de qualquer desvio. */
export function parseRuntimeStatus(value: unknown): RuntimeStatusDto {
  const raw = exactKeys(value, ["schemaVersion", "runtime", "agents", "events", "streams", "connections", "rejected", "security", "modelGateway"], "status");
  ensure(raw.schemaVersion === STATUS_SCHEMA_VERSION, "status: schemaVersion não suportada");

  const runtime = exactKeys(raw.runtime, ["version", "apiSchemaVersion", "eventSchemaVersion", "startedAt", "now", "uptimeSeconds"], "status.runtime");
  ensure(isSemver(runtime.version), "status.runtime.version inválida");
  ensure(runtime.apiSchemaVersion === API_SCHEMA_VERSION, "status.runtime.apiSchemaVersion não suportada");
  ensure(runtime.eventSchemaVersion === SCHEMA_VERSION, "status.runtime.eventSchemaVersion não suportada");
  ensure(isUtcTimestamp(runtime.startedAt), "status.runtime.startedAt inválido");
  ensure(isUtcTimestamp(runtime.now), "status.runtime.now inválido");

  const agents = exactKeys(raw.agents, ["total", "byStatus"], "status.agents");
  const events = exactKeys(raw.events, ["stored", "capacity", "maxEventBytes"], "status.events");
  const streams = exactKeys(raw.streams, ["active", "max"], "status.streams");
  const connections = exactKeys(raw.connections, ["open", "max"], "status.connections");
  const rejected = exactKeys(raw.rejected, ["unauthorized", "hostNotAllowed", "originNotAllowed", "tooManyStreams"], "status.rejected");

  return {
    schemaVersion: STATUS_SCHEMA_VERSION,
    runtime: {
      version: runtime.version,
      apiSchemaVersion: API_SCHEMA_VERSION,
      eventSchemaVersion: SCHEMA_VERSION,
      startedAt: runtime.startedAt,
      now: runtime.now,
      uptimeSeconds: ensureCount(runtime.uptimeSeconds, "status.runtime.uptimeSeconds"),
    },
    agents: { total: ensureCount(agents.total, "status.agents.total"), byStatus: parseAgentStatusCounts(agents.byStatus, "status.agents.byStatus") },
    events: {
      stored: ensureCount(events.stored, "status.events.stored"),
      capacity: ensureCount(events.capacity, "status.events.capacity"),
      maxEventBytes: ensureCount(events.maxEventBytes, "status.events.maxEventBytes"),
    },
    streams: { active: ensureCount(streams.active, "status.streams.active"), max: ensureCount(streams.max, "status.streams.max") },
    connections: { open: ensureCount(connections.open, "status.connections.open"), max: ensureCount(connections.max, "status.connections.max") },
    rejected: {
      unauthorized: ensureCount(rejected.unauthorized, "status.rejected.unauthorized"),
      hostNotAllowed: ensureCount(rejected.hostNotAllowed, "status.rejected.hostNotAllowed"),
      originNotAllowed: ensureCount(rejected.originNotAllowed, "status.rejected.originNotAllowed"),
      tooManyStreams: ensureCount(rejected.tooManyStreams, "status.rejected.tooManyStreams"),
    },
    security: parseSecurityPosture(raw.security),
    modelGateway: parseModelGateway(raw.modelGateway),
  };
}
