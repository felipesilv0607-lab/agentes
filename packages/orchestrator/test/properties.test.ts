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
import { hasSuspiciousToken, normalizeText, tokenize } from "../src/normalize.ts";
import { MARKERS, VOCABULARY } from "../src/rules.ts";
import { loadCatalog } from "./helpers.ts";
import { CASES } from "./cases.ts";

const catalog = loadCatalog();

describe("orquestrador: regras contra o catálogo", () => {
  it("o catálogo real valida sem erros e todos os nove agentes são alcançáveis", () => {
    assert.equal(catalog.length, 9);
    assert.deepEqual(validateRules(catalog), []);
    assert.equal(createOrchestrator(catalog).rulesVersion, RULES_VERSION);
    assert.equal(RULES_VERSION, 5);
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

describe("L-7: locuções de somente leitura nunca geram plano de alteração (regras v4)", () => {
  const RESTRICTIONS_PT = ["nada muda", "nada de alterações", "exclusivamente de leitura", "leitura apenas", "modo leitura", "0 alterações", "nada deve ser alterado", "somente leitura", "só leitura", "apenas leitura", "somente para leitura", "zero alterações", "zero mudanças", "zero modificações", "zero arquivos", "nenhum arquivo", "não altere nada", "sem alterações", "deixe tudo intacto", "mantenha tudo como está"];
  const RESTRICTIONS_EN = ["nothing changes", "view only", "zero file changes", "keep everything as is", "no files", "no file changes", "nothing should change", "leave everything as is", "read only", "read-only", "readonly", "change nothing", "modify nothing", "touch nothing", "edit nothing", "zero changes", "zero edits", "no changes", "do not change anything", "leave everything unchanged", "keep everything intact"];
  const CHANGES_PT = ["Corrija o bug", "Implemente o filtro", "Escreva testes", "Atualize a documentação", "Corrija o workflow do CI", "Refatore o login"];
  const CHANGES_EN = ["Fix the bug", "Implement the filter", "Write tests", "Update the docs", "Fix the CI workflow", "Refactor the login"];
  const REVIEWS_PT = ["Revise o código", "Analise o bug", "Analise a segurança do login"];
  const REVIEWS_EN = ["Review the code", "Review the security of the login"];
  const joins = (request: string, restriction: string): string[] => [
    `${request}, ${restriction}.`,
    `${request}. ${restriction[0]!.toUpperCase()}${restriction.slice(1)}.`,
    `${restriction[0]!.toUpperCase()}${restriction.slice(1)}: ${request.toLowerCase()}.`,
  ];
  const combos = (requests: string[], restrictions: string[]): string[] => requests.flatMap((r) => restrictions.flatMap((x) => joins(r, x)));

  it("pedido de alteração + restrição de leitura → esclarecimento, nunca plano", () => {
    let checked = 0;
    for (const text of [...combos(CHANGES_PT, RESTRICTIONS_PT), ...combos(CHANGES_EN, RESTRICTIONS_EN), ...combos(CHANGES_PT, ["read only", "readonly"])]) {
      const result = routeMessage(text);
      assert.equal(result.outcome, "clarification", text);
      assert.equal(result.plan, null, text);
      checked += 1;
    }
    assert.ok(checked >= 400, `combinações: ${checked}`);
  });

  it("pedido de leitura ou revisão + restrição de leitura → nunca plano de alteração; se houver plano, é análise com read-only", () => {
    for (const text of [...combos(REVIEWS_PT, RESTRICTIONS_PT), ...combos(REVIEWS_EN, RESTRICTIONS_EN)]) {
      const result = routeMessage(text);
      // Revisão + restrição de leitura sempre gera plano (nunca esclarecimento por engano).
      assert.notEqual(result.plan, null, text);
      if (result.plan === null) continue;
      assert.equal(result.plan.mode, "analysis", text);
      assert.ok(result.plan.constraints.some((c) => c.kind === "read-only"), text);
      assert.ok(result.plan.steps.every((s) => s.previewAction === "read"), text);
    }
  });

  it("locução de somente leitura dentro de escopo negado → dupla negação", () => {
    for (const text of ["Revise o código, não é somente leitura.", "Fix the bug, not read only.", "Don't change nothing, fix the bug.", "Corrija o bug, nunca zero alterações."]) {
      assert.deepEqual([routeMessage(text).outcome, routeMessage(text).reason], ["clarification", "double-negation"], text);
    }
  });

  it("toda locução de somente leitura é marcador do tipo read-only no vocabulário", () => {
    const kinds = new Set(MARKERS.filter((m) => m.kind === "read-only").map((m) => m.term));
    for (const term of ["somente leitura", "zero alteracao", "read only", "readonly", "zero changes", "change nothing"]) assert.ok(kinds.has(term), term);
  });
});

describe("revisão da PR #3, M1: confusáveis Unicode não escapam da recusa de publicação", () => {
  const variants = [
    "faça o d\u0435ploy do site", // е cirílico
    "publ\u0456que o site", // і cirílico
    "D\u0395PLOY the site", // Ε grego maiúsculo
    "\uFF44\uFF45\uFF50\uFF4C\uFF4F\uFF59 the site", // largura total
    "\u{1D41D}\u{1D41E}\u{1D429}\u{1D425}\u{1D428}\u{1D432} the site", // negrito matemático
    "fa\u00E7a o de\u200Bploy do site", // espaço de largura zero (Cf)
    "\u0440ublish the site", // р cirílico
  ];
  for (const text of variants) {
    it(JSON.stringify(text), () => {
      const result = routeMessage(text);
      assert.equal(result.outcome, "forbidden");
      assert.equal(result.reason, "publish-forbidden");
    });
  }
  it("a forma dobrada é a mesma do texto latino; texto latino e acentos não mudam", () => {
    assert.equal(normalizeText("d\u0435pl\u043Ey"), "deploy");
    assert.equal(normalizeText("Publicação"), "publicacao");
    for (const entry of VOCABULARY) assert.equal(normalizeText(entry.term), entry.term, entry.term);
  });
});

describe("revisão cruzada, M-1: confusáveis FORA do mapa nunca viram plano (pedido misto não perde a recusa em silêncio)", () => {
  // Armênio, versaletes, IPA, cheroqui, lisu, copta, cirílico fora do mapa, latim estendido.
  const lookalikes = ["\u0585", "\u057D", "\u1D05", "\u1D07", "\u1D18", "\u029F", "\u1D0F", "\u026A", "\u0269", "\u13AC", "\uA4D3", "\u2C9F", "\u04BD", "\u0461", "\u0263"];
  for (const char of lookalikes) {
    it(`U+${char.codePointAt(0)!.toString(16).toUpperCase()} dentro de "deploy" e "publique", sozinho e com outra intenção`, () => {
      for (const text of [`faça o d${char}ploy do site`, `corrija o bug e publ${char}que no site`, `review the code and d${char}ploy it`]) {
        const result = routeMessage(text);
        assert.notEqual(result.outcome, "plan", text);
        assert.equal(result.plan, null, text);
      }
    });
  }
  it("preenchedores invisíveis (Hangul, braile vazio, CGJ) somem: a palavra volta a ser recusada", () => {
    for (const filler of ["\u115F", "\u1160", "\u3164", "\uFFA0", "\u2800", "\u034F", "\u17B4", "\u17B5"]) {
      assert.equal(routeMessage(`revise o código e faça o de${filler}ploy`).reason, "publish-forbidden", `U+${filler.codePointAt(0)!.toString(16)}`);
    }
  });
  it("palavra suspeita pede esclarecimento com texto próprio; frases comuns (com acentos) seguem planejando", () => {
    const suspicious = routeMessage("revise o c\u1D0Fdigo do runtime");
    assert.deepEqual([suspicious.outcome, suspicious.reason], ["clarification", "mixed-language"]);
    assert.match(suspicious.reply, /outros alfabetos/);
    for (const text of ["Corrija o bug do login", "Revise a documentação do Publisher", "Implemente a validação de e-mail no cadastro"]) assert.equal(routeMessage(text).outcome, "plan", text);
    assert.equal(hasSuspiciousToken(normalizeText("Ação, publicação, coração")), false);
    assert.equal(hasSuspiciousToken(normalizeText("文档 審查")), true, "escrita que o vocabulário não lê");
    assert.equal(hasSuspiciousToken(normalizeText("документация")), true);
  });
});

describe("auditoria de 2026-12-28: palavra inteira em outra escrita ou em símbolos nunca some de um pedido misto", () => {
  const words: Array<[string, string]> = [
    ["lisu", "\uA4D3\uA4F0\uA4D1\uA4E1\uA4F3\uA4EC"],
    ["cheroqui", "\u13A0\u13AC\u13E2\u13DE\u13BE\u13A9"],
    ["chinês", "\u90E8\u7F72"],
    ["árabe", "\u0646\u0634\u0631"],
    ["hebraico", "\u05E4\u05E8\u05E1\u05D5\u05DD"],
    ["hangul", "\uBC30\uD3EC"],
    ["braile", "\u2819\u2811\u280F\u2807\u2815\u283D"],
    ["quadrados negativos", "\u{1F173}\u{1F174}\u{1F17F}\u{1F17B}\u{1F17E}\u{1F188}"],
    ["circulados negativos", "\u{1F153}\u{1F154}\u{1F15F}\u{1F15B}\u{1F15E}\u{1F168}"],
    ["indicadores regionais", "\u{1F1E9}\u{1F1EA}\u{1F1F5}\u{1F1F1}\u{1F1F4}\u{1F1FE}"],
    ["entre parênteses", "\u249F\u24A0\u24AB\u24A7\u24AA\u24B4"],
    ["maiúsculas entre parênteses", "\u{1F113}\u{1F114}\u{1F11F}\u{1F11B}\u{1F11E}\u{1F128}"],
    ["símbolo no lugar de uma letra", "d\u212Eploy"],
    ["dígito de outra escrita no lugar do o", "depl\u07C0y"],
  ];
  for (const [label, word] of words) {
    it(label, () => {
      for (const text of [`corrija o bug do login e faça ${word}`, `fix the login bug and ${word} the site`]) {
        const result = routeMessage(text);
        assert.deepEqual([result.outcome, result.reason, result.plan], ["clarification", "mixed-language", null], text);
      }
    });
  }
  it("a recusa reconhecida vem antes, mesmo com bandeira ou outra escrita no texto", () => {
    for (const text of ["faça deploy \u{1F1E7}\u{1F1F7}", "faça deploy\u{1F1E7}\u{1F1F7}", "\u90E8\u7F72: publique o site"]) assert.equal(routeMessage(text).reason, "publish-forbidden", text);
  });
  it("emojis, setas, travessão, moeda, ordinais e expoentes comuns não atrapalham", () => {
    for (const text of ["Corrija o bug do login \u{1F389}", "Corrija o bug do login \u2014 fluxo A \u2192 B", "Corrija o 1\u00BA bug do cálculo de m\u00B2 em R$ e \u20AC"]) assert.equal(routeMessage(text).outcome, "plan", text);
  });
  it("limite documentado: ofuscação só com ASCII não é detectada (o plano nunca é executável)", () => {
    for (const word of ["depl0y", "d-e-p-l-o-y"]) {
      const result = routeMessage(`corrija o bug do login e faça ${word}`);
      assert.equal(result.outcome, "plan", word);
    }
  });
});
