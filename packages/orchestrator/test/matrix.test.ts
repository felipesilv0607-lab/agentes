/**
 * Teste de tabela do roteador (ADR 0003 rev. 6): exemplos E1–E19 (seção 7.5),
 * matriz T01–T42 (seção 7.9), casos X1–X24 da revisão técnica (seção 4, com os
 * resultados das decisões H1 de 2026-12-14), o exemplo da seção 4.1 e as
 * variações obrigatórias. Todo plano é validado pelo contrato `parsePlanDto`.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parsePlanDto } from "../../contracts/src/chat.ts";
import { createOrchestrator } from "../src/index.ts";
import { CASES, PRIMARY, SCORES } from "./cases.ts";
import { analyzeMessage } from "../src/route.ts";
import { AGENT_IDS, loadCatalog, summarize, toPlanDto, variations } from "./helpers.ts";

const orchestrator = createOrchestrator(loadCatalog());

describe("orquestrador: tabela E1–E19, T01–T42, X1–X24 e seção 4.1", () => {
  for (const [id, text, expected] of CASES) {
    it(`${id}: ${text}`, () => {
      const result = orchestrator.route(text);
      assert.deepEqual(summarize(result), expected);
      assert.equal(result.rulesVersion, 4);
      assert.equal(result.reason === null, result.outcome === "plan");
      if (result.plan) parsePlanDto(toPlanDto(result.plan, result.rulesVersion), AGENT_IDS);
    });
  }

  it("variações obrigatórias: maiúsculas, sem acentos e espaços extras dão o mesmo resultado", () => {
    let checked = 0;
    for (const [id, text] of CASES) {
      const base = orchestrator.route(text);
      for (const [name, variant] of Object.entries(variations(text))) {
        assert.deepEqual(orchestrator.route(variant), base, `${id} (${name}): ${variant}`);
        checked += 1;
      }
    }
    assert.equal(checked, CASES.length * 3);
  });

  for (const [id, text, expected] of SCORES) {
    it(`pontuações ${id}: ${text}`, () => {
      const scores = Object.fromEntries(analyzeMessage(text).accepted.map((a) => [a.intent, a.score]));
      assert.deepEqual(scores, expected);
    });
  }

  it("estrutura de todo plano: fase por tipo, papéis, dependências exatas e principal único (seção 7.6, itens 2, 7 e 8)", () => {
    const PHASE: Record<string, number[]> = { analysis: [1], implementation: [2], ci: [2], test: [3], review: [4], documentation: [5], consolidation: [6] };
    for (const [id, text] of CASES) {
      const plan = orchestrator.route(text).plan;
      if (!plan) continue;
      const primary = plan.intents.filter((i) => i.primary);
      assert.equal(primary.length, 1, id);
      for (const step of plan.steps) {
        assert.ok(PHASE[step.kind]!.includes(step.phase), `${id}: ${step.kind}/${step.phase}`);
        const earlier: number[] = plan.steps.filter((s) => s.phase < step.phase).map((s) => s.phase);
        const previous: number | null = earlier.length === 0 ? null : Math.max(...earlier);
        assert.deepEqual(step.dependsOn, plan.steps.filter((s) => s.phase === previous).map((s) => s.order), `${id}: dependsOn`);
        const expectedRole = step.role === "primary" ? "primary" : step.kind === "review" ? "review" : step.kind === "consolidation" ? "consolidation" : "support";
        assert.equal(step.role, expectedRole, `${id}: papel`);
      }
      assert.equal(plan.steps.filter((s) => s.role === "primary").length, 1, `${id}: um passo principal`);
      assert.deepEqual(plan.steps.map((s) => s.order), plan.steps.map((_, i) => i + 1), id);
      if (plan.mode === "change") {
        const changeIdx = plan.steps.findIndex((s) => ["implementation", "test", "ci"].includes(s.kind));
        // Garantia (f): toda revisão de plano change vem depois da mudança.
        for (const review of plan.steps.filter((s) => s.kind === "review")) if (changeIdx >= 0) assert.ok(review.phase > plan.steps[changeIdx]!.phase, id);
        for (const step of plan.steps) if (["code-reviewer", "security-reviewer", "accessibility-ux-reviewer"].includes(step.agentId) && changeIdx >= 0) assert.equal(step.kind, "review", `${id}: ${step.agentId}`);
      }
    }
  });

  for (const [id, intent] of PRIMARY) {
    it(`intenção principal ${id}: ${intent}`, () => {
      const text = CASES.find(([caseId]) => caseId === id)![1];
      assert.equal(orchestrator.route(text).plan!.intents.find((i) => i.primary)!.intent, intent);
    });
  }

  it("idioma: E12 e T28 são en; T34 é mixed; E13 é pt", () => {
    const language = (text: string): string => orchestrator.route(text).language;
    assert.equal(language("Fix the bug, no tests."), "en");
    assert.equal(language("Fix the login bug, no tests."), "en");
    assert.equal(language("Corrija o bug, no tests."), "mixed");
    assert.equal(language("Corrija o erro no deploy."), "pt");
  });

  it("a tabela tem mais de 100 frases distintas", () => {
    assert.ok(new Set(CASES.map(([, text]) => text)).size >= 100, String(CASES.length));
  });
});
