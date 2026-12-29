import type { ReactNode } from "react";
import { agentStatusLabels } from "../../data/agentStatus";
import type { AgentStatus } from "../../types/agent";
import { Icon } from "../../components/Icon";
import type { IconName } from "../../components/Icon";
import { SourceBadge } from "../../components/SourceBadge";
import { chatStatusText, connectionBadge, connectionText, postureText, SOURCE_DESCRIPTIONS, SOURCE_LABELS } from "../../services/observability/labels.ts";
import { formatDateTime, formatDuration } from "../../services/observability/mapping.ts";
import type { DashboardData, HealthView } from "../../services/observability/types.ts";
import "./Observability.css";

const POSTURE_LABELS: Array<[keyof HealthView["security"], string]> = [
  ["bind", "Escuta"],
  ["authentication", "Autenticação"],
  ["agentExecution", "Execução de agentes"],
  ["executors", "Executores"],
  ["isolation", "Isolamento (Arquitetura B)"],
  ["docker", "Docker"],
  ["permissionEngine", "Permission Engine"],
  ["control", "Controle pela API"],
];

/** Tom do selo de conexão (o texto do selo continua sendo o sinal principal). */
const CONNECTION_TONES: Record<DashboardData["connection"], "success" | "warning" | "danger" | undefined> = {
  static: undefined,
  connecting: "warning",
  online: "success",
  reconnecting: "warning",
  offline: "danger",
  misconfigured: "danger",
};

function statusSummary(byStatus: Record<AgentStatus, number>): string {
  const parts = (Object.entries(byStatus) as Array<[AgentStatus, number]>).filter(([, count]) => count > 0).map(([status, count]) => `${count} ${agentStatusLabels[status].toLowerCase()}`);
  return parts.length > 0 ? parts.join(" · ") : "nenhum";
}

function Metric({ icon, label, children }: { icon: IconName; label: string; children: ReactNode }) {
  return (
    <div className="obs-metric">
      <dt><Icon name={icon} size={15} />{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function RuntimeHealthPanel({ data, now }: { data: DashboardData; now: number }) {
  const health = data.health;
  return (
    <section className="content-card obs-card" aria-labelledby="runtime-health-title">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon tone-success"><Icon name="pulse" size={20} /></span>
          <div>
            <h2 id="runtime-health-title">Saúde do runtime</h2>
            <p>{SOURCE_DESCRIPTIONS[data.source]}</p>
          </div>
        </div>
        {/* Região viva só no selo: muda quando o estado da conexão muda, não a cada atualização do relógio. */}
        <SourceBadge source={data.source} tone={CONNECTION_TONES[data.connection]} role="status" ariaLabel={`Estado da conexão: ${connectionBadge(data)}`}>{connectionBadge(data)}</SourceBadge>
      </div>
      <p className="obs-connection">{connectionText(data, now)}</p>
      {data.message && <p className="notice tone-danger" role="alert"><Icon name="alert" size={16} /><span>{data.message}</span></p>}

      {!health ? (
        <p className="empty-state">
          <Icon name="info" size={16} />
          <span>
            {data.source === "demo"
              ? "Em DEMO não há runtime conectado: saúde, disponibilidade e postura de segurança reais aparecem nas fontes LOCAL e PUBLICADO."
              : "Sem dados de saúde válidos no momento. Nada é exibido no lugar deles."}
          </span>
        </p>
      ) : (
        <>
          {data.source === "local" && data.connection !== "online" && (
            <p className="notice tone-warning" role="note">
              <Icon name="alert" size={16} />
              <span>Valores do último status recebido ({formatDateTime(data.healthUpdatedAt)}); podem não refletir o estado atual do runtime.</span>
            </p>
          )}
          <dl className="obs-metrics">
            <Metric icon="server" label="Versão do runtime">{health.runtimeVersion}</Metric>
            {health.startedAt ? (
              <Metric icon="clock" label="Ativo desde">{formatDateTime(health.startedAt)} <small>({formatDuration(health.uptimeSeconds)})</small></Metric>
            ) : (
              <Metric icon="clock" label="Tempo ativo na publicação">{health.uptimeBand ?? "—"}</Metric>
            )}
            <Metric icon="user" label="Agentes">{statusSummary(health.agentsByStatus)}</Metric>
            <Metric icon="events" label="Eventos registrados">{health.events.stored}{health.events.capacity !== null ? ` / ${health.events.capacity}` : ""}</Metric>
            {health.streams && <Metric icon="pulse" label="Streams SSE">{health.streams.active} / {health.streams.max}</Metric>}
            {health.connections && <Metric icon="layers" label="Conexões TCP">{health.connections.open} / {health.connections.max}</Metric>}
            <Metric icon="layers" label="Model Gateway">
              {health.modelGateway === "enabled" ? "ativado" : "desativado"}
              {health.modelProviders && (
                <small> ({health.modelProviders.filter((p) => p.configured).map((p) => p.id).join(", ") || "nenhum provedor configurado"}; sem rota HTTP)</small>
              )}
            </Metric>
          </dl>

          <h3 className="section-subtitle"><Icon name="shield" size={16} />Postura de segurança efetivamente configurada</h3>
          <ul className="obs-posture">
            {POSTURE_LABELS.map(([key, label]) => (
              <li key={key}><strong>{label}</strong><span>{postureText(key, health.security)}</span></li>
            ))}
          </ul>

          {health.chat && <p className="obs-small">Chat (Bloco 5A, somente local): {chatStatusText(health.chat)}.</p>}

          {health.rejected && (
            <p className="obs-small">
              Requisições recusadas desde o início (somente local, nunca publicadas): sem token {health.rejected.unauthorized} · Host {health.rejected.hostNotAllowed} · Origin {health.rejected.originNotAllowed} · limite de streams {health.rejected.tooManyStreams}
              {health.rejected.writeForbidden !== undefined && <> · token sem escrita {health.rejected.writeForbidden}</>}
              {health.rejected.rateLimited !== undefined && <> · limite de taxa {health.rejected.rateLimited}</>}.
            </p>
          )}
        </>
      )}
      <p className="obs-small">Fonte: {SOURCE_LABELS[data.source]}</p>
    </section>
  );
}
