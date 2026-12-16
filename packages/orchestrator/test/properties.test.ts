/**
 * Propriedades do orquestrador: validação das regras contra o catálogo,
 * vocabulário normalizado, determinismo, ausência de eco do texto do usuário,
 * pureza do módulo e textos fixos (K6, opção b).
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { EXECUTION_UNAVAILABLE, NOTICES, RULES_VERSION, createOrchestrator, routeMessage, validateRules } from "../src/index.ts";
import { normalizeText, tokenize } from "../src/normalize.ts";
import { MARKERS, VOCABULARY } from "../src/rules.ts";
import { loadCatalog } from "./helpers.ts";
import { CASES } from "./cases.ts";

const catalog = loadCatalog();

describe("orquestrador: regras contra o catálogo", () => {
  it("o catálogo real valida sem erros e todos os nove agentes são alcançáveis", () => {
    assert.equal(catalog.length, 9);
    assert.deepEqual(validateRules(catalog), []);
    assert.equal(createOrchestrator(catalog).rulesVersion, RULES_VERSION);
    assert.equal(RULES_VERSION, 3);
  });

  it("agente ausente, agente inalcançável ou responsabilidade inexistente falham fechado na criação", () => {
    const withoutArchitect = catalog.filter((agent) => agent.id !== "architect");
    assert.match(validateRules(withoutArchitect).join(";"), /agente inexistente architect/);
    assert.throws(() => createOrchestrator(withoutArchitect), /regras do orquestrador inválidas/);

    const extra = [...catalog, { id: "release-manager", responsibilities: ["a"] }];
    assert.match(validateRules(extra).join(";"), /inalcançável: release-manager/);
    assert.throws(() => createOrchestrator(extra));

    const shortCoordinator = catalog.map((agent) => (agent.id === "coordinator" ? { ...agent, responsibilities: agent.responsibilities.slice(0, 2) } : agent));
    assert.match(validateRules(shortCoordinator).join(";"), /consolidation: responsabilidade 2 inexistente/);
  });

  it("vocabulário e marcadores estão normalizados e nenhum termo contém separador", () => {
    let count = 0;
    for (const entry of [...VOCABULARY, ...MARKERS]) {
      for (const position of entry.pattern) {
        for (const token of position) {
          assert.equal(normalizeText(token), token, token);
          assert.deepEqual(tokenize(token), [token], token);
          count += 1;
        }
      }
    }
    assert.ok(count > 300, String(count));
  });

  it("justificativa: coordinator[0] no planejamento e coordinator[2] na consolidação", () => {
    const consolidation = routeMessage("Corrija o bug do filtro.").plan!.steps.at(-1)!;
    assert.equal(consolidation.kind, "consolidation");
    assert.equal(consolidation.justification.responsibilityIndex, 2);
    const planning = routeMessage("Implemente o plano.").plan!.steps[0]!;
    assert.equal(planning.agentId, "coordinator");
    assert.equal(planning.justification.responsibilityIndex, 0);
  });
});

describe("orquestrador: determinismo e privacidade", () => {
  it("mesma entrada → mesmo resultado em 100 execuções", () => {
    const first = CASES.map(([, text]) => JSON.stringify(routeMessage(text)));
    for (let run = 0; run < 100; run += 1) {
      CASES.forEach(([id, text], index) => assert.equal(JSON.stringify(routeMessage(text)), first[index], `${id}, execução ${run}`));
    }
  });

  it("o resultado é um objeto novo: alterar um resultado não altera o próximo", () => {
    const a = routeMessage("Implemente o filtro.");
    a.plan!.steps.pop();
    a.plan!.notices.push("x");
    a.plan!.intents[0]!.matchedTerms.push("x");
    assert.deepEqual(routeMessage("Implemente o filtro."), JSON.parse(JSON.stringify(routeMessage("Implemente o filtro."))));
    assert.equal(routeMessage("Implemente o filtro.").plan!.steps.length, 4);
    assert.deepEqual(routeMessage("Implemente o filtro.").plan!.notices, []);
  });

  it("a resposta nunca contém o texto do usuário (marcador único em todas as frases)", () => {
    const canary = "zqxcanario7";
    for (const [id, text] of CASES) {
      const result = routeMessage(`${text} ${canary}`);
      const serialized = JSON.stringify(result);
      assert.ok(!serialized.toLowerCase().includes(canary), `${id}: eco do marcador`);
      assert.ok(!result.reply.includes(text.trim()), `${id}: eco do texto`);
    }
  });

  it("todo plano traz o aviso de execução indisponível; respostas de esclarecimento são fixas", () => {
    const clarificationReplies = new Map<string, Set<string>>();
    for (const [, text] of CASES) {
      const result = routeMessage(text);
      if (result.outcome === "plan") assert.ok(result.reply.includes(EXECUTION_UNAVAILABLE));
      if (result.outcome === "clarification" && result.reason !== "plan-too-large") {
        const set = clarificationReplies.get(result.reason!) ?? new Set();
        set.add(result.reply);
        clarificationReplies.set(result.reason!, set);
      }
      if (result.outcome === "forbidden") assert.match(result.reply, /Publicação não é permitida/);
    }
    for (const [reason, replies] of clarificationReplies) assert.equal(replies.size, 1, reason);
    assert.ok(clarificationReplies.size >= 6);
  });

  it("todo pedido termina em plan, clarification ou forbidden, com reason nulo só em plan", () => {
    for (const [, text] of CASES) {
      const result = routeMessage(text);
      assert.ok(["plan", "clarification", "forbidden"].includes(result.outcome));
      assert.equal(result.plan !== null, result.outcome === "plan");
      assert.equal(result.reason === null, result.outcome === "plan");
    }
  });

  it("13.5 (L-2): plano com restrição read-only é sempre de análise; nunca há plano contraditório", () => {
    let readOnlyPlans = 0;
    for (const [, text] of CASES) {
      const plan = routeMessage(text).plan;
      if (!plan?.constraints.some((constraint) => constraint.kind === "read-only")) continue;
      readOnlyPlans += 1;
      assert.equal(plan.mode, "analysis", text);
    }
    assert.ok(readOnlyPlans >= 3, "a matriz cobre planos read-only");
  });
});

describe("orquestrador: textos fixos e pureza", () => {
  it("K6 (opção b): o aviso descreve exatamente quando a revisão é obrigatória", () => {
    assert.equal(
      NOTICES.mandatoryReview,
      "Revisão obrigatória mantida: a política do projeto (standards/AI-AGENT-POLICY.md, AGENTS.md) exige revisão independente de implementação, testes, CI e termos sensíveis; exclusão registrada e não aplicada.",
    );
    assert.ok(!NOTICES.mandatoryReview.includes("toda mudança"));
    assert.deepEqual(routeMessage("Implemente sem revisão.").plan!.notices, [NOTICES.mandatoryReview]);
  });

  it("os módulos do orquestrador são puros: sem relógio, acaso, ambiente, rede, arquivos ou dependências externas", () => {
    const dir = fileURLToPath(new URL("../src/", import.meta.url));
    const files = readdirSync(dir).filter((name) => name.endsWith(".ts"));
    assert.deepEqual(files.sort(), ["clauses.ts", "index.ts", "normalize.ts", "plan.ts", "replies.ts", "route.ts", "rules.ts"]);
    for (const name of files) {
      const source = readFileSync(`${dir}${name}`, "utf8");
      for (const forbidden of [/\bDate\b/, /Math\.random/, /\bprocess\./, /\bfetch\(/, /\brequire\(/, /from "node:/, /import\(/, /\beval\(/, /new Function/, /globalThis/]) {
        assert.ok(!forbidden.test(source), `${name}: ${forbidden}`);
      }
      for (const match of source.matchAll(/from "([^"]+)"/g)) {
        const target = match[1]!;
        assert.ok(target.startsWith("./") || target === "../../contracts/src/chat.ts", `${name}: importação ${target}`);
      }
    }
  });
});
