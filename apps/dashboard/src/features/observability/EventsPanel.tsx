import type { CSSProperties } from "react";
import { agentCatalog } from "../../data/agentCatalog";
import { Icon } from "../../components/Icon";
import { SourceBadge } from "../../components/SourceBadge";
import { SOURCE_LABELS } from "../../services/observability/labels.ts";
import { formatDateTime } from "../../services/observability/mapping.ts";
import type { DashboardData } from "../../services/observability/types.ts";
import "./Observability.css";

const agentName = (id: string | null): string => (id === null ? "—" : agentCatalog.find((agent) => agent.id === id)?.name ?? id);
const agentColor = (id: string | null): string | undefined => agentCatalog.find((agent) => agent.id === id)?.accentColor;

/** Eventos reais (LOCAL ou PUBLICADO) e histórico de publicações. Em DEMO, o App mantém a lista fictícia rotulada. */
export function EventsPanel({ data }: { data: DashboardData }) {
  const events = data.events;
  return (
    <section className="content-card obs-card" aria-labelledby="real-events-title">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon tone-success"><Icon name="audit" size={20} /></span>
          <div>
            <h2 id="real-events-title">Eventos registrados pelo runtime</h2>
            <p>{data.source === "published" ? "Histórico resumido do último snapshot publicado (tipo, horário arredondado e agente; sem conteúdo)." : "Últimos eventos do Event Store local (sem payload)."}</p>
          </div>
        </div>
        <SourceBadge source={data.source}>{SOURCE_LABELS[data.source]}</SourceBadge>
      </div>

      {events.kind === "unavailable" && <p className="notice tone-warning"><Icon name="alert" size={16} /><span>Eventos indisponíveis: a fonte ainda não entregou dados válidos. Nenhum evento simulado é exibido.</span></p>}
      {events.kind === "real" && events.total === 0 && (
        <p className="empty-state" role="status">
          <Icon name="info" size={16} />
          <span>Nenhum evento registrado. Nenhum agente executa tarefas nesta etapa, e o batimento do SSE (que só indica conexão viva) não é registrado como evento.</span>
        </p>
      )}
      {events.kind === "real" && events.items.length > 0 && (
        <>
          <p className="obs-small">Total: {events.total} · exibindo {events.items.length}</p>
          <ul className="timeline">
            {events.items.map((item) => {
              const color = agentColor(item.agentId);
              return (
                <li className="timeline-item" key={item.key} style={color ? ({ "--item-color": color } as CSSProperties) : undefined}>
                  <span className="timeline-time">{formatDateTime(item.occurredAt)}</span>
                  <strong className="timeline-type">{item.type}</strong>
                  <span className="timeline-meta">
                    <span>{agentName(item.agentId)}</span>
                    {item.status && <span className="obs-small">{item.status === "pending" ? "pendente (fora de ordem)" : "aceito"}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {data.source === "published" && (
        <>
          <h3 className="section-subtitle"><Icon name="clock" size={16} />Histórico de publicações</h3>
          {data.history === null ? (
            <p className="notice"><Icon name="info" size={16} /><span>Histórico indisponível.</span></p>
          ) : (
            <ul className="timeline">
              {data.history.map((item) => (
                <li className="timeline-item" key={item.publishedAt}>
                  <span className="timeline-time">{formatDateTime(item.publishedAt)}</span>
                  <strong className="timeline-type">{item.eventsTotal} evento(s)</strong>
                  <span className="timeline-meta">{Object.values(item.agentsByStatus).reduce((sum, n) => sum + n, 0)} agentes · {item.agentsByStatus.resting} em repouso</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
