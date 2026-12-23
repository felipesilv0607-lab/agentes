/**
 * Portão da S20 (ADR 0004 rev. 2, R11): o aceite da ADR não liberou execução real.
 * Falha se o portão abrir no código, se algum arquivo do runtime montar o Coordinator
 * com portão aberto, lançador real, sandbox ou comandos (Z15), ou se o valor vier do
 * ambiente.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";

import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { S20_GATE } from "../src/execution/gate.ts";

const SRC = path.join(DEFAULT_REPO_ROOT, "apps/runtime/src");
type TS = typeof import("../../dashboard/node_modules/typescript/lib/typescript.js");
type TsNode = import("../../dashboard/node_modules/typescript/lib/typescript.js").Node;
const ts: TS = createRequire(import.meta.url)(path.join(DEFAULT_REPO_ROOT, "apps/dashboard/node_modules/typescript/lib/typescript.js"));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? sources(full) : name.endsWith(".ts") ? [full] : [];
  });
}

test("S20: o portão é um literal fechado e congelado, sem leitura de ambiente", () => {
  assert.equal(S20_GATE.realExecution, false);
  assert.ok(Object.isFrozen(S20_GATE));
  const text = readFileSync(path.join(SRC, "execution/gate.ts"), "utf8");
  assert.match(text, /export const S20_GATE = Object\.freeze\(\{ realExecution: false as const, s20Stage: "closed" as const \}\);/);
  assert.equal(S20_GATE.s20Stage, "closed");
  assert.doesNotMatch(text, /process|env|import\s/, "nenhuma configuração externa abre o portão");
});

test("S20: nenhum arquivo do runtime abre o portão nem monta o laço real", () => {
  const offenders: string[] = [];
  for (const file of sources(SRC)) {
    const rel = path.relative(DEFAULT_REPO_ROOT, file).split(path.sep).join("/");
    const text = readFileSync(file, "utf8");
    if (/realExecution\s*:\s*true/.test(text)) offenders.push(`${rel}: realExecution: true`);
    // O lançador real e o programa do laço só existem nos testes enquanto o portão estiver fechado.
    if (rel !== "apps/runtime/src/execution/loopProcess.ts" && /createProcessLauncher\s*\(/.test(text)) offenders.push(`${rel}: createProcessLauncher`);
    if (/fixtures\//.test(text)) offenders.push(`${rel}: programa de teste`);
  }
  assert.deepEqual(offenders, []);
});

test("S20/Z15: a montagem do runtime usa S20_GATE, sem lançador, sem sandbox e sem comandos", () => {
  const app = readFileSync(path.join(SRC, "app.ts"), "utf8");
  const calls = app.match(/createExecutionCoordinator\(\{[\s\S]*?\n {4}\}\)/g) ?? [];
  assert.equal(calls.length, 1, "uma única montagem do Coordinator no runtime");
  const call = calls[0]!;
  assert.match(call, /gate: S20_GATE,/);
  assert.match(call, /launcher: null,/);
  assert.match(call, /sandbox: null,/);
  assert.doesNotMatch(call, /commands:/);
});

// ---------------------------------------------------------------------------
// Revisão adversarial (IA, 2026-12-23, A1/A2): as guardas por regex eram contornáveis com
// `!false`, apelido de importação ou espalhamento na montagem. Agora pela AST.
// ---------------------------------------------------------------------------

/** Lançadores reais e a declaração de isolamento: nunca importados por código de produção. */
const LAUNCHERS = new Set(["createProcessLauncher", "createContainerLauncher", "CONTAINER_LAUNCHER_ISOLATION", "probeLoopIsolation"]);
const DEFINERS = new Set(["apps/runtime/src/execution/loopProcess.ts", "apps/runtime/src/sandbox/loopContainer.ts"]);

