/**
 * Construção do plano (ADR 0003 rev. 6, seção 7.6) e limites (seção 7.7).
 * Entrada: a análise da mensagem. Saída: plano sem identificadores (o runtime
 * atribui IDs e a regra do Permission Engine) ou motivo de esclarecimento.
 * Módulo puro.
 */

import type { ConstraintDto, ConstraintKind, ExclusionDto, IntentId, IntentMatchDto, OutcomeReason, PlanMode, PreviewAction, StepKind, StepRole } from "../../contracts/src/chat.ts";
import { MAX_PLAN_STEPS, WRITE_STEP_KINDS } from "../../contracts/src/chat.ts";
import type { AcceptedIntent, MessageAnalysis } from "./route.ts";
import { CHANGE_INTENTS, CONSOLIDATION_RULE, INTENT_ORDER, INTENT_RULES } from "./rules.ts";

export interface StepDraft {
  order: number;
  phase: 1 | 2 | 3 | 4 | 5 | 6;
  agentId: string;
  role: StepRole;
  kind: StepKind;
  /** `order` dos passos dos quais este depende. */
  dependsOn: number[];
  justification: { intents: IntentId[]; matchedTerms: string[]; responsibilityIndex: number };
  /** A regra do Permission Engine é preenchida pelo runtime (seção 8). */
  previewAction: PreviewAction;
}

export interface PlanDraft {
  mode: PlanMode;
  intents: IntentMatchDto[];
  constraints: ConstraintDto[];
  excluded: ExclusionDto[];
  steps: StepDraft[];
  notices: string[];
}

export type PlanResult =
  | { kind: "plan"; plan: PlanDraft }
  | { kind: "clarification"; reason: OutcomeReason; agentCount: number | null; intents: IntentId[] };

export const NOTICES = Object.freeze({
  broadFix: "Pedido amplo: detalhe o defeito.",
  governance: "Requer humano: arquivo de governança.",
  // K6 (opção b): o texto descreve exatamente quando a revisão é obrigatória (seção 7.6, item 4).
  mandatoryReview:
    "Revisão obrigatória mantida: a política do projeto (standards/AI-AGENT-POLICY.md, AGENTS.md) exige revisão independente de implementação, testes, CI e termos sensíveis; exclusão registrada e não aplicada.",
  consolidationRemoved: "Consolidação removida a pedido.",
  analysisAbsorbed: "O passo de mudança inclui análise prévia.",
});

type Phase = StepDraft["phase"];

interface StepAcc {
  agentId: string;
  kind: StepKind;
  phase: Phase;
  responsibilityIndex: number;
  intents: Set<IntentId>;
  terms: Set<string>;
}

/** Tipo e fase por intenção e modo (tabela do item 2). */
function kindFor(accepted: AcceptedIntent): { kind: StepKind; phase: Phase } {
  const { intent, mode } = accepted;
  if (mode === "analysis") return { kind: "analysis", phase: 1 };
  switch (intent) {
    case "implement":
    case "fix":
      return { kind: "implementation", phase: 2 };
    case "ci-cd":
      return { kind: "ci", phase: 2 };
    case "test":
      return { kind: "test", phase: 3 };
    case "code-review":
    case "security":
    case "accessibility-ux":
      return { kind: "review", phase: 4 };
    case "documentation":
      return { kind: "documentation", phase: 5 };
    default:
      return { kind: "analysis", phase: 1 };
  }
}

const AGENT_ORDER = new Map<string, number>();
INTENT_ORDER.forEach((intent, index) => {
  const agent = INTENT_RULES[intent].principal;
  if (!AGENT_ORDER.has(agent)) AGENT_ORDER.set(agent, index);
});

function pickPrimary(accepted: readonly AcceptedIntent[]): AcceptedIntent {
  const byScore = (list: readonly AcceptedIntent[]): AcceptedIntent | undefined =>
    [...list].sort((a, b) => b.score - a.score || INTENT_ORDER.indexOf(a.intent) - INTENT_ORDER.indexOf(b.intent))[0];
  const change = accepted.filter((a) => a.mode === "change");
  return (
    byScore(change.filter((a) => a.intent === "implement" || a.intent === "fix")) ??
    byScore(change.filter((a) => CHANGE_INTENTS.has(a.intent))) ??
    byScore(accepted)!
  );
}

