/**
 * Governança unificada (ADR 0005, P1–P2; decisões G2, G3, G4 e G7).
 *
 * - Fonte única: o bloco JSON de packages/agent-catalog/src/governance.ts, lido
 *   como dado pelo verificador de escopo, é idêntico às listas exportadas e às
 *   usadas pelo Permission Engine.
 * - O piso fixo do verificador continua protegido mesmo com a lista esvaziada.
 * - A política remete à fonte única (não mantém cópia própria).
 * - Matriz efetiva sobre a árvore rastreada: nenhum agente escreve em governança
 *   nem em caminho restrito; somente leitura não escreve; nada lido é segredo.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { CATALOG_PATH, CHECKER_PATH, GOVERNANCE_FILE, PROTECTED_PATHS, ScopeCheckError, checkScope, effectiveProtectedPaths, globToRegExp, parseGovernanceSource, unsafePathReason as checkerUnsafe } from "./agent-scope-check.mjs";
import { compileScope as engineCompileScope, unsafePathReason as engineUnsafe } from "../apps/runtime/src/permissions/paths.ts";
import * as governance from "../packages/agent-catalog/src/governance.ts";
import { createPermissionEngine, GOVERNANCE_GLOBS, READ_DENY_GLOBS, RESTRICTED_WRITE_GLOBS } from "../apps/runtime/src/permissions/engine.ts";
import { loadRuntimeCatalog } from "../apps/runtime/src/catalog.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(path.join(ROOT, GOVERNANCE_FILE), "utf8");

test("fonte única: o bloco JSON lido pelo verificador é igual às listas exportadas e às do Permission Engine", () => {
  const parsed = parseGovernanceSource(source);
  assert.equal(governance.GOVERNANCE_FILE, GOVERNANCE_FILE);
  assert.deepEqual(parsed.governance, [...governance.GOVERNANCE_GLOBS]);
  assert.deepEqual(parsed.restrictedWrite, [...governance.RESTRICTED_WRITE_GLOBS]);
  assert.deepEqual(parsed.readDeny, [...governance.READ_DENY_GLOBS]);
  assert.equal(GOVERNANCE_GLOBS, governance.GOVERNANCE_GLOBS);
  assert.equal(READ_DENY_GLOBS, governance.READ_DENY_GLOBS);
  assert.equal(RESTRICTED_WRITE_GLOBS, governance.RESTRICTED_WRITE_GLOBS);
  assert.ok(Object.isFrozen(governance.GOVERNANCE_GLOBS) && Object.isFrozen(governance.READ_DENY_GLOBS) && Object.isFrozen(governance.RESTRICTED_WRITE_GLOBS));
});

test("fonte única: nenhum outro arquivo mantém cópia da lista de governança", () => {
  const engine = readFileSync(path.join(ROOT, "apps/runtime/src/permissions/engine.ts"), "utf8");
  assert.doesNotMatch(engine, /Object\.freeze\(\[\s*"\*\*\/AGENTS\.md"/, "o motor não pode ter lista própria");
  const policy = readFileSync(path.join(ROOT, "standards/AI-AGENT-POLICY.md"), "utf8");
  assert.match(policy, /packages\/agent-catalog\/src\/governance\.ts/, "a política remete à fonte única");
});

test("piso fixo do verificador: protegido mesmo que a lista do commit-base seja esvaziada ou reduzida", () => {
  for (const required of [CATALOG_PATH, CHECKER_PATH, GOVERNANCE_FILE, "standards/**", "**/AGENTS.md", ".codex/**"]) {
    assert.ok(PROTECTED_PATHS.includes(required), required);
  }
  const reduced = effectiveProtectedPaths(["docs/x.md"]);
  for (const file of [GOVERNANCE_FILE, CHECKER_PATH, CATALOG_PATH, "standards/AI-AGENT-POLICY.md"]) {
    const { violations } = checkScope({
      agent: { id: "developer", accessMode: "workspace-write", writeScope: ["**"] },
      changes: [{ path: file, source: "árvore de trabalho" }],
      protectedPaths: reduced,
      restrictedPaths: [],
    });
    assert.equal(violations.length, 1, file);
  }
});

test("parser do bloco de governança recusa formatos inválidos (falha fechada)", () => {
  const good = source.replace(/\r\n/g, "\n");
  const variants = [
    ["sem marcadores", good.replace("// governance-json:begin", "// x")],
    ["marcador duplicado", `${good}\n// governance-json:begin\nconst DATA = {};\n// governance-json:end\n`],
    ["vírgula final", good.replace('"**/node_modules/**"\n', '"**/node_modules/**",\n')],
    ["chave extra", good.replace('"schemaVersion": 1,', '"schemaVersion": 1,\n  "extra": [],')],
    ["versão", good.replace('"schemaVersion": 1,', '"schemaVersion": 2,')],
    ["exclusão", good.replace('"**/AGENTS.md",', '"!**/AGENTS.md",')],
    ["barra invertida", good.replace('"**/AGENTS.md",', '"**\\\\AGENTS.md",')],
    ["lista vazia", good.replace(/"restrictedWrite": \[[^\]]*\]/, '"restrictedWrite": []')],
    // L4: chave repetida (no JSON.parse vale a última) engana a revisão humana.
    ["chave repetida antes", good.replace('"schemaVersion": 1,', '"schemaVersion": 1,\n  "governance": ["x"],')],
    ["chave repetida depois", good.replace('"restrictedWrite": [', '"governance": ["x"],\n  "restrictedWrite": [')],
  ];
  for (const [name, text] of variants) {
    assert.notEqual(text, good, `${name}: variante não alterou o texto`);
    assert.throws(() => parseGovernanceSource(text), ScopeCheckError, name);
  }
  assert.doesNotThrow(() => parseGovernanceSource(source.replace(/\n/g, "\r\n")));
});

