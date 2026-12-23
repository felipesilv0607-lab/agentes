/**
 * Portão da S20 (ADR 0004 rev. 2, R11): o aceite da ADR não liberou execução real.
 * Falha se o portão abrir no código, se algum arquivo do runtime montar o Coordinator
 * com portão aberto, lançador real, sandbox ou comandos (Z15), ou se o valor vier do
 * ambiente.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { S20_GATE } from "../src/execution/gate.ts";

const SRC = path.join(DEFAULT_REPO_ROOT, "apps/runtime/src");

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
  assert.match(text, /export const S20_GATE = Object\.freeze\(\{ realExecution: false as const \}\);/);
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
