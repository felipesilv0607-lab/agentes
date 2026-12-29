import { useCallback, useMemo, useState } from "react";
import { navigation } from "./mocks/dashboard";
import { VirtualOffice } from "./features/virtual-office/VirtualOffice";
import { ChatPanel } from "./features/chat/ChatPanel";
import { useChat } from "./services/chat/selectChatProvider.ts";
import { executionClient, useExecutions } from "./services/execution/selectExecutionClient.ts";
import { proposedAgentIds, tasksForAgent } from "./services/chat/types.ts";
import { EventsPanel } from "./features/observability/EventsPanel";
import { RuntimeHealthPanel } from "./features/observability/RuntimeHealthPanel";
import { Icon } from "./components/Icon";
import type { IconName } from "./components/Icon";
import { SourceBadge } from "./components/SourceBadge";
import { SOURCE_LABELS } from "./services/observability/labels.ts";
import { useDashboardData, useNow } from "./services/observability/useDashboardData.ts";
import type { PanelId } from "./types/dashboard";

const SOURCE_BADGES = { demo: "MODO DEMO", local: "DADOS LOCAIS · RUNTIME", published: "SNAPSHOT PUBLICADO" } as const;
const SOURCE_ENVIRONMENT = { demo: "Ambiente demonstrativo", local: "Runtime local (somente leitura)", published: "Demonstração pública (somente leitura)" } as const;
const SOURCE_FOOTER = {
  demo: "Dados sintéticos — não representam atividade real",
  local: "Dados reais do runtime local; painéis marcados como DEMO continuam sintéticos",
  published: "Último snapshot real publicado; painéis marcados como DEMO continuam sintéticos",
} as const;

const NAV_ICONS: Record<PanelId, IconName> = {
  monitoring: "monitoring",
  chat: "chat",
  security: "security",
  workflow: "workflow",
  audit: "audit",
};

const panelCopy: Record<PanelId, { title: string; description: string }> = {
  monitoring: { title: "Monitoramento", description: "Visão demonstrativa dos agentes e das atividades do sistema." },
  chat: { title: "Conversas", description: "Peça uma tarefa e veja o plano: quais dos nove agentes fariam cada passo. Só planejamento; nada é executado." },
  security: { title: "Segurança", description: "Acompanhamento ilustrativo dos controles e das 16 categorias do padrão." },
  workflow: { title: "Fluxo de trabalho", description: "Exemplo de tarefas, delegações, revisões e aprovações." },
  audit: { title: "Logs e evidências", description: "Exemplo de histórico e rastreabilidade. Nenhum evento é real." }
};

/** Textos dos painéis que têm fonte real (LOCAL/PUBLICADO). Os demais continuam DEMO. */
const realPanelCopy: Partial<Record<PanelId, { description: string }>> = {
  monitoring: { description: "Estado real dos agentes e saúde do runtime. Nenhum agente executa tarefas nesta etapa." },
  audit: { description: "Eventos reais registrados pelo runtime, sem conteúdo (payload)." },
};

const SECURITY_CATEGORIES = ["Aplicação", "Autenticação", "Autorização", "Dados e privacidade", "Segredos", "API e comunicação", "Infraestrutura", "Dependências", "Código seguro", "Testes de segurança", "Logs e monitoramento", "Resposta a incidentes", "Backup e continuidade", "Segurança de IA", "CI/CD", "Governança"];
const WORKFLOW_STEPS = ["Analisar", "Planejar", "Implementar", "Testar", "Revisar", "Apresentar"];
const DEMO_EVENTS = [["09:42:00", "DEMO.task.completed", "Evento fictício · DEMO-024"], ["09:35:12", "DEMO.review.started", "Evento fictício · DEMO-023"], ["09:18:44", "DEMO.security.pending", "Evento fictício · DEMO-022"]] as const;

