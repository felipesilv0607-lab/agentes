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
import { CASES, SCORES } from "./cases.ts";
import { analyzeMessage } from "../src/route.ts";
import { AGENT_IDS, loadCatalog, summarize, toPlanDto, variations } from "./helpers.ts";

const orchestrator = createOrchestrator(loadCatalog());

describe("orquestrador: tabela E1–E19, T01–T42, X1–X24 e seção 4.1", () => {
  for (const [id, text, expected] of CASES) {
    it(`${id}: ${text}`, () => {
      const result = orchestrator.route(text);
      assert.deepEqual(summarize(result), expected);
      assert.equal(result.rulesVersion, 2);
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
