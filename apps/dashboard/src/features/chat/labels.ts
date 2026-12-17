/** Rótulos em português dos valores do contrato de chat (exibição; nunca enviados). */

/** Selo do DEMO (ADR 0003, seção 10): no cabeçalho da conversa e em cada plano. */
export const DEMO_SEAL = "DEMO — simulação local, nada é salvo nem executado";

import type {
  AssignmentState,
  ConstraintKind,
  IntentId,
  OutcomeReason,
  PlanMode,
  PreviewAction,
  StepKind,
  StepRole,
  TaskState,
} from "../../../../../packages/contracts/src/chat.ts";

export const TASK_STATE_LABELS: Record<TaskState, string> = {
  planned: "Planejado",
  queued: "Na fila",
  running: "Em execução",
  completed: "Concluído",
  failed: "Falhou",
  blocked: "Bloqueado",
  cancelled: "Cancelado",
};

/**
 * Estado exibido do passo (M4). O plano gravado é imutável (runtime e DEMO): o cancelamento
 * é estado da TAREFA. Passo ainda "proposto" de uma tarefa cancelada aparece como cancelado.
 */
export function displayedAssignment(taskState: TaskState, assignment: AssignmentState): AssignmentState {
  return taskState === "cancelled" && assignment === "proposed" ? "cancelled" : assignment;
}

export const ASSIGNMENT_STATE_LABELS: Record<AssignmentState, string> = {
  proposed: "Proposto",
  accepted: "Aceito",
  running: "Em execução",
  completed: "Concluído",
  failed: "Falhou",
  blocked: "Bloqueado",
  cancelled: "Cancelado",
  rejected: "Recusado",
};

export const INTENT_LABELS: Record<IntentId | "publish", string> = {
  implement: "Implementação",
  fix: "Correção",
  test: "Testes",
  "code-review": "Revisão de código",
  security: "Segurança",
  "accessibility-ux": "Acessibilidade e UX",
  documentation: "Documentação",
  "ci-cd": "CI/CD",
  architecture: "Arquitetura",
  coordination: "Coordenação",
  publish: "Publicação",
};

export const CONSTRAINT_LABELS: Record<ConstraintKind, string> = {
  "no-publish": "Sem publicação",
  "no-test-changes": "Sem alterar testes",
  "no-code-changes": "Sem alterar código",
  "no-doc-changes": "Sem alterar documentação",
  "no-ci-changes": "Sem alterar CI",
  "read-only": "Somente leitura",
};

export const ROLE_LABELS: Record<StepRole, string> = {
  primary: "Principal",
  support: "Apoio",
  review: "Revisão",
  consolidation: "Consolidação",
};

export const KIND_LABELS: Record<StepKind, string> = {
  analysis: "Análise",
  implementation: "Implementação",
  test: "Testes",
  review: "Revisão",
  documentation: "Documentação",
  ci: "CI",
  consolidation: "Consolidação",
};

export const MODE_LABELS: Record<PlanMode, string> = {
  change: "Alteração (planejada)",
  analysis: "Análise",
};

export const PREVIEW_ACTION_LABELS: Record<PreviewAction, string> = {
  read: "Leitura",
  "write/isolated-workspace": "Escrita em workspace isolado",
};

/** Motivos de esclarecimento (a resposta do orquestrador já explica; isto é só o selo). */
export const REASON_LABELS: Record<OutcomeReason, string> = {
  "incompatible-constraint": "Restrição incompatível",
  "no-intent": "Pedido sem ação reconhecida",
  "mixed-language": "Idiomas misturados",
  "double-negation": "Dupla negação",
  "ambiguous-negation": "Negação ambígua",
  "ambiguous-exception": "Exceção ambígua",
  "plan-too-large": "Plano grande demais",
  "conflicting-intents": "Pedidos conflitantes",
  "publish-forbidden": "Publicação proibida",
};

/** Bloqueios fixos da prévia (ADR 0003, seção 8). */
export const BLOCKED_BY_LABELS: Record<string, string> = {
  "A-M3": "A-M3: verificação de escopo sem bloqueio técnico",
  "R-01": "R-01: lista de escrita de governança",
  "R-02": "R-02: leitura permitida por padrão",
  "R-03": "R-03: validação de caminho só léxica",
  "executor-not-implemented": "Executor não implementado (bloco 5B)",
  "isolation-disabled": "Isolamento desligado (bloco 6)",
};
