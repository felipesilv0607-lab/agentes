import type { CSSProperties } from "react";
import type { PlanDto, TaskDto } from "../../../../../packages/contracts/src/chat.ts";
import { Icon } from "../../components/Icon";
import { agentCatalog } from "../../data/agentCatalog";
import { appearanceFor } from "../virtual-office/agentAppearance";
import {
  ASSIGNMENT_STATE_LABELS,
  BLOCKED_BY_LABELS,
  CONSTRAINT_LABELS,
  INTENT_LABELS,
  KIND_LABELS,
  MODE_LABELS,
  PREVIEW_ACTION_LABELS,
  ROLE_LABELS,
  DEMO_SEAL,
  displayedAssignment,
  TASK_STATE_LABELS,
} from "./labels";

function agentName(agentId: string): string {
  return agentCatalog.find((agent) => agent.id === agentId)?.name ?? agentId;
}

function agentStyle(agentId: string): CSSProperties {
  const color = agentCatalog.find((agent) => agent.id === agentId)?.accentColor;
  return (color ? { "--agent-color": color } : {}) as CSSProperties;
}

/**
 * Cartão do plano (ADR 0003, seção 10): só planejamento. A prévia de permissão é sempre
 * "não executável nesta etapa", com os bloqueios fixos; a única ação é cancelar o plano.
 * Não existe ação de aprovar nem de executar.
 */
export function PlanCard({
  task,
  plan,
  demo,
  loading = false,
  cancelling,
  onCancel,
}: {
  task: TaskDto;
  plan: PlanDto | undefined;
  demo: boolean;
  /** Leitura do plano em andamento (N3). */
  loading?: boolean;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const cancellable = task.state === "planned";
  return (
    <article className="plan-card" aria-label={`Plano com ${task.stepCount} passos, estado ${TASK_STATE_LABELS[task.state]}`}>
      <header className="plan-card-header">
        <div>
          <span className="eyebrow">Plano proposto pelo orquestrador</span>
          <strong className={`plan-state state-${task.state}`}>{TASK_STATE_LABELS[task.state]}</strong>
          {plan && <span className="plan-mode">{MODE_LABELS[plan.mode]} · regras v{plan.rulesVersion}</span>}
        </div>
        {demo && <span className="source-badge source-demo"><i aria-hidden="true" />{DEMO_SEAL}</span>}
      </header>

      <p className="notice tone-warning plan-execution-notice">
        <Icon name="alert" size={16} />
        <span>Execução indisponível nesta etapa: nenhum agente executa este plano. Ele é só uma proposta de quem faria o quê.</span>
      </p>

      {!plan && loading && <p className="loading-state" role="status"><span className="spinner" aria-hidden="true" />Carregando plano...</p>}
      {!plan && !loading && <p className="plan-muted">Detalhes do plano não carregados.</p>}

      {plan && (
        <>
          {plan.intents.length > 0 && (
            <p className="plan-intents">
              <span>Intenções:</span> {plan.intents.map((intent) => `${INTENT_LABELS[intent.intent]}${intent.primary ? " (principal)" : ""}`).join(" · ")}
            </p>
          )}
          {(plan.constraints.length > 0 || plan.excluded.length > 0) && (
            <ul className="plan-tags" aria-label="Restrições e exclusões">
              {plan.constraints.map((constraint) => (
                <li key={`c-${constraint.kind}`} className="plan-tag">
                  {CONSTRAINT_LABELS[constraint.kind]} <small>(“{constraint.sourceTerms.join("”, “")}”)</small>
                </li>
              ))}
              {plan.excluded.map((exclusion) => (
                <li key={`e-${exclusion.intent}-${exclusion.agentId ?? ""}`} className={`plan-tag${exclusion.overriddenBy ? " is-overridden" : ""}`}>
                  Excluído: {INTENT_LABELS[exclusion.intent]}
                  {exclusion.overriddenBy === "mandatory-review" ? " — revisão obrigatória mantida" : ""} <small>(“{exclusion.sourceTerms.join("”, “")}”)</small>
                </li>
              ))}
            </ul>
          )}

          <ol className="plan-steps">
            {plan.steps.map((step) => (
              <li key={step.id} className="plan-step" style={agentStyle(step.agentId)}>
                <span className="agent-chip" aria-hidden="true">{appearanceFor(step.agentId).badge}</span>
                <div className="plan-step-body">
                  <div className="plan-step-title">
                    <strong>{step.order}. {agentName(step.agentId)}</strong>
                    <span>{ROLE_LABELS[step.role]} · {KIND_LABELS[step.kind]} · fase {step.phase}</span>
                    <span className={`plan-assignment state-${displayedAssignment(task.state, step.assignmentState)}`}>{ASSIGNMENT_STATE_LABELS[displayedAssignment(task.state, step.assignmentState)]}</span>
                  </div>
                  <p className="plan-step-why">
                    Por quê: {step.justification.intents.map((intent) => INTENT_LABELS[intent]).join(", ")}
                    {step.justification.matchedTerms.length > 0 && <> · termos “{step.justification.matchedTerms.join("”, “")}”</>}
                  </p>
                  <details className="plan-preview">
                    <summary>Prévia — não executável nesta etapa ({PREVIEW_ACTION_LABELS[step.permissionPreview.action]})</summary>
                    <p>Regra do Permission Engine: {step.permissionPreview.engineRule ?? "não se aplica (leitura)"}</p>
                    <ul>
                      {step.permissionPreview.blockedBy.map((item) => <li key={item}>{BLOCKED_BY_LABELS[item] ?? item}</li>)}
                    </ul>
                  </details>
                </div>
              </li>
            ))}
          </ol>

          {plan.notices.length > 0 && (
            <ul className="plan-notices">
              {plan.notices.map((notice) => <li key={notice}><Icon name="info" size={14} />{notice}</li>)}
            </ul>
          )}
        </>
      )}

      <footer className="plan-card-footer">
        <button type="button" className="button-secondary" onClick={onCancel} disabled={!cancellable || cancelling} aria-busy={cancelling}>
          {cancelling ? "Cancelando..." : "Cancelar plano"}
        </button>
        {!cancellable && <span className="plan-muted">Plano {TASK_STATE_LABELS[task.state].toLowerCase()}: nada a cancelar.</span>}
      </footer>
    </article>
  );
}