function App() {
  const [activePanel, setActivePanel] = useState<PanelId>("monitoring");
  const data = useDashboardData();
  const now = useNow();
  const isDemo = data.source === "demo";
  const current = isDemo ? panelCopy[activePanel] : { ...panelCopy[activePanel], ...realPanelCopy[activePanel] };
  const chat = useChat();
  const executions = useExecutions();
  const proposed = useMemo(() => proposedAgentIds(chat), [chat]);
  const agentTasks = useCallback((agentId: string) => tasksForAgent(chat, agentId), [chat]);
  // Pages e builds: sem chat, o item "Conversas" não aparece (H6).
  const navItems = chat.kind === "unavailable" ? navigation.filter((item) => item.id !== "chat") : navigation;
  // ADR 0003, seção 10: com o chat ativo, o LOCAL deixa de ser só leitura (planejamento sem execução).
  const chatActive = chat.availability === "available";
  const environment = data.source === "local" && chatActive ? "Runtime local (leitura e chat de planejamento sem execução)" : SOURCE_ENVIRONMENT[data.source];

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#inicio" aria-label="Agente.s início">
        <span className="brand-mark" aria-hidden="true">A.</span>
        <span className="brand-copy"><strong>Agente.s</strong><small>AI SOFTWARE FACTORY</small></span>
      </a>
      <nav aria-label="Navegação principal">
        <div className="nav-section-label">Workspace</div>
        <div className="main-nav">
          {navItems.map(item => <button className={`nav-item ${activePanel === item.id ? "active" : ""}`}
            key={item.id} type="button" onClick={() => setActivePanel(item.id)}
            aria-label={item.label}
            aria-current={activePanel === item.id ? "page" : undefined}>
            <Icon name={NAV_ICONS[item.id]} size={20} />
            <span className="nav-label">{item.label}</span>
          </button>)}
        </div>
      </nav>
      <div className="sidebar-bottom">
        <div className="sidebar-source">
          <SourceBadge source={data.source}>FONTE {SOURCE_LABELS[data.source]}</SourceBadge>
          <p>{environment}</p>
        </div>
        <div className="profile">
          <div className="profile-avatar" aria-hidden="true">FL</div>
          <div className="profile-copy"><strong>Administrador</strong><small>{chatActive ? "Leitura e chat de planejamento" : "Acesso somente leitura"}</small></div>
        </div>
      </div>
    </aside>
    <main className="main-content" id="inicio">
      <header className="topbar">
        <a className="topbar-brand" href="#inicio" aria-label="Agente.s início">
          <span className="brand-mark" aria-hidden="true">A.</span>Agente.s
        </a>
        <div className="breadcrumb">Workspace <span className="breadcrumb-sep" aria-hidden="true">/</span> <strong>{current.title}</strong></div>
        <div className="topbar-right">
          <span className="environment">{environment} · fonte {SOURCE_LABELS[data.source]}</span>
          <span className="avatar-small" aria-hidden="true">FL</span>
        </div>
      </header>
      <section className="page-content">
        <div className="page-heading">
          <div>
            <div className="eyebrow">Central de operações</div>
            <h1>{current.title}</h1>
            <p>{current.description}</p>
          </div>
          <SourceBadge source={data.source}>{SOURCE_BADGES[data.source]}</SourceBadge>
        </div>

        {activePanel === "monitoring" && <div className="monitoring-stack">
          <VirtualOffice data={data} proposedAgentIds={proposed} agentTasks={chatActive ? agentTasks : undefined} chatPlanning={chatActive} />
          <RuntimeHealthPanel data={data} now={now} />
        </div>}

        {activePanel === "chat" && <div className="monitoring-stack">
          <ChatPanel chat={chat} execution={{ state: executions, client: executionClient }} />
          {chat.availability !== "unavailable" && <VirtualOffice data={data} proposedAgentIds={proposed} agentTasks={chatActive ? agentTasks : undefined} chatPlanning={chatActive} />}
        </div>}

        {activePanel === "security" && <section className="content-card panel-card" aria-labelledby="security-title">
          <div className="card-header">
            <div className="card-title">
              <span className="card-icon tone-info"><Icon name="security" size={20} /></span>
              <div><h2 id="security-title">Baseline de segurança</h2><p>16 categorias definidas no padrão global do Agente.s.</p></div>
            </div>
            <SourceBadge source="demo">DEMO</SourceBadge>
          </div>
          <ul className="category-grid">{SECURITY_CATEGORIES.map((item, index) =>
            <li className="category-item" key={item}><span>{String(index + 1).padStart(2, "0")}</span>{item}</li>)}</ul>
          <p className="notice"><Icon name="info" size={16} /><span>DEMO — conteúdo demonstrativo. A presença de uma categoria na interface não comprova a implementação ou aprovação de seus controles.{isDemo ? "" : " A postura de segurança real do runtime está no painel \"Saúde do runtime\" (Monitoramento)."}</span></p>
        </section>}

        {activePanel === "workflow" && <section className="content-card panel-card" aria-labelledby="workflow-title">
          <div className="card-header">
            <div className="card-title">
              <span className="card-icon"><Icon name="workflow" size={20} /></span>
              <div><h2 id="workflow-title">Esteira de trabalho</h2><p>Fluxo ilustrativo de execução e revisão.</p></div>
            </div>
            <SourceBadge source="demo">DEMO</SourceBadge>
          </div>
          <ol className="workflow-steps">{WORKFLOW_STEPS.map((step, index) =>
            <li className="workflow-step" key={step}><span>{index + 1}</span><strong>{step}</strong></li>)}</ol>
          <p className="notice"><Icon name="info" size={16} /><span>DEMO — sem fonte real. As etapas representam o fluxo documentado do projeto; nenhuma tarefa está sendo executada por agentes nesta versão.</span></p>
        </section>}

        {activePanel === "audit" && !isDemo && <EventsPanel data={data} />}
        {activePanel === "audit" && isDemo && <section className="content-card panel-card" aria-labelledby="audit-title">
          <div className="card-header">
            <div className="card-title">
              <span className="card-icon tone-success"><Icon name="audit" size={20} /></span>
              <div><h2 id="audit-title">Registro de eventos</h2><p>Exemplo visual de trilha de auditoria.</p></div>
            </div>
            <SourceBadge source="demo">DEMO</SourceBadge>
          </div>
          <ul className="timeline">{DEMO_EVENTS.map(event =>
            <li className="timeline-item" key={event[1]}>
              <span className="timeline-time">{event[0]}</span>
              <strong className="timeline-type">{event[1]}</strong>
              <span className="timeline-meta">{event[2]}</span>
            </li>)}</ul>
          <p className="notice"><Icon name="info" size={16} /><span>Não há conexão com o Codex App Server nem persistência de eventos nesta etapa.</span></p>
        </section>}

        <footer className="page-footer"><span>Agente.s · Fundação do dashboard</span>
          <span>{SOURCE_FOOTER[data.source]}</span></footer>
      </section>
    </main>
  </div>;
}
export default App;