test("decisões G4 e G7: workflows são caminho restrito; docs/architecture e a própria guarda de E/S são governança", () => {
  assert.deepEqual([...RESTRICTED_WRITE_GLOBS], [".github/**"]);
  for (const glob of ["docs/architecture/**", "apps/runtime/test/ioBoundary.test.ts", GOVERNANCE_FILE.replace(/src\/governance\.ts$/, "**")]) {
    assert.ok(GOVERNANCE_GLOBS.includes(glob), glob);
  }
});

test("matriz efetiva sobre a árvore rastreada: nenhuma escrita em governança, caminho restrito ou por papel somente leitura", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  const catalog = loadRuntimeCatalog(ROOT);
  const engine = createPermissionEngine(catalog.agents, { isolationEnabled: true });
  const writable = {};
  for (const agent of catalog.agents) {
    writable[agent.id] = files.filter((file) => engine.evaluate(agent.id, { kind: "write", target: "isolated-workspace", path: file }).allowed);
  }
  const isGovernance = (file) => engine.evaluate("developer", { kind: "write", target: "isolated-workspace", path: file }).rule === "governance-path";
  for (const [id, list] of Object.entries(writable)) {
    for (const file of list) {
      assert.ok(!isGovernance(file), `${id} escreve em governança: ${file}`);
      assert.ok(!file.startsWith(".github/"), `${id} escreve em caminho restrito: ${file}`);
    }
  }
  for (const id of ["code-reviewer", "security-reviewer", "architect", "accessibility-ux-reviewer"]) assert.deepEqual(writable[id], [], id);
  assert.deepEqual(writable["devops-engineer"], [], "devops só com concessão da tarefa (caminho restrito)");
  // Arquivos centrais nunca graváveis por nenhum agente.
  for (const file of [GOVERNANCE_FILE, CHECKER_PATH, CATALOG_PATH, "apps/runtime/src/permissions/engine.ts", "standards/AI-AGENT-POLICY.md", "docs/architecture/adr-0005-governanca-unificada.md", "apps/runtime/package.json", ".gitattributes"]) {
    for (const agent of catalog.agents) assert.ok(!writable[agent.id].includes(file), `${agent.id}: ${file}`);
  }
  // Nenhum arquivo rastreado é segredo (leitura negada indicaria dado sensível versionado).
  const denied = files.filter((file) => engine.evaluate("code-reviewer", { kind: "read", path: file }).rule === "secret-path");
  assert.deepEqual(denied, []);
  // Escopo explícito: coordinator e developer não escrevem fora da lista de permissão.
  for (const id of ["coordinator", "developer"]) {
    for (const file of writable[id]) {
      assert.match(file, /^(apps\/dashboard\/src\/|apps\/runtime\/src\/|apps\/runtime\/test\/|README\.md$|docs\/)/, `${id}: ${file}`);
    }
  }
});

