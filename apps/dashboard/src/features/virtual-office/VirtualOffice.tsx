import { lazy, Suspense, useState } from "react";
import type { CSSProperties } from "react";
import { agentCatalog } from "../../data/agentCatalog";
import {
  agentStatusClassNames as statusClasses,
  agentStatusLabels as statusLabels,
} from "../../data/agentStatus";
import { Icon } from "../../components/Icon";
import { appearanceFor } from "./agentAppearance";
import { SourceBadge } from "../../components/SourceBadge";
import { formatDateTime } from "../../services/observability/mapping.ts";
import { SOURCE_LABELS } from "../../services/observability/labels.ts";
import type { DashboardData } from "../../services/observability/types.ts";
import type { TaskDto } from "../../../../../packages/contracts/src/chat.ts";
import { ASSIGNMENT_STATE_LABELS, displayedAssignment, TASK_STATE_LABELS } from "../chat/labels";
import type { AgentAccessMode, AgentTeam } from "../../types/agent";
import "./VirtualOffice.css";

const VirtualOfficeScene = lazy(() =>
  import("./VirtualOfficeScene").then((module) => ({
    default: module.VirtualOfficeScene,
  })),
);

const HEADINGS: Record<DashboardData["source"], { text: string; badge: string; floor: string; summary: string }> = {
  demo: {
    text: "Visão demonstrativa da equipe de agentes do Agente.s.",
    badge: "SIMULAÇÃO DEMO",
    floor: "Ambiente 3D demonstrativo. Os agentes e suas atividades utilizam dados simulados.",
    summary: "Dados sintéticos — nenhuma execução real está conectada.",
  },
  local: {
    text: "Estado real dos agentes, lido do runtime local.",
    badge: "DADOS LOCAIS",
    floor: "Estados reais do runtime. Nenhum agente executa tarefas nesta etapa: todos permanecem em repouso até existir execução registrada.",
    summary: "Fonte: runtime local (somente leitura).",
  },
  published: {
    text: "Último estado conhecido dos agentes, publicado pelo desenvolvedor.",
    badge: "SNAPSHOT PUBLICADO",
    floor: "Último estado conhecido publicado — não é o estado atual. Nenhum agente executa tarefas nesta etapa.",
    summary: "Fonte: snapshot público validado (somente leitura).",
  },
};

/** Metadados do catálogo (governança), traduzidos para exibição. */
const TEAM_LABELS: Record<AgentTeam, string> = {
  planning: "Planejamento",
  build: "Construção",
  quality: "Qualidade",
  knowledge: "Conhecimento",
};
const ACCESS_LABELS: Record<AgentAccessMode, string> = {
  "read-only": "Somente leitura",
  "workspace-write": "Escrita no workspace",
  "tests-only": "Somente testes",
  "ci-cd-without-publish": "CI/CD sem publicação",
  "docs-only": "Somente documentação",
};

const RELATED_EVENTS_LIMIT = 4;

function agentStyle(agentId: string): CSSProperties {
  const color = agentCatalog.find((definition) => definition.id === agentId)?.accentColor;
  return (color ? { "--agent-color": color } : {}) as CSSProperties;
}

const NO_PROPOSED: ReadonlySet<string> = new Set();

/**
 * `proposedAgentIds`: agentes propostos nos planos ativos da conversa aberta (ADR 0003,
 * seção 10). É só destaque visual: o estado e a animação continuam vindo do runtime.
 */
/** Com o chat ativo no LOCAL, os textos deixam de dizer "somente leitura" (ADR 0003, seção 10). */
const LOCAL_WITH_CHAT = {
  floor: "Estados reais do runtime. O chat faz só planejamento sem execução: agentes propostos aparecem destacados, mas nenhum executa tarefas nesta etapa.",
  summary: "Fonte: runtime local (leitura; chat de planejamento sem execução).",
} as const;