export function buildPlan(analysis: MessageAnalysis): PlanResult {
  const accepted = analysis.accepted;
  const acceptedIds = new Set(accepted.map((a) => a.intent));
  const intentIds = accepted.map((a) => a.intent);
  const clarify = (reason: OutcomeReason, agentCount: number | null = null): PlanResult => ({ kind: "clarification", reason, agentCount, intents: intentIds });

  const excludedIntents = [...analysis.exclusions.keys()].filter((x): x is IntentId => x !== "publish");
  // Exclusão da própria intenção afirmada → conflito; do agente principal de outra intenção aceita → restrição incompatível.
  if (excludedIntents.some((x) => acceptedIds.has(x))) return clarify("conflicting-intents");
  const principals = new Set(accepted.map((a) => INTENT_RULES[a.intent].principal));
  if (excludedIntents.some((x) => principals.has(INTENT_RULES[x].principal))) return clarify("incompatible-constraint");
  const codeChange = accepted.some((a) => (a.intent === "implement" || a.intent === "fix") && a.mode === "change");
  if (codeChange && analysis.constraints.has("no-code-changes")) return clarify("incompatible-constraint");
  // `read-only` ("não altere nada", "no changes") contradiz qualquer intenção de alteração
  // afirmada (código, testes, documentação ou CI): pede esclarecimento, nunca um plano contraditório.
  const anyChange = accepted.some((a) => a.mode === "change" && CHANGE_INTENTS.has(a.intent));
  if (anyChange && analysis.constraints.has("read-only")) return clarify("incompatible-constraint");

  const mode: PlanMode = accepted.some((a) => a.mode === "change" && CHANGE_INTENTS.has(a.intent)) ? "change" : "analysis";
  const primary = pickPrimary(accepted);
  const excludedAgents = new Set(excludedIntents.map((x) => INTENT_RULES[x].principal));
  const steps = new Map<string, StepAcc>();
  const notices: string[] = [];
  const overridden = new Set<IntentId>();

  const addStep = (agentId: string, kind: StepKind, phase: Phase, intent: IntentId, terms: readonly string[], responsibilityIndex: number, mandatory = false): void => {
    const existing = steps.get(agentId);
    if (!existing) {
      steps.set(agentId, { agentId, kind, phase, responsibilityIndex, intents: new Set([intent]), terms: new Set(terms) });
      return;
    }
    // Deduplicação (item 5): prevalece o tipo de fase menor; a justificativa acumula.
    // Exceção (garantia f da seção 7.4 e item 4): a revisão obrigatória nunca é absorvida por um
    // passo anterior à mudança; a análise do mesmo revisor passa a fazer parte da revisão (fase 4).
    if (mandatory && existing.phase < phase) Object.assign(existing, { kind, phase, responsibilityIndex });
    else if (!mandatory && phase < existing.phase) Object.assign(existing, { kind, phase, responsibilityIndex });
    existing.intents.add(intent);
    for (const term of terms) existing.terms.add(term);
  };

  // 2. Um passo por intenção aceita (nenhuma está excluída: seria conflito).
  for (const a of accepted) {
    const { kind, phase } = kindFor(a);
    const rule = INTENT_RULES[a.intent];
    addStep(rule.principal, kind, phase, a.intent, a.matchedTerms, rule.responsibilityIndex);
  }

  // 3. Auxiliares padrão de implement/fix em modo change, salvo exclusão.
  if (codeChange) {
    const owner = accepted.find((a) => (a.intent === "implement" || a.intent === "fix") && a.mode === "change")!.intent;
    if (!excludedAgents.has("qa-engineer")) addStep("qa-engineer", "test", 3, owner, [], INTENT_RULES.test.responsibilityIndex);
    if (!excludedAgents.has("code-reviewer")) addStep("code-reviewer", "review", 4, owner, [], INTENT_RULES["code-review"].responsibilityIndex);
  }

  // 4. Revisões independentes obrigatórias, só em plano change; sobrevivem a exclusões.
  if (mode === "change") {
    const kinds = () => [...steps.values()].map((s) => s.kind);
    const review = (intent: IntentId, terms: readonly string[]): void => {
      const rule = INTENT_RULES[intent];
      if (excludedAgents.has(rule.principal)) overridden.add(intent);
      addStep(rule.principal, "review", 4, intent, terms, rule.responsibilityIndex, true);
    };
    if (kinds().some((k) => k === "implementation" || k === "test")) review("code-review", []);
    if (acceptedIds.has("security") || analysis.sensitiveTerms.length > 0) review("security", analysis.sensitiveTerms);
    // ci (§2.7 da política) e K4 (opção a): termo de CI em cláusula afirmativa de plano change.
    if (kinds().includes("ci") || analysis.ciTerms.length > 0) review("security", analysis.ciTerms);
    if (kinds().includes("implementation") && analysis.interfaceTerms.length > 0) review("accessibility-ux", analysis.interfaceTerms);
  }

  // 6. Consolidação com 3 ou mais agentes.
  if (steps.size >= 3) {
    const coordinator = CONSOLIDATION_RULE.principal;
    if (analysis.exclusions.has("coordination")) {
      notices.push(NOTICES.consolidationRemoved);
    } else if (!steps.has(coordinator)) {
      steps.set(coordinator, { agentId: coordinator, kind: "consolidation", phase: 6, responsibilityIndex: CONSOLIDATION_RULE.responsibilityIndex, intents: new Set(["coordination"]), terms: new Set() });
    } else {
      steps.get(coordinator)!.intents.add("coordination");
    }
  }

  // 11. Limite de 5 agentes, sem truncamento.
  if (steps.size > MAX_PLAN_STEPS) return clarify("plan-too-large", steps.size);

  // 7 e 8. Papéis, ordem e dependências.
  const ordered = [...steps.values()].sort((a, b) => a.phase - b.phase || AGENT_ORDER.get(a.agentId)! - AGENT_ORDER.get(b.agentId)!);
  const primaryAgent = INTENT_RULES[primary.intent].principal;
  const drafts: StepDraft[] = ordered.map((step, index) => {
    const previousPhase = Math.max(0, ...ordered.filter((s) => s.phase < step.phase).map((s) => s.phase));
    const dependsOn = ordered.flatMap((s, i) => (s.phase === previousPhase ? [i + 1] : []));
    const role: StepRole =
      step.agentId === primaryAgent ? "primary" : step.kind === "review" ? "review" : step.kind === "consolidation" ? "consolidation" : "support";
    return {
      order: index + 1,
      phase: step.phase,
      agentId: step.agentId,
      role,
      kind: step.kind,
      dependsOn,
      justification: {
        intents: INTENT_ORDER.filter((intent) => step.intents.has(intent)),
        matchedTerms: [...step.terms],
        responsibilityIndex: step.responsibilityIndex,
      },
      previewAction: (WRITE_STEP_KINDS as readonly string[]).includes(step.kind) ? "write/isolated-workspace" : "read",
    };
  });

  // 10. Avisos.
  if (primary.intent === "fix" && !primary.hasTopic) notices.unshift(NOTICES.broadFix);
  if (analysis.governance && mode === "change") notices.push(NOTICES.governance);
  if (overridden.size > 0) notices.push(NOTICES.mandatoryReview);
  if (accepted.some((a) => a.absorbsAnalysis && a.mode === "change")) notices.push(NOTICES.analysisAbsorbed);

  const constraints = new Map<ConstraintKind, string[]>(analysis.constraints);
  if (mode === "analysis" && !constraints.has("read-only")) constraints.set("read-only", []);

  return {
    kind: "plan",
    plan: {
      mode,
      intents: accepted.map((a) => ({ intent: a.intent, mode: a.mode, score: a.score, primary: a.intent === primary.intent, matchedTerms: [...a.matchedTerms] })),
      constraints: [...constraints].map(([kind, sourceTerms]) => ({ kind, sourceTerms: [...sourceTerms] })),
      excluded: [...analysis.exclusions].map(([intent, sourceTerms]) => ({
        intent,
        agentId: intent === "publish" ? null : INTENT_RULES[intent].principal,
        sourceTerms: [...sourceTerms],
        overriddenBy: intent !== "publish" && overridden.has(intent) ? "mandatory-review" : null,
      })),
      steps: drafts,
      notices,
    },
  };
}