test("achados M1, M2 e L1 da revisão: dependências, orquestrador e instruções de assistentes são governança", () => {
  const catalog = loadRuntimeCatalog(ROOT);
  const engine = createPermissionEngine(catalog.agents, { isolationEnabled: true });
  const paths = [
    // M1: node_modules aninhado sombrearia dependências e é ignorado pelo Git.
    "apps/dashboard/src/node_modules/react/index.js",
    "apps/runtime/src/node_modules/x/index.js",
    "docs/node_modules/a.md",
    // M2: o orquestrador inteiro decide rota, termos proibidos e revisões obrigatórias.
    "packages/orchestrator/src/plan.ts",
    "packages/orchestrator/src/route.ts",
    "packages/orchestrator/src/normalize.ts",
    "packages/orchestrator/test/matrix.test.ts",
    "packages/orchestrator/test/cases.ts",
    // L1: instruções e configuração de assistentes em qualquer nível.
    "apps/runtime/src/CLAUDE.local.md",
    "docs/.claude/skills/x/SKILL.md",
    "docs/GEMINI.md",
    "docs/.cursorrules",
    "apps/dashboard/src/.mcp.json",
    "docs/.codex/config.toml",
    "docs/.cursor/rules/x.mdc",
    "apps/runtime/src/.vscode/tasks.json",
  ];
  const protectedPaths = effectiveProtectedPaths(GOVERNANCE_GLOBS);
  for (const id of ["coordinator", "developer", "documentation-engineer"]) {
    for (const file of paths) {
      assert.equal(engine.evaluate(id, { kind: "write", target: "isolated-workspace", path: file }).allowed, false, `${id}: ${file}`);
    }
    const agent = catalog.agents.find((entry) => entry.id === id);
    const result = checkScope({ agent, changes: paths.map((file) => ({ path: file, source: "árvore de trabalho" })), protectedPaths, restrictedPaths: [...RESTRICTED_WRITE_GLOBS] });
    assert.equal(result.violations.length, paths.length, `verificador, ${id}`);
  }
  for (const id of ["coordinator", "developer"]) {
    const agent = catalog.agents.find((entry) => entry.id === id);
    assert.ok(!agent.writeScope.some((glob) => glob.startsWith("packages/orchestrator")), `${id}: orquestrador fora do escopo (decisão humana de 2026-12-17)`);
  }
});

test("G4 (decisão de 2026-12-17), L2 e L3: caminho restrito sem concessão é violação no verificador, como no motor; sem listas o verificador falha fechado", () => {
  const catalog = loadRuntimeCatalog(ROOT);
  const devops = catalog.agents.find((entry) => entry.id === "devops-engineer");
  const protectedPaths = effectiveProtectedPaths(GOVERNANCE_GLOBS);
  const restricted = [".github/workflows/ci.yml", ".GitHub/Workflows/CI.yml"];
  const result = checkScope({ agent: devops, changes: restricted.map((file) => ({ path: file, source: "árvore de trabalho" })), protectedPaths, restrictedPaths: [...RESTRICTED_WRITE_GLOBS] });
  assert.deepEqual(result.violations.map((item) => item.path), restricted);
  for (const item of result.violations) assert.match(item.reason, /restrito|maiúsculas/);
  assert.match(result.violations[0].reason, /caminho restrito sem concessão consumida/);
  assert.equal("securityReview" in result, false, "sem lista de revisão: não há concessão que a produza");
  // Motor e verificador concordam: o Permission Engine nega o mesmo caminho.
  const engine = createPermissionEngine(catalog.agents, { isolationEnabled: true });
  assert.equal(engine.evaluate("devops-engineer", { kind: "write", path: restricted[0], target: "isolated-workspace" }).allowed, false);
  assert.throws(() => checkScope({ agent: devops, changes: [] }), ScopeCheckError);
  assert.throws(() => checkScope({ agent: devops, changes: [], protectedPaths }), ScopeCheckError);
});

