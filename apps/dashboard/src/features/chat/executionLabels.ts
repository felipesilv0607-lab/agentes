import type { ExecutionReason, ExecutionState } from "../../../../../packages/contracts/src/execution.ts";

/** Estados como o runtime os informa (nunca inferidos pela tela). */
export const EXECUTION_STATE_LABELS: Record<ExecutionState, string> = {
  "awaiting-approval": "Aguardando aprovação",
  queued: "Na fila",
  preparing: "Preparando a cópia isolada do código",
  running: "Em execução",
  validating: "Validando alterações",
  completed: "Concluída (confirmada pelo runtime)",
  failed: "Falhou",
  cancelled: "Cancelada",
  expired: "Expirada",
  "budget-exceeded": "Orçamento esgotado",
};

export const EXECUTION_REASON_LABELS: Record<ExecutionReason, string> = {
  "runtime-restarted": "o runtime foi reiniciado (nenhuma execução é retomada)",
  "cancelled-by-user": "cancelada por você",
  "task-not-planned": "o plano deixou de estar ativo",
  "approval-window-expired": "o prazo para aprovar terminou",
  "too-many-code-attempts": "código de aprovação errado 5 vezes",
  "budget-steps": "limite de passos",
  "budget-toolCalls": "limite de chamadas de ferramenta",
  "budget-sandboxRounds": "limite de rodadas no ambiente isolado",
  "budget-wallClockMs": "limite de tempo total",
  "budget-modelTokens": "limite de tokens do modelo",
  "workspace-failed": "falha ao montar a cópia isolada do código",
  "loop-start-failed": "o processo do agente não iniciou",
  "loop-exited": "o processo do agente terminou antes da hora",
  "loop-protocol": "mensagem inválida do processo do agente",
  "loop-gave-up": "o agente desistiu",
  "sandbox-failed": "falha no ambiente isolado (sandbox)",
  "stop-unconfirmed": "a parada do processo do agente NÃO foi confirmada (verifique o computador)",
  "sandbox-stop-unconfirmed": "a parada do contêiner NÃO foi confirmada pelo Docker (verifique e remova contêineres do sandbox)",
  "isolation-unavailable": "o isolamento do processo do agente não está garantido neste ambiente (rede)",
  "validation-failed": "as alterações foram reprovadas pelo validador",
  "internal-error": "erro interno (nada foi aplicado)",
};

export const TOOL_LABELS: Record<string, string> = {
  list_files: "listar arquivos",
  read_file: "ler arquivo",
  write_file: "escrever na cópia isolada do código",
  run_command: "comando fixo no ambiente isolado",
};
