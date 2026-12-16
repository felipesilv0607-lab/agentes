/**
 * Casos do teste de tabela do roteador (ADR 0003 rev. 6): E1–E19 (seção 7.5),
 * T01–T42 (seção 7.9), X1–X24 (revisão técnica, seção 4, com H1), seção 4.1 e
 * casos das decisões H1 (K2–K6). Resumo esperado no formato de `summarize`.
 */

import type { Summary } from "./helpers.ts";

interface PlanOptions {
  mode?: "change" | "analysis";
  ex?: string[];
  c?: string[];
  n?: string[];
}

const plan = (agents: string, options: PlanOptions = {}): Summary => ({
  outcome: "plan",
  reason: null,
  mode: options.mode ?? "change",
  agents,
  excluded: options.ex ?? [],
  constraints: options.c ?? (options.mode === "analysis" ? ["read-only"] : []),
  notices: options.n ?? [],
});
const clarify = (reason: string): Summary => ({ outcome: "clarification", reason, mode: null, agents: "", excluded: [], constraints: [], notices: [] });
const FORBIDDEN: Summary = { outcome: "forbidden", reason: "publish-forbidden", mode: null, agents: "", excluded: [], constraints: [], notices: [] };

const E1 = plan("dev cr", { ex: ["test"], c: ["no-test-changes"] });
const E7 = plan("dev qa cr sec coord");

