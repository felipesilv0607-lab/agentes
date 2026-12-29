/**
 * Respostas do orquestrador por modelos fixos (ADR 0003 rev. 6, seções 4.1 e
 * 7.8). Nunca contêm o texto do usuário: só identificadores de agentes e de
 * intenções, contagens e textos fixos. Módulo puro.
 */

import type { IntentId, OutcomeReason } from "../../contracts/src/chat.ts";
import type { PlanDraft } from "./plan.ts";

export const EXECUTION_UNAVAILABLE = "Execução indisponível nesta etapa: executores bloqueados (A-M3, R-01, R-02, R-03).";

const KIND_LABELS: Record<string, string> = {
  analysis: "análise",
  implementation: "implementação",
  test: "testes",
  review: "revisão",
  documentation: "documentação",
  ci: "CI",
  consolidation: "consolidação",
};

const CLARIFICATIONS: Record<Exclude<OutcomeReason, "publish-forbidden" | "plan-too-large">, string> = {
  "mixed-language": "Não consegui interpretar o pedido com segurança: a mensagem mistura português e inglês junto de \"no\". Reescreva o pedido em um único idioma.",
  "ambiguous-exception": "A exceção do pedido é ambígua (\"salvo\" ou \"menos\" sem complemento). Reescreva usando \"exceto\" ou \"salvo se\".",
  "double-negation": "O pedido tem dupla negação (por exemplo, \"não deixe de\" ou \"não esqueça\"). Diga de forma afirmativa o que deve ser feito.",
  "ambiguous-negation": "Não consegui interpretar uma negação ou restrição do pedido. Diga explicitamente o que não deve ser alterado (por exemplo, \"não altere os testes\").",
  "no-intent": "Não identifiquei um pedido de trabalho. Exemplos: \"Implemente o filtro de busca\", \"Corrija o bug do login\", \"Revise o código do runtime\".",
  "conflicting-intents": "O pedido pede e exclui a mesma atividade. Reformule indicando só o que deve ser feito.",
  "incompatible-constraint": "Uma restrição do pedido impede a atividade principal (por exemplo, corrigir sem alterar código). Reformule o pedido ou a restrição.",
};

export function planReply(plan: PlanDraft): string {
  const steps = plan.steps.map((step) => `${step.order}. ${step.agentId} (${KIND_LABELS[step.kind] ?? step.kind})`).join("; ");
  const mode = plan.mode === "analysis" ? "somente análise" : "mudança";
  return `Plano proposto (${mode}) com ${plan.steps.length} passo(s): ${steps}. ${EXECUTION_UNAVAILABLE} Você pode cancelar o plano ou reformular o pedido.`;
}

export function clarificationReply(reason: OutcomeReason, agentCount: number | null, intents: readonly IntentId[]): string {
  if (reason === "plan-too-large") {
    return `O pedido exigiria ${agentCount ?? "mais de 5"} agentes; o limite é 5 por plano. Intenções reconhecidas: ${intents.join(", ") || "nenhuma"}. Divida o pedido em partes menores.`;
  }
  if (reason === "publish-forbidden") return forbiddenReply();
  return CLARIFICATIONS[reason];
}

export function forbiddenReply(): string {
  return "Publicação não é permitida pelo chat (deploy, push, commit, merge, release ou pull request). Nada foi criado; a publicação continua manual e humana.";
}

/** Revisão cruzada (M-1): palavra com letras de outro alfabeto ou que imitam letras. */
export const SUSPICIOUS_TEXT_REPLY = "Não consegui interpretar o pedido com segurança: há palavras com letras de outros alfabetos ou caracteres que imitam letras. Reescreva o pedido só com letras comuns.";