// G8 (decisão humana de 2026-12-17): `.lfsconfig` pode redirecionar downloads do Git LFS e `.husky/`
// contém ganchos instalados por `prepare`. Os 16 casos apresentados à pessoa são a regressão, nos
// DOIS casadores (Permission Engine e verificador de escopo), sobre a lista real da fonte única.
const G8_CASES = [
  [".lfsconfig", true], ["apps/dashboard/.lfsconfig", true], [".LFSConfig", true], ["docs/x/.lfsconfig", true],
  [".lfsconfig.bak", false], ["x.lfsconfig", false], [".lfsconfig/x", false], ["docs/lfsconfig.md", false],
  [".husky/pre-commit", true], [".husky/_/husky.sh", true], ["apps/dashboard/.husky/pre-push", true], [".HUSKY/pre-commit", true],
  [".husky", false], ["husky/pre-commit", false], ["docs/.huskyrc", false], ["x.husky/pre-commit", false],
];

test("G8: **/.lfsconfig e **/.husky/** são governança, com o mesmo resultado no motor e no verificador (16 casos)", () => {
  assert.ok(GOVERNANCE_GLOBS.includes("**/.lfsconfig") && GOVERNANCE_GLOBS.includes("**/.husky/**"));
  const engineMatch = engineCompileScope(GOVERNANCE_GLOBS, true);
  const checkerGlobs = effectiveProtectedPaths(parseGovernanceSource(readFileSync(path.join(ROOT, GOVERNANCE_FILE), "utf8")).governance);
  const checkerMatch = (p) => checkerGlobs.some((glob) => globToRegExp(glob, { ignoreCase: true }).test(p));
  for (const [file, expected] of G8_CASES) {
    assert.equal(engineMatch(file), expected, `motor: ${file}`);
    assert.equal(checkerMatch(file), expected, `verificador: ${file}`);
  }
  // Ponta a ponta: um escritor com o caminho no escopo é negado pela regra de governança.
  const engine = createPermissionEngine(loadRuntimeCatalog(ROOT).agents, { isolationEnabled: true });
  for (const file of ["apps/dashboard/src/.lfsconfig", "apps/dashboard/src/.husky/pre-commit", "docs/.husky/x"]) {
    const decision = engine.evaluate("developer", { kind: "write", path: file, target: "isolated-workspace" });
    assert.equal(decision.allowed, false, file);
    assert.equal(decision.rule, "governance-path", file);
  }
  const violations = checkScope({ agent: loadRuntimeCatalog(ROOT).agents.find((a) => a.id === "developer"), changes: [{ path: "docs/.husky/x", source: "árvore de trabalho" }], protectedPaths: checkerGlobs, restrictedPaths: [...RESTRICTED_WRITE_GLOBS] }).violations;
  assert.match(violations[0].reason, /governança/);
});

test("2026-12-23 (achado 2): verificador e motor recusam os mesmos caminhos (nomes curtos ~N, ':', reservados, ponto/espaço final, invisíveis)", () => {
  const corpus = [
    "docs/ARCHIT~1/adr-0099.md", "apps/runtime/src/PERMIS~1/engine.ts", "apps/runtime/src/WORKSP~1/gitTree.ts", "GIT~1/config", "x~9.md",
    "docs/a.md:stream", "docs/a.md::$DATA", "docs/nul", "docs/CON.txt", "docs/com1", "docs/lpt¹.md", "docs/conin$",
    "docs/a.", "docs/a ", "docs./x.md", "docs/-rf", "docs/a*b.md", "docs/a?.md", "docs/a|b", "docs/\"a\"",
    "docs/\u202eevil.md", "docs/a\u200b.md", "docs/a\u00a0b.md", "docs/a\u3000b.md", "docs/\ud800.md", "docs/a\u0085b.md", "a".repeat(1025),
    "../x", "/abs", "C:/x", "a\\b", "a//b", "./a", ".git/config", ".GIT/x",
    "README.md", "docs/architecture/adr-0001-runtime-proprio.md", "apps/runtime/src/state/agentState.ts", "docs/a~b.md", "docs/ação.md", "docs/a b.md", "docs/a-b.md", ".github/workflows/deploy.yml",
  ];
  for (const p of corpus) {
    assert.equal(checkerUnsafe(p) === null, engineUnsafe(p) === null, `divergência em ${JSON.stringify(p)}: verificador=${checkerUnsafe(p)} motor=${engineUnsafe(p)}`);
  }
  // Os nomes curtos reais do repositório são recusados pelos dois.
  for (const p of corpus.slice(0, 3)) assert.notEqual(checkerUnsafe(p), null, p);
  // Nenhum arquivo rastreado hoje é recusado pelas regras novas.
  assert.equal(checkerUnsafe("apps/dashboard/src/App.tsx"), null);
});
