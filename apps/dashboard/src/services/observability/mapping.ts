/**
 * Conversões puras entre os contratos (runtime/snapshot) e o modelo do
 * dashboard. A identidade dos agentes (nome, papel) vem sempre do catálogo
 * gerado; o estado vem da fonte.
 */

import type { AgentStatus } from "../../../../../packages/contracts/src/index.ts";
import { agentCatalog } from "../../data/agentCatalog.ts";
import type { Agent, AgentAnimation, AgentDataSource, AgentSnapshot } from "../../types/agent.ts";

export const CATALOG_IDS: readonly string[] = agentCatalog.map((agent) => agent.id);

/** Animação da cena 3D derivada SOMENTE do estado real (nunca inventada). */
export function animationFor(status: AgentStatus): AgentAnimation {
  switch (status) {
    case "working":
      return "typing";
    case "thinking":
      return "thinking";
    case "completed":
      return "celebrating";
    case "error":
      return "error";
    default:
      return "idle";
  }
}

/** Hora local `HH:MM` de um instante RFC 3339, ou texto explícito de ausência. */
export function formatClock(iso: string | null, timeZone?: string): string {
  if (iso === null) return "Sem atividade registrada";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Horário inválido";
  return new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(date);
}

export function formatDateTime(iso: string | null, timeZone?: string): string {
  if (iso === null) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", ...(timeZone ? { timeZone } : {}) }).format(date);
}

/** Idade em segundos (nunca negativa). */
export function ageSeconds(iso: string | null, nowMs: number): number | null {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : Math.max(0, Math.floor((nowMs - ms) / 1000));
}

/** "há 3 min", "há 2 h", "há 4 dias". */
export function formatAge(seconds: number | null): string {
  if (seconds === null) return "idade desconhecida";
  if (seconds < 60) return "há menos de 1 min";
  if (seconds < 3600) return `há ${Math.floor(seconds / 60)} min`;
  if (seconds < 86_400) return `há ${Math.floor(seconds / 3600)} h`;
  const days = Math.floor(seconds / 86_400);
  return `há ${days} ${days === 1 ? "dia" : "dias"}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

export interface AgentStateInput {
  id: string;
  status: AgentStatus;
  currentTask: string | null;
  lastActivityAt: string | null;
}

/** Agentes do catálogo com o estado recebido. Agente sem estado na fonte não é inventado: fica de fora. */
export function toAgentSnapshot(
  source: AgentDataSource,
  updatedAt: string,
  states: readonly AgentStateInput[],
  formatActivity: (iso: string | null) => string = (iso) => formatClock(iso),
): AgentSnapshot {
  const byId = new Map(states.map((state) => [state.id, state]));
  const agents: Agent[] = [];
  for (const definition of agentCatalog) {
    const state = byId.get(definition.id);
    if (!state) continue;
    agents.push({
      id: definition.id,
      name: definition.name,
      role: definition.role,
      status: state.status,
      currentTask: state.currentTask,
      animation: animationFor(state.status),
      lastActivity: formatActivity(state.lastActivityAt),
    });
  }
  return { source, updatedAt, agents };
}

export function emptyAgentSnapshot(source: AgentDataSource): AgentSnapshot {
  return { source, updatedAt: new Date(0).toISOString(), agents: [] };
}
