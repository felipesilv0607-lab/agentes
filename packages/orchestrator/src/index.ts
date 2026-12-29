/**
 * Orquestrador determinístico do Bloco 5A (ADR 0003 rev. 6, seção 7): roteia
 * uma mensagem para `plan`, `clarification` ou `forbidden`, sem IA, sem rede,
 * sem leitura de arquivos, sem relógio e sem aleatoriedade. Mesma entrada e
 * mesma `rulesVersion` → mesmo resultado.
 *
 * Não executa nada e não cria IDs: o runtime atribui identificadores, consulta
 * o Permission Engine para a prévia (sempre `executable: false`) e grava.
 * O texto deve ter sido validado antes (`normalizeMessageText`, contrato de chat).
 */

import type { Outcome, OutcomeReason } from "../../contracts/src/chat.ts";
import { hasSuspiciousToken, normalizeText } from "./normalize.ts";
import type { Language } from "./normalize.ts";
import { buildPlan } from "./plan.ts";
import type { PlanDraft } from "./plan.ts";
import { clarificationReply, forbiddenReply, planReply, SUSPICIOUS_TEXT_REPLY } from "./replies.ts";
import { analyzeMessage } from "./route.ts";
import { RULES_VERSION, validateRules } from "./rules.ts";

export { RULES_VERSION, validateRules } from "./rules.ts";
export { NOTICES } from "./plan.ts";
export type { PlanDraft, StepDraft } from "./plan.ts";
export { EXECUTION_UNAVAILABLE } from "./replies.ts";
export type { Language } from "./normalize.ts";

export interface RouteResult {
  rulesVersion: number;
  language: Language;
  outcome: Outcome;
  /** `null` se e somente se `outcome = "plan"`. */
  reason: OutcomeReason | null;
  /** Resposta por modelo fixo, sem o texto do usuário. */
  reply: string;
  /** Presente se e somente se `outcome = "plan"`. */
  plan: PlanDraft | null;
}

/** Ordem dos motivos de esclarecimento (seção 7.4, etapa 4). */
const PRE_SCORE_REASONS: readonly OutcomeReason[] = ["mixed-language", "ambiguous-exception", "double-negation", "ambiguous-negation"];

/** Roteia uma mensagem já validada. Função pura. */
export function routeMessage(text: string): RouteResult {
  const analysis = analyzeMessage(text);
  const base = { rulesVersion: RULES_VERSION, language: analysis.language };
  if (analysis.forbidden) return { ...base, outcome: "forbidden", reason: "publish-forbidden", reply: forbiddenReply(), plan: null };
  const clarify = (reason: OutcomeReason, agentCount: number | null = null): RouteResult => ({
    ...base,
    outcome: "clarification",
    reason,
    reply: clarificationReply(reason, agentCount, analysis.accepted.map((a) => a.intent)),
    plan: null,
  });
  // Revisão cruzada (M-1): palavra suspeita (confusável fora do mapa) → esclarecimento, nunca plano.
  // A recusa de publicação reconhecida continua ANTES (acima).
  if (hasSuspiciousToken(normalizeText(text))) return { ...base, outcome: "clarification", reason: "mixed-language", reply: SUSPICIOUS_TEXT_REPLY, plan: null };
  const early = PRE_SCORE_REASONS.find((reason) => analysis.flags.has(reason));
  if (early) return clarify(early);
  // K3: sem pedido verbal ou sem intenção aceita → no-intent.
  if (!analysis.hasVerbal || analysis.accepted.length === 0) return clarify("no-intent");
  const result = buildPlan(analysis);
  if (result.kind === "clarification") return clarify(result.reason, result.agentCount);
  return { ...base, outcome: "plan", reason: null, reply: planReply(result.plan), plan: result.plan };
}

export interface Orchestrator {
  readonly rulesVersion: number;
  route(text: string): RouteResult;
}

/**
 * Valida as regras contra o catálogo (todo agente existe e é alcançável; toda
 * responsabilidade existe) e falha fechada na criação se houver divergência.
 */
export function createOrchestrator(catalog: readonly { id: string; responsibilities: readonly string[] }[]): Orchestrator {
  const errors = validateRules(catalog);
  if (errors.length > 0) throw new Error(`regras do orquestrador inválidas para o catálogo: ${errors.join("; ")}`);
  return Object.freeze({ rulesVersion: RULES_VERSION, route: routeMessage });
}
