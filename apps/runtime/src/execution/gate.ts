/**
 * Portão da S20 (ADR 0004 rev. 2, aceita em 2026-12-23 "com a S20 atrás de um portão
 * próprio"). FECHADO: nenhuma execução real sai de `awaiting-approval`.
 *
 * O valor é um literal do código, não uma variável de ambiente, um argumento nem uma
 * configuração: abrir o portão exige mudar este arquivo (governança), com autorização
 * específica do responsável e a revisão de segurança independente humana (SR-8).
 * `apps/runtime/test/executionGate.test.ts` falha se o valor mudar ou se o runtime
 * montar o Coordinator com outro portão.
 *
 * Liberação gradual por papel (revisão da PR #4, P1; ADR 0004, R7 passo 7 e Z12): mesmo com
 * `realExecution`, só os modos de acesso da etapa podem ser aprovados e lançados. A etapa 1
 * (R7 passo 7, aceita) é "somente leitura". A ORDEM das demais (docs → testes → escrita) é a
 * recomendação de Z12, AINDA ABERTA: abrir qualquer etapa além de "closed" exige autorização
 * específica, e o runtime usa sempre "closed".
 */
export const S20_STAGES = ["closed", "read-only", "docs", "tests", "write"] as const;
export type S20Stage = (typeof S20_STAGES)[number];

const STAGE_ACCESS_MODES: Readonly<Record<S20Stage, readonly string[]>> = Object.freeze({
  closed: Object.freeze([]),
  "read-only": Object.freeze(["read-only"]),
  docs: Object.freeze(["read-only", "docs-only"]),
  tests: Object.freeze(["read-only", "docs-only", "tests-only"]),
  write: Object.freeze(["read-only", "docs-only", "tests-only", "workspace-write", "ci-cd-without-publish"]),
});

/** Portão da S20. O runtime usa sempre `S20_GATE` (fechado). */
export interface ExecutionGate {
  readonly realExecution: boolean;
  readonly s20Stage: S20Stage;
}

/** Modos de acesso que a etapa libera (cópia; vazio para "closed" ou etapa desconhecida). */
export function accessModesForStage(stage: S20Stage): string[] {
  return Object.hasOwn(STAGE_ACCESS_MODES, stage) ? [...STAGE_ACCESS_MODES[stage]] : [];
}

/** Falha fechada: portão aberto E etapa diferente de "closed" E modo de acesso da etapa. */
export function gateAllows(gate: ExecutionGate, accessMode: string | undefined): boolean {
  return gate.realExecution === true && gate.s20Stage !== "closed" && accessMode !== undefined && accessModesForStage(gate.s20Stage).includes(accessMode);
}

export const S20_GATE = Object.freeze({ realExecution: false as const, s20Stage: "closed" as const });