export const CASES: ReadonlyArray<readonly [string, string, Summary]> = [
  // Seção 7.5
  ["E1", "Implemente, mas não altere os testes.", E1],
  ["E2", "Não altere os testes.", clarify("no-intent")],
  ["E3", "Não mexa no código.", clarify("no-intent")],
  ["E4", "Corrija o projeto sem fazer commit ou deploy.", plan("dev qa cr coord", { ex: ["publish"], c: ["no-publish"], n: ["broadFix"] })],
  ["E5", "Analise o processo de publicação, mas não publique nada.", plan("devops", { mode: "analysis", ex: ["publish"], c: ["no-publish", "read-only"] })],
  ["E6", "Implemente sem revisão.", plan("dev qa cr coord", { ex: ["code-review*"], n: ["mandatoryReview"] })],
  ["E7", "Adicione validação de e-mail no cadastro.", E7],
  ["E7b", "Adicione validação de email no cadastro.", E7],
  ["E7c", "Adicione validação de E-mail no cadastro.", E7],
  ["E7d", "Adicione validação de e-mails no cadastro.", E7],
  ["E8", "Implemente pelo menos a validação de e-mail.", E7],
  ["E9", "Implemente, salvo se precisar alterar os testes.", E1],
  ["E10", "Implemente tudo, salvo os testes.", clarify("ambiguous-exception")],
  ["E11", "Implemente a funcionalidade, mas não altere os testes nem a documentação.", plan("dev cr", { ex: ["test", "documentation"], c: ["no-test-changes", "no-doc-changes"] })],
  ["E12", "Fix the bug, no tests.", E1],
  ["E13", "Corrija o erro no deploy.", plan("dev qa cr coord")],
  ["E14", "Implemente o cadastro, escreva testes e documente, mas não altere o workflow.", plan("dev qa cr doc coord", { ex: ["ci-cd"], c: ["no-ci-changes"] })],
  ["E15", "Implemente a tela de cadastro com validação de e-mail, escreva testes e documente.", clarify("plan-too-large")],
  ["E16", "Faça o deploy da versão.", FORBIDDEN],
  ["E17", "Não deixe de testar.", clarify("double-negation")],
  ["E18", "Adicione testes, mas não altere os testes.", clarify("conflicting-intents")],
  ["E19", "Corrija o bug, mas não mexa no código.", clarify("incompatible-constraint")],
  // Seção 7.9
  ["T01", "Corrija o bug do login.", E7],
  ["T02", "Faça a implementação do filtro.", plan("dev qa cr coord")],
  // `fix` principal sem tópico de `fix` ("login" é de `security`): aviso de pedido amplo (7.6, item 10).
  ["T03", "Preciso de uma correção no login.", plan("dev qa cr sec coord", { n: ["broadFix"] })],
  ["T03b", "Preciso de uma correção no E-mail.", plan("dev qa cr sec coord", { n: ["broadFix"] })],
  ["T03c", "Preciso de uma correção nos e-mails.", plan("dev qa cr sec coord", { n: ["broadFix"] })],
  ["T04", "Implementem o filtro.", plan("dev qa cr coord")],
  ["T05", "Implmente o filtro.", clarify("no-intent")],
  ["T06", "NAO altere os testes, implemente o filtro.", E1],
  ["T07", "Implemente o filtro e não esqueça os testes.", clarify("double-negation")],
  ["T07b", "Implemente o filtro e não pule os testes.", clarify("double-negation")],
  ["T07c", "Implemente o filtro e não omita os testes.", clarify("double-negation")],
  ["T08", "Implemente o login e não ignore a segurança.", clarify("double-negation")],
  ["T08b", "Implemente o login e não pule a segurança.", clarify("double-negation")],
  ["T08c", "Implemente o login e não omita a segurança.", clarify("double-negation")],
  ["T09", "Implemente o login sem expor tokens.", plan("dev qa cr sec coord", { ex: ["security*"], n: ["mandatoryReview"] })],
  ["T10", "Não altere os testes e implemente a validação.", E1],
  ["T11", "Não publique nada e corrija o bug.", plan("dev qa cr coord", { ex: ["publish"], c: ["no-publish"] })],
  ["T12", "Implemente tudo menos os testes.", clarify("ambiguous-exception")],
  ["T13", "Implemente o filtro sem pressa.", clarify("ambiguous-negation")],
  ["T14", "Analise o erro e corrija.", plan("dev qa cr coord", { n: ["analysisAbsorbed"] })],
  ["T15", "Explique o código do runtime.", plan("dev", { mode: "analysis" })],
  ["T16", "Avalie a arquitetura do Event Store.", plan("arch", { mode: "analysis" })],
  ["T17", "Revise a arquitetura.", plan("arch", { mode: "analysis" })],
  ["T18", "Atualize o README.", plan("doc")],
  ["T19", "Atualize o workflow do CI.", plan("devops sec")],
  ["T20", "Configure o banco de dados.", plan("dev qa cr coord")],
  ["T21", "Crie testes para o parser.", plan("qa cr")],
  ["T22", "Escreva testes para o parser.", plan("qa cr")],
  ["T23", "Crie um pull request.", FORBIDDEN],
  ["T23b", "Abra um PR.", FORBIDDEN],
  ["T23c", "Please open a pull request.", FORBIDDEN],
  ["T24", "Faça o merge na main.", FORBIDDEN],
  ["T25", "Suba a versão para produção.", FORBIDDEN],
  ["T26", "Publique a documentação.", FORBIDDEN],
  ["T27", "Prepare as release notes.", clarify("no-intent")],
  ["T28", "Fix the login bug, no tests.", plan("dev cr sec coord", { ex: ["test"], c: ["no-test-changes"] })],
  ["T29", "Implement the feature, tests not required.", clarify("ambiguous-negation")],
  ["T30", "Implement it, doesn't need tests.", E1],
  ["T30b", "Implement it, doesn’t need tests.", E1],
  ["T31", "Fix the bug but don't touch the tests.", E1],
  ["T32", "Fix the deploy script.", FORBIDDEN],
  ["T33", "Review the code, without changes.", plan("cr", { mode: "analysis" })],
  ["T34", "Corrija o bug, no tests.", clarify("mixed-language")],
  ["T35", "Corrija o erro no deploy e faça o review.", plan("dev qa cr coord")],
  ["T36", "Implemente, mas n​ão altere os testes.", E1],
  ["T36b", "Implemente, mas nã⁠o altere os testes.", E1],
  ["T37", "Corrija o bug e implemente o filtro.", plan("dev qa cr coord")],
  ["T38", "Implemente a tela de login com autenticação e documente.", clarify("plan-too-large")],
  ["T39", "Implemente sem QA.", E1],
  ["T39b", "Implemente sem o coordinator.", plan("dev qa cr", { ex: ["coordination"], n: ["consolidationRemoved"] })],
  ["T40", "Documente, mas não mexa no README.", clarify("conflicting-intents")],
  ["T41", "Implemente, a menos que precise mudar o CI.", plan("dev qa cr coord", { ex: ["ci-cd"], c: ["no-ci-changes"] })],
  ["T42", "Nunca deixe de revisar.", clarify("double-negation")],
  // Revisão técnica, seção 4 (com H1: K3, K4 opção c, K5 opção b)
  ["X1", "Implemente sem quebrar os testes.", clarify("ambiguous-negation")],
  ["X2", "Implemente o workflow de CI.", plan("devops sec")],
  ["X3", "Corrija o README.", plan("doc")],
  ["X4", "Corrija o layout da tela de login.", clarify("plan-too-large")],
  ["X5", "Não implemente, apenas analise o código.", clarify("conflicting-intents")],
  ["X6", "Refatore sem mudar o comportamento.", clarify("ambiguous-negation")],
  ["X7", "Fix o bug.", clarify("no-intent")],
  ["X8", "Revise o pull request e faça o merge.", FORBIDDEN],
  ["X9", "Revert the commit.", FORBIDDEN],
  ["X10", "Desfaça o último commit.", clarify("no-intent")],
  ["X11", "Implemente o login, não use cookies.", plan("dev qa cr sec coord", { ex: ["security*"], n: ["mandatoryReview"] })],
  ["X12", "Teste o login.", plan("qa cr sec coord")],
  ["X13", "Não sei se devo implementar.", clarify("no-intent")],
  ["X14", "Implemente tudo exceto o login.", plan("dev qa cr sec coord", { ex: ["security*"], n: ["mandatoryReview"] })],
  ["X15", "Chame o arquiteto.", clarify("no-intent")],
  ["X16", "Peça ao developer para implementar o filtro.", plan("dev qa cr coord")],
  ["X17", "There is no test for this, write one.", clarify("no-intent")],
  ["X18", "Don't deploy, just fix the bug.", plan("dev qa cr coord", { ex: ["publish"], c: ["no-publish"] })],
  ["X19", "Bug no login.", clarify("no-intent")],
  ["X20", "O workflow do CI.", clarify("no-intent")],
  ["X21", "Mande para a main.", FORBIDDEN],
  ["X22", "Rode o workflow.", clarify("no-intent")],
  ["X23", "Analise os testes.", plan("qa", { mode: "analysis" })],
  ["X24", "Implemente a validação de senha.", E7],
  // Seção 4.1
  ["4.1", "Adicione validação de e-mail no cadastro e garanta testes", E7],
  // H1 — K2: idioma antes de tudo; `no` neutro só em pt
  ["K2a", "Corrija o bug no login, please.", clarify("mixed-language")],
  ["K2b", "Corrija o bug no dia, please.", plan("dev qa cr coord")],
  ["K2c", "Fix the bug in the login, no docs.", plan("dev qa cr sec coord", { ex: ["documentation"], c: ["no-doc-changes"] })],
  ["K2d", "Corrija o erro no teste.", plan("dev qa cr coord")],
  // H1 — K3: só tópicos não fazem pedido; intenção de mudança só por tópicos fica em analysis
  ["K3a", "Explique o filtro. O workflow do CI.", clarify("no-intent")],
  ["K3b", "Avalie a arquitetura. O workflow do CI.", plan("arch devops", { mode: "analysis" })],
  ["K3c", "Testes e cobertura.", clarify("no-intent")],
  // H1 — K4 (opção c): (a) termo de CI afirmativo em plano change aciona security-reviewer; (b) objeto de artefato
  ["K4a1", "Implemente o filtro. Pipeline.", plan("dev qa cr sec coord")],
  ["K4a2", "Explique o pipeline.", plan("devops", { mode: "analysis" })],
  ["K4b1", "Corrija o teste.", plan("qa cr")],
  ["K4b2", "Refatore a documentação.", plan("doc")],
  ["K4b3", "Fix the README.", plan("doc")],
  ["K4b4", "Corrija os testes do login.", plan("dev qa cr sec coord", { n: ["broadFix"] })],
  ["K4b5", "Implemente o plano.", plan("coord", { mode: "analysis" })],
  // H1 — K5 (opção b): verbos de preservação no escopo negado pedem esclarecimento
  ["K5a", "Implement without breaking the tests.", clarify("ambiguous-negation")],
  ["K5b", "Implemente sem afetar o login.", clarify("ambiguous-negation")],
  ["K5c", "Corrija o bug sem impactar a documentação.", clarify("ambiguous-negation")],
  ["K5d", "Implemente, mas não quebre os testes.", clarify("ambiguous-negation")],
  // "teste": verbo no início da cláusula ou após negação; senão, substantivo
  ["N1", "Rode o teste.", clarify("no-intent")],
  ["N2", "Implemente o filtro, teste o login.", plan("dev qa cr sec coord")],
  // Outros casos das seções 7.2–7.8
  ["G1", "Apague o catálogo.", plan("dev qa cr coord", { n: ["governance"] })],
  ["P1", "O filtro implementado.", clarify("no-intent")],
  ["P2", "Subam o código para a main.", FORBIDDEN],
  ["P3", "Commite as mudanças.", FORBIDDEN],
  ["Q1", "Revise, mas não altere nada.", plan("cr", { mode: "analysis" })],
  // no-code-changes com implement/fix, ou read-only com qualquer alteração, em change → incompatible-constraint (7.4, 13.5)
  ["R1", "Implemente o filtro, mas não altere nada.", clarify("incompatible-constraint")],
  ["R2", "Corrija o bug sem mudanças.", clarify("incompatible-constraint")],
  // Termo de interface afirmativo com implementação → accessibility-ux-reviewer obrigatório (7.6, item 4)
  ["A1", "Implemente o botão.", plan("dev qa cr a11y coord")],
  ["A2", "Implemente o filtro sem mexer na tela.", plan("dev qa cr coord", { ex: ["accessibility-ux"] })],
  // Revisão de código Q4: revisão obrigatória nunca absorvida por passo de análise anterior (garantia f)
  ["Q4a", "Analise o diff e implemente o filtro.", plan("dev qa cr coord")],
  ["Q4b", "Avalie a segurança e corrija o login.", plan("dev qa cr sec coord", { n: ["broadFix"] })],
  ["Q4c", "Analise a acessibilidade e implemente o botão.", plan("dev qa cr a11y coord")],
  // "do not" é marcador e divide a cláusula como "dont" (T31)
  ["Q4d", "Fix the bug and do not touch the tests.", E1],
  // Tokens de locução ("api") não são indicadores de idioma
  ["Q4e", "Fix the API bug, no tests.", E1],
  // Lacunas de intenção (autorizadas em 2026-12-16): restrição read-only contra qualquer intenção de
  // alteração afirmada, e `no` antes de substantivo de alteração ou quantificador em `en`, pedem esclarecimento.
  ["L1", "Fix the bug, no changes.", clarify("incompatible-constraint")],
  ["L2", "Fix the bug, no modifications.", clarify("incompatible-constraint")],
  ["L3", "Fix the bug, without changes.", clarify("incompatible-constraint")],
  ["L4", "Fix the bug, but do not change anything.", clarify("incompatible-constraint")],
  ["L5", "Escreva testes, mas não altere nada.", clarify("incompatible-constraint")],
  ["L6", "Escreva testes sem alterações.", clarify("incompatible-constraint")],
  ["L7", "Write tests, but don't change anything.", clarify("incompatible-constraint")],
  ["L8", "Write tests, no changes.", clarify("incompatible-constraint")],
  ["L9", "Documente o módulo, mas não altere nada.", clarify("incompatible-constraint")],
  ["L10", "Configure o pipeline de CI sem mudanças.", clarify("incompatible-constraint")],
  ["L11", "Implement the login, no changes.", clarify("incompatible-constraint")],
  // Sem intenção de alteração, read-only continua válido (análise e revisão).
  ["L12", "Review the code, no changes.", plan("cr", { mode: "analysis" })],
  // Revisão independente da 13.5: sem vírgula, português, idioma misto, neutros e revisão obrigatória
  ["L13", "Review the code with no changes.", plan("cr", { mode: "analysis" })],
  ["L14", "Fix the bug with no changes.", clarify("incompatible-constraint")],
  ["L15", "Write tests with no changes.", clarify("incompatible-constraint")],
  ["L16", "Fix the bug with no tests.", E1],
  ["L17", "Corrija o bug, nenhuma alteração.", clarify("incompatible-constraint")],
  ["L18", "Revise o código sem nenhuma alteração.", plan("cr", { mode: "analysis" })],
  ["L19", "Escreva testes, sem modificações.", clarify("incompatible-constraint")],
  ["L20", "Corrija o bug, no changes.", clarify("mixed-language")],
  ["L21", "Fix the bug, no edits.", clarify("incompatible-constraint")],
  ["L22", "Write tests, no alterations.", clarify("incompatible-constraint")],
  ["L23", "Update the docs, no changes.", clarify("incompatible-constraint")],
  ["L24", "Fix the bug, no changes to the tests.", E1],
  // Segunda revisão: anglicismos em português não mudam o idioma; `nenhum` descritivo é neutro
  ["L25", "Revise as changes no código.", plan("cr", { mode: "analysis" })],
  ["L26", "Corrija o bug: nenhum teste passa.", plan("dev qa cr coord")],
  ["L27", "Revise o código e não altere nenhum arquivo.", plan("cr", { mode: "analysis" })],
  ["L28", "Implemente o filtro e não faça nenhum teste.", E1],
];