export function VirtualOffice({
  data,
  proposedAgentIds = NO_PROPOSED,
  agentTasks,
  chatPlanning = false,
}: {
  data: DashboardData;
  proposedAgentIds?: ReadonlySet<string>;
  /** Atribuições propostas por agente, com a conversa de origem (ausente sem chat). */
  agentTasks?: (agentId: string) => Array<{ task: TaskDto; conversationTitle: string }>;
  chatPlanning?: boolean;
}) {
  const snapshot = data.agents;
  const copy = data.source === "local" && chatPlanning ? { ...HEADINGS.local, ...LOCAL_WITH_CHAT } : HEADINGS[data.source];
  const [selectedAgentId, setSelectedAgentId] = useState<string>(
    snapshot.agents[0]?.id ?? "",
  );
  const selectedAgent =
    snapshot.agents.find((agent) => agent.id === selectedAgentId) ??
    snapshot.agents[0];
  const definition = selectedAgent ? agentCatalog.find((item) => item.id === selectedAgent.id) : undefined;
  const relatedEvents =
    data.events.kind === "real" && selectedAgent
      ? data.events.items.filter((item) => item.agentId === selectedAgent.id)
      : [];

  return (
    <section className="virtual-office content-card" aria-labelledby="virtual-office-title">
      <div className="card-header">
        <div className="card-title">
          <span className="card-icon"><Icon name="office" size={20} /></span>
          <div>
            <span className="eyebrow">Ambiente de operações</span>
            <h2 id="virtual-office-title">Escritório virtual</h2>
            <p>{copy.text}</p>
          </div>
        </div>
        <SourceBadge source={data.source}>{copy.badge}</SourceBadge>
      </div>
      {data.agentsAreLastKnown && snapshot.agents.length > 0 && (
        <p className="notice tone-warning" role="status">
          <Icon name="clock" size={16} />
          <span>Último estado conhecido ({data.source === "published" ? "publicado em" : "recebido em"} {formatDateTime(data.lastUpdatedAt)}), não o estado atual.</span>
        </p>
      )}
      {snapshot.agents.length === 0 && (
        <p className="notice tone-warning" role="status">
          <Icon name="alert" size={16} />
          <span>Nenhum estado real de agente disponível{data.message ? `: ${data.message}` : "."} Nenhum dado simulado é exibido no lugar.</span>
        </p>
      )}

      <div className="office-layout">
        <div className="office-floor" role="group" aria-label="Estações de trabalho dos agentes">
          <Suspense
            fallback={
              <div className="office-scene office-scene-loading loading-state" role="status">
                <span className="spinner" aria-hidden="true" />
                Carregando ambiente 3D...
              </div>
            }
          >
            <VirtualOfficeScene
              agents={snapshot.agents}
              selectedAgentId={selectedAgent?.id ?? ""}
              proposedAgentIds={proposedAgentIds}
              onSelect={setSelectedAgentId}
            />
          </Suspense>
          <div
            className="office-agent-picker"
            role="group"
            aria-label="Selecionar agente (alternativa acessível ao escritório 3D)"
          >
            {snapshot.agents.map((agent) => {
              const isSelected = agent.id === selectedAgent?.id;
              const isProposed = proposedAgentIds.has(agent.id);
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={`office-agent-option${isSelected ? " is-selected" : ""}${isProposed ? " is-proposed" : ""}`}
                  style={agentStyle(agent.id)}
                  // Seleção única: indica o agente atual (aria-pressed sugeriria
                  // um botão liga/desliga, mas clicar no selecionado não o desmarca).
                  aria-current={isSelected ? "true" : undefined}
                  aria-label={`${agent.name}, ${agent.role}, estado: ${statusLabels[agent.status]}${isProposed ? ", proposto no plano da conversa" : ""}`}
                  onClick={() => setSelectedAgentId(agent.id)}
                >
                  <span className="agent-chip" aria-hidden="true">{appearanceFor(agent.id).badge}</span>
                  <span className="office-agent-copy">
                    <strong>{agent.name}</strong>
                    <span className={`agent-status status-${statusClasses[agent.status]}`}>
                      <i aria-hidden="true" />
                      {statusLabels[agent.status]}
                    </span>
                    {isProposed && <span className="office-agent-proposed">Proposto no plano</span>}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="office-floor-note">{copy.floor}</p>
        </div>

        <aside className="agent-inspector" aria-live="polite" aria-label="Inspetor do agente selecionado" style={selectedAgent ? agentStyle(selectedAgent.id) : undefined}>
          {selectedAgent ? (
            <>
              <div className="inspector-header">
                <div className="inspector-avatar" aria-hidden="true">{appearanceFor(selectedAgent.id).badge}</div>
                <div className="inspector-identity">
                  <span className="eyebrow">Agente selecionado</span>
                  <h3>{selectedAgent.name}</h3>
                  <p className="inspector-role">{selectedAgent.role}</p>
                </div>
              </div>
              <div className={`agent-status is-pill status-${statusClasses[selectedAgent.status]}`}>
                <i aria-hidden="true" />
                {statusLabels[selectedAgent.status]}
              </div>
              {proposedAgentIds.has(selectedAgent.id) && (
                <p className="inspector-proposed">Proposto no plano da conversa aberta (só planejamento; não executa).</p>
              )}

              {definition && (
                <dl className="inspector-meta">
                  <div><dt>Equipe</dt><dd>{TEAM_LABELS[definition.team]}</dd></div>
                  <div><dt>Acesso declarado</dt><dd>{ACCESS_LABELS[definition.accessMode]}</dd></div>
                </dl>
              )}

              <div className="inspector-section">
                <h4>Tarefa atual</h4>
                <p className="inspector-task">
                  {data.source === "published"
                    ? "Não publicada (a tarefa nunca entra no snapshot público)"
                    : selectedAgent.currentTask ?? "Nenhuma tarefa atribuída"}
                </p>
              </div>
              <div className="inspector-section">
                <h4>Última atividade</h4>
                <p className="inspector-time"><Icon name="clock" size={14} />{selectedAgent.lastActivity}</p>
              </div>

              {definition && definition.responsibilities.length > 0 && (
                <div className="inspector-section">
                  <h4>Responsabilidades <small>(catálogo)</small></h4>
                  <ul className="inspector-list">
                    {definition.responsibilities.map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              )}

              <div className="inspector-section">
                <h4>Eventos relacionados <small>({SOURCE_LABELS[data.source]})</small></h4>
                {data.events.kind === "demo" && <p className="inspector-muted">Em DEMO não há eventos reais. A trilha fictícia fica em "Logs e evidências".</p>}
                {data.events.kind === "unavailable" && <p className="inspector-muted">Eventos indisponíveis: a fonte ainda não entregou dados válidos.</p>}
                {data.events.kind === "real" && relatedEvents.length === 0 && <p className="inspector-muted">Nenhum evento registrado para este agente.</p>}
                {relatedEvents.length > 0 && (
                  <ul className="inspector-events">
                    {relatedEvents.slice(0, RELATED_EVENTS_LIMIT).map((item) => (
                      <li key={item.key}><span>{formatDateTime(item.occurredAt)}</span><strong className="mono">{item.type}</strong></li>
                    ))}
                  </ul>
                )}
              </div>

              {agentTasks ? (
                <div className="inspector-section">
                  <h4>Tarefas deste agente <small>(propostas pelo chat)</small></h4>
                  {agentTasks(selectedAgent.id).length === 0 ? (
                    <p className="inspector-muted">Nenhum plano propõe este agente. Execução de agentes não existe nesta versão.</p>
                  ) : (
                    <ul className="inspector-events">
                      {agentTasks(selectedAgent.id).slice(0, RELATED_EVENTS_LIMIT).map(({ task, conversationTitle }) => (
                        <li key={task.id}><span>{conversationTitle}</span><strong>Plano {TASK_STATE_LABELS[task.state].toLowerCase()} · atribuição {ASSIGNMENT_STATE_LABELS[displayedAssignment(task.state, "proposed")].toLowerCase()}</strong></li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <div className="inspector-reserved" aria-disabled="true">
                  <Icon name="chat" size={18} />
                  <div>
                    <strong>Tarefas e conversa</strong>
                    <p>O chat só existe localmente e só propõe planos. Execução de agentes não existe nesta versão.</p>
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="empty-state"><Icon name="info" size={16} /><span>Nenhum agente disponível.</span></p>
          )}
          <span className="inspector-source">Fonte dos dados: {SOURCE_LABELS[data.source]}</span>
        </aside>
      </div>

      <div className="office-summary">
        <span>{snapshot.agents.length} agentes exibidos</span>
        <span>{copy.summary}</span>
      </div>
    </section>
  );
}
