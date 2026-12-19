/** Textos da interface derivados do estado (puros, testados). Nunca afirmam mais do que o dado sustenta. */

import { ageSeconds, formatAge, formatDateTime } from "./mapping.ts";
import type { DashboardData, DataSourceKind, HealthView } from "./types.ts";

export const SOURCE_LABELS: Record<DataSourceKind, string> = {
  demo: "DEMO",
  local: "LOCAL",
  published: "PUBLICADO",
};

export const SOURCE_DESCRIPTIONS: Record<DataSourceKind, string> = {
  demo: "Dados sintéticos — não representam atividade real.",
  local: "Dados reais do runtime em execução neste computador.",
  published: "Último snapshot real publicado pelo desenvolvedor — não é o estado atual.",
};

type PostureKey = keyof HealthView["security"];

/**
 * Texto de cada item da postura, derivado do VALOR recebido (não da chave): uma
 * postura diferente nunca aparece com o texto da postura anterior.
 */
export function postureText(key: PostureKey, security: HealthView["security"]): string {
  switch (key) {
    case "bind":
      return "somente loopback (127.0.0.1 / ::1)";
    case "authentication":
      return "token Bearer em todas as rotas de dados";
    case "agentExecution":
      return "desativada";
    case "executors":
      return "não implementados";
    case "isolation":
      return "desativado";
    case "docker":
      return "não implementado";
    case "permissionEngine":
      return "só decide; nenhum executor aplica as decisões";
    case "control":
      return security.control === "planning-write-api"
        ? "API de planejamento do chat ativa: registra conversas e planos e permite cancelá-los; nada é executado"
        : "nenhum (somente leitura)";
  }
}

/** Resumo do bloco `chat` do status 2.0 (só contagens). */
export function chatStatusText(chat: NonNullable<HealthView["chat"]>): string {
  const mode = chat.mode === "fail-closed" ? "falha fechada (rotas de chat indisponíveis até reiniciar o runtime)" : "normal";
  return `modo ${mode} · conversas ${chat.conversations.stored} / ${chat.conversations.capacity} · texto ${chat.textBytes.stored} / ${chat.textBytes.capacity} bytes · chaves de idempotência ${chat.idempotency.stored} / ${chat.idempotency.capacity}`;
}

export function connectionText(data: DashboardData, nowMs: number): string {
  switch (data.source) {
    case "demo":
      return "Fonte estática de demonstração; não há conexão com o runtime.";
    case "local":
      switch (data.connection) {
        case "connecting":
          return "Conectando ao runtime local…";
        case "online":
          return data.lastHeartbeatAt
            ? `Conectado; último batimento ${formatAge(ageSeconds(data.lastHeartbeatAt, nowMs))} (batimento indica conexão viva, não atividade de agente).`
            : "Conectado ao runtime local.";
        case "reconnecting":
          return "Reconectando ao runtime local…";
        case "misconfigured":
          return "Configuração do proxy local incompleta (token).";
        default:
          return "Runtime local offline.";
      }
    case "published": {
      if (data.lastUpdatedAt === null) return "Nenhum snapshot publicado válido disponível.";
      const age = formatAge(ageSeconds(data.lastUpdatedAt, nowMs));
      const when = formatDateTime(data.lastUpdatedAt);
      return data.connection === "online"
        ? `Snapshot publicado ${age} (${when}); o runtime estava online na publicação.`
        : `Runtime offline — último estado conhecido publicado ${age} (${when}).`;
    }
  }
}

/** Texto curto do selo de conexão. */
export function connectionBadge(data: DashboardData): string {
  if (data.source === "demo") return "DEMO";
  if (data.source === "published") return data.connection === "online" ? "PUBLICADO · RECENTE" : "PUBLICADO · OFFLINE";
  const map: Record<DashboardData["connection"], string> = {
    static: "LOCAL",
    connecting: "LOCAL · CONECTANDO",
    online: "LOCAL · ONLINE",
    reconnecting: "LOCAL · RECONECTANDO",
    offline: "LOCAL · OFFLINE",
    misconfigured: "LOCAL · CONFIGURAÇÃO",
  };
  return map[data.connection];
}
