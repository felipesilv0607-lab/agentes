/**
 * Apoio dos testes do orquestrador: catálogo real, conversão de rascunho em
 * PlanDto (com IDs fictícios, como o runtime fará) e resumo comparável.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PREVIEW_BLOCKED_BY } from "../../contracts/src/chat.ts";
import type { PlanDto } from "../../contracts/src/chat.ts";
import { NOTICES } from "../src/index.ts";
import type { PlanDraft, RouteResult } from "../src/index.ts";

export interface CatalogEntry {
  id: string;
  responsibilities: string[];
}

export function loadCatalog(): CatalogEntry[] {
  const file = fileURLToPath(new URL("../../agent-catalog/agents.json", import.meta.url));
  const data = JSON.parse(readFileSync(file, "utf8")) as { agents: CatalogEntry[] };
  return data.agents.map((agent) => ({ id: agent.id, responsibilities: [...agent.responsibilities] }));
}

export const AGENT_IDS: readonly string[] = loadCatalog().map((agent) => agent.id);

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** Conversão que o runtime fará: IDs, dependências por ID e prévia (seção 8). */
export function toPlanDto(draft: PlanDraft, rulesVersion: number): PlanDto {
  const stepId = (order: number): string => `step_${uuid(100 + order)}`;
  return {
    schemaVersion: "1.0",
    taskId: `task_${uuid(1)}`,
    conversationId: `conv_${uuid(2)}`,
    rulesVersion,
    mode: draft.mode,
    intents: draft.intents,
    constraints: draft.constraints,
    excluded: draft.excluded,
    steps: draft.steps.map((step) => ({
      id: stepId(step.order),
      taskId: `task_${uuid(10 + step.order)}`,
      order: step.order,
      phase: step.phase,
      agentId: step.agentId,
      role: step.role,
      kind: step.kind,
      dependsOn: step.dependsOn.map(stepId),
      justification: step.justification,
      permissionPreview: {
        previewOnly: true,
        executable: false,
        action: step.previewAction,
        engineRule: step.previewAction === "read" ? null : "isolation-unavailable",
        blockedBy: [...PREVIEW_BLOCKED_BY],
      },
      assignmentState: "proposed",
    })),
    notices: draft.notices,
  };
}

export const ABBREVIATIONS: Readonly<Record<string, string>> = Object.freeze({
  dev: "developer",
  qa: "qa-engineer",
  cr: "code-reviewer",
  sec: "security-reviewer",
  arch: "architect",
  devops: "devops-engineer",
  doc: "documentation-engineer",
  a11y: "accessibility-ux-reviewer",
  coord: "coordinator",
});

const NOTICE_KEYS = new Map<string, string>(Object.entries(NOTICES).map(([key, text]) => [text, key]));

export interface Summary {
  outcome: string;
  reason: string | null;
  mode: string | null;
  agents: string;
  excluded: string[];
  constraints: string[];
  notices: string[];
}

/** Resumo comparável: agentes abreviados na ordem dos passos; `*` marca exclusão sobreposta. */
export function summarize(result: RouteResult): Summary {
  const short = new Map(Object.entries(ABBREVIATIONS).map(([abbr, id]) => [id, abbr]));
  const plan = result.plan;
  return {
    outcome: result.outcome,
    reason: result.reason,
    mode: plan?.mode ?? null,
    agents: plan ? plan.steps.map((step) => short.get(step.agentId) ?? step.agentId).join(" ") : "",
    excluded: plan ? plan.excluded.map((e) => e.intent + (e.overriddenBy ? "*" : "")) : [],
    constraints: plan ? plan.constraints.map((c) => c.kind) : [],
    notices: plan ? plan.notices.map((text) => NOTICE_KEYS.get(text) ?? text) : [],
  };
}

const stripMarks = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");

/** Variações obrigatórias (seção 7.9): maiúsculas, sem acentos, espaços extras. */
export function variations(text: string): Record<string, string> {
  return {
    maiusculas: text.toUpperCase(),
    "sem acentos": stripMarks(text),
    "espacos extras": `  ${text.replace(/ /g, "   ")}  `,
  };
}
