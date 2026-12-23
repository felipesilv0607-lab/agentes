/**
 * Portão da S20 (ADR 0004 rev. 2, aceita em 2026-12-23 "com a S20 atrás de um portão
 * próprio"). FECHADO: nenhuma execução real sai de `awaiting-approval`.
 *
 * O valor é um literal do código, não uma variável de ambiente, um argumento nem uma
 * configuração: abrir o portão exige mudar este arquivo (governança), com autorização
 * específica do responsável e a revisão de segurança independente humana (SR-8).
 * `apps/runtime/test/executionGate.test.ts` falha se o valor mudar ou se o runtime
 * montar o Coordinator com outro portão.
 */
export const S20_GATE = Object.freeze({ realExecution: false as const });