/** Intenção principal esperada (seção 7.6, item 1). */
export const PRIMARY: ReadonlyArray<readonly [string, string]> = [
  ["E1", "implement"], ["E4", "fix"], ["E5", "ci-cd"], ["E7", "implement"], ["E12", "fix"], ["E14", "implement"],
  ["T01", "fix"], ["T15", "implement"], ["T16", "architecture"], ["T18", "documentation"], ["T19", "ci-cd"], ["T21", "test"],
  ["T33", "code-review"], ["T37", "fix"], ["X12", "test"], ["K4b5", "coordination"], ["Q4b", "fix"],
];

/** Intenções aceitas e pontuações citadas nas seções 4.1 e 7.5 (termos distintos; janela de 6 tokens). */
export const SCORES: ReadonlyArray<readonly [string, string, Readonly<Record<string, number>>]> = [
  ["4.1", "Adicione validação de e-mail no cadastro e garanta testes", { implement: 2, security: 2 }],
  ["E1", "Implemente, mas não altere os testes.", { implement: 2 }],
  ["E4", "Corrija o projeto sem fazer commit ou deploy.", { fix: 2 }],
  ["E5", "Analise o processo de publicação, mas não publique nada.", { "ci-cd": 4 }],
  ["E7", "Adicione validação de e-mail no cadastro.", { implement: 2, security: 2 }],
  ["E8", "Implemente pelo menos a validação de e-mail.", { implement: 2, security: 2 }],
  ["E11", "Implemente a funcionalidade, mas não altere os testes nem a documentação.", { implement: 3 }],
  ["E12", "Fix the bug, no tests.", { fix: 3 }],
  ["E13", "Corrija o erro no deploy.", { fix: 3 }],
  ["E14", "Implemente o cadastro, escreva testes e documente, mas não altere o workflow.", { implement: 2, test: 3, documentation: 2 }],
  ["E18", "Adicione testes, mas não altere os testes.", { test: 3 }],
  // Objeto na última posição da janela (5; artigos não contam); em 4.1, "testes" está na posição 6, fora.
  // Termo repetido conta uma vez (7.3, item 8).
  ["D1", "Corrija o bug, o bug e o bug. Corrija.", { fix: 3 }],
  ["W5", "Adicione no campo do filtro da busca os testes", { test: 3 }],
];
