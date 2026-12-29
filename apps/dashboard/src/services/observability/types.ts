/**
 * Modelo de dados do dashboard para as três fontes:
 * - DEMO: dados sintéticos (fixture), sempre rotulados;
 * - LOCAL: runtime local, via proxy do Vite (token só no servidor de desenvolvimento);
 * - PUBLICADO: último snapshot público validado (repositório de dados).
 *
 * Nenhuma fonte preenche lacunas com dados simulados: quando não há dado real,
 * o estado diz isso explicitamente.
 */

import type { AgentStatus, ChatStatusDto, SecurityPostureDto, SecurityPostureV2Dto, UptimeBand } from "../../../../../packages/contracts/src/index.ts";
import type { AgentSnapshot } from "../../types/agent.ts";

export type DataSourceKind = "demo" | "local" | "published";

export type ConnectionState =
  /** Fonte estática (DEMO). */
  | "static"
  | "connecting"
  /** LOCAL: stream SSE aberto e batimentos recentes. PUBLICADO: snapshot dentro da janela de atualidade. */
  | "online"
  | "reconnecting"
  /** LOCAL: runtime inalcançável. PUBLICADO: snapshot mais antigo que a janela (runtime considerado offline). */
  | "offline"
  /** Configuração ausente ou recusada (ex.: token do proxy, URL dos dados). */
  | "misconfigured";

export interface HealthView {
  runtimeVersion: string;
  /** LOCAL: instante exato. PUBLICADO: `null` (o snapshot só tem a faixa). */
  startedAt: string | null;
  uptimeSeconds: number | null;
  uptimeBand: UptimeBand | null;
  agentsByStatus: Record<AgentStatus, number>;
  events: { stored: number; capacity: number | null };
  streams: { active: number; max: number } | null;
  connections: { open: number; max: number } | null;
  /** Postura 1.0 (`read-only-api`) ou, só em LOCAL com o chat ativo, 2.0 (`planning-write-api`). */
  security: SecurityPostureDto | SecurityPostureV2Dto;
  modelGateway: "enabled" | "disabled";
  /** Somente LOCAL: provedores configurados (sem credenciais). */
  modelProviders: Array<{ id: string; configured: boolean; model: string | null }> | null;
  /** Somente LOCAL: recusas desde o início. Nunca publicado. As duas últimas existem só no status 2.0. */
  rejected: { unauthorized: number; hostNotAllowed: number; originNotAllowed: number; tooManyStreams: number; writeForbidden?: number; rateLimited?: number } | null;
  /** Somente LOCAL com status 2.0 (chat ativo): contagens do chat, sem nenhum conteúdo. */
  chat: ChatStatusDto | null;
}

export interface EventItem {
  /** Chave estável para a lista (sequência local ou posição no snapshot). */
  key: string;
  type: string;
  occurredAt: string;
  agentId: string | null;
  /** Somente LOCAL: `accepted` ou `pending`. */
  status: string | null;
}

export type EventsView =
  | { kind: "demo" }
  | { kind: "unavailable" }
  | { kind: "real"; total: number; items: EventItem[] };

export interface PublicationItem {
  publishedAt: string;
  eventsTotal: number;
  agentsByStatus: Record<AgentStatus, number>;
}

export interface DashboardData {
  source: DataSourceKind;
  connection: ConnectionState;
  agents: AgentSnapshot;
  /** `true` quando os agentes exibidos são o último estado conhecido, não o atual. */
  agentsAreLastKnown: boolean;
  health: HealthView | null;
  events: EventsView;
  /** Momento da última informação recebida (LOCAL) ou publicada (PUBLICADO). */
  lastUpdatedAt: string | null;
  /** Momento do status exibido no painel de saúde (LOCAL: última leitura de /api/status; PUBLICADO: publishedAt). */
  healthUpdatedAt: string | null;
  /** Último batimento SSE recebido (LOCAL). Batimento indica conexão viva, NÃO atividade de agente. */
  lastHeartbeatAt: string | null;
  history: PublicationItem[] | null;
  /** Aviso para a pessoa usuária (erro, configuração, divergência), ou `null`. */
  message: string | null;
}

export interface DashboardDataProvider {
  getState(): DashboardData;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
}

/**
 * Evento LOCAL (nunca vem do servidor: o provedor só repassa os nomes do contrato) emitido aos
 * assinantes de eventos do chat a cada abertura do stream SSE, inclusive reconexões e reinício
 * do runtime. Quem guarda estado relê do runtime (revisão de frontend, F4).
 */
export const STREAM_OPENED_EVENT = "stream.opened";