function walk(node: TsNode, visit: (node: TsNode) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

test("S20 (AST): nenhum arquivo de produção importa um lançador real (com ou sem apelido) nem dá a `realExecution` valor que não seja o literal false", () => {
  const offenders: string[] = [];
  for (const file of sources(SRC)) {
    const rel = path.relative(DEFAULT_REPO_ROOT, file).split(path.sep).join("/");
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    walk(source, (node) => {
      if (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) {
        const original = (node.propertyName ?? node.name).getText(source);
        if (LAUNCHERS.has(original) && !DEFINERS.has(rel)) offenders.push(`${rel}: importa ${original}`);
      }
      if (ts.isImportDeclaration(node) && node.importClause?.namedBindings !== undefined && ts.isNamespaceImport(node.importClause.namedBindings)) {
        const spec = (node.moduleSpecifier as import("../../dashboard/node_modules/typescript/lib/typescript.js").StringLiteral).text;
        if (/loopProcess|loopContainer/.test(spec)) offenders.push(`${rel}: import * de ${spec}`);
      }
      if (ts.isPropertyAssignment(node) && node.name.getText(source) === "realExecution") {
        const init = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (init.kind !== ts.SyntaxKind.FalseKeyword) offenders.push(`${rel}: realExecution = ${node.initializer.getText(source)}`);
      }
      if (ts.isShorthandPropertyAssignment(node) && node.name.getText(source) === "realExecution") offenders.push(`${rel}: realExecution abreviado`);
      // P1: a etapa da S20 em produção só pode ser o literal "closed" (nem variável, nem abreviação).
      if (ts.isPropertyAssignment(node) && node.name.getText(source).replace(/["']/g, "") === "s20Stage") {
        const init = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer;
        if (!ts.isStringLiteral(init) || init.text !== "closed") offenders.push(`${rel}: s20Stage = ${node.initializer.getText(source)}`);
      }
      if (ts.isShorthandPropertyAssignment(node) && node.name.getText(source) === "s20Stage") offenders.push(`${rel}: s20Stage abreviado`);
    });
  }
  assert.deepEqual(offenders, []);
});

test("S20 (AST): a montagem do Coordinator é um objeto literal sem espalhamento nem duplicatas; gate = S20_GATE, launcher/sandbox = null", () => {
  const file = path.join(SRC, "app.ts");
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const calls: import("../../dashboard/node_modules/typescript/lib/typescript.js").CallExpression[] = [];
  walk(source, (node) => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "createExecutionCoordinator") calls.push(node);
  });
  assert.equal(calls.length, 1, "uma única montagem");
  const [arg, ...rest] = calls[0]!.arguments;
  assert.equal(rest.length, 0);
  assert.ok(arg !== undefined && ts.isObjectLiteralExpression(arg), "argumento é objeto literal");
  const names: string[] = [];
  const values = new Map<string, string>();
  for (const property of arg.properties) {
    assert.ok(!ts.isSpreadAssignment(property), `espalhamento proibido: ${property.getText(source)}`);
    const name = property.name?.getText(source) ?? "?";
    names.push(name);
    if (ts.isPropertyAssignment(property)) values.set(name, property.initializer.getText(source));
  }
  assert.equal(new Set(names).size, names.length, `propriedade duplicada: ${names.join(",")}`);
  assert.equal(values.get("gate"), "S20_GATE");
  assert.equal(values.get("launcher"), "null");
  assert.equal(values.get("sandbox"), "null");
  assert.ok(!names.includes("commands"));
  // S20_GATE vem do módulo do portão, sem apelido.
  const imports: string[] = [];
  walk(source, (node) => {
    if (ts.isImportSpecifier(node) && node.name.getText(source) === "S20_GATE") imports.push(`${node.propertyName?.getText(source) ?? "S20_GATE"}@${(node.parent.parent.parent.moduleSpecifier as import("../../dashboard/node_modules/typescript/lib/typescript.js").StringLiteral).text}`);
  });
  assert.deepEqual(imports, ["S20_GATE@./execution/gate.ts"]);
});
