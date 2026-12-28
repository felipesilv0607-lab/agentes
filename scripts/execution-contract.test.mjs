// Contrato de execução do Bloco 5B. Nada aqui executa agentes: os testes conferem o
// contrato puro e quem pode importá-lo. Desde o aceite da ADR 0004 rev. 2 (Z1,
// 2026-12-23) e a autorização por etapa (Z20, 5B.1–5B.7), só a LISTA FECHADA abaixo
// consome o contrato; um consumidor novo exige mudar este teste (governança).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  canonicalExecutionBinding, canTransition, ExecutionContractError, chargeBudget, CHILD_ENV_ALLOWLIST, childEnvironment, DEFAULT_EXECUTION_BUDGET,
  EXECUTION_BINDING_FIELDS, EXECUTION_STATES, newBudgetUsage, parseChildMessage, stateAfterRestart, TERMINAL_STATES,
} from "../packages/contracts/src/execution.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Únicos consumidores autorizados (prefixos de caminho relativos à raiz, com /). */
const ALLOWED_CONSUMERS = [
  "apps/runtime/src/approval/approvalService.ts",
  "apps/runtime/src/execution/",
  "apps/runtime/test/",
  // 5B.7: cliente LOCAL e tela de execução do dashboard.
  "apps/dashboard/src/services/execution/",
  "apps/dashboard/src/features/chat/ExecutionPanel.tsx",
  "apps/dashboard/src/features/chat/executionLabels.ts",
  "apps/dashboard/test/",
];

test("consumidores do contrato de execução: só a lista fechada (Approval Service, Execution Coordinator, cliente do dashboard, testes)", () => {
  const offenders = [];
  const walk = (dir) => {
    // O tipo vem da própria listagem: nenhuma conferência separada da leitura (CodeQL 8).
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const { name } = entry;
      if (name === "node_modules" || name === "dist") continue;
      const full = path.join(dir, name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.(ts|tsx|mjs|js)$/.test(name) && /contracts\/src\/execution/.test(readFileSync(full, "utf8"))) {
        const rel = path.relative(ROOT, full).split(path.sep).join("/");
        if (!ALLOWED_CONSUMERS.some((prefix) => (prefix.endsWith("/") ? rel.startsWith(prefix) : rel === prefix))) offenders.push(rel);
      }
    }
  };
  walk(path.join(ROOT, "apps"));
  assert.deepEqual(offenders, []);
  // Nem reexportado pelo índice do pacote (o dashboard importa o índice).
  assert.ok(!/execution/.test(readFileSync(path.join(ROOT, "packages/contracts/src/index.ts"), "utf8")));
});

test("máquina de estados: terminais sem saída, cancelamento em todo estado ativo, nada pula a aprovação", () => {
  for (const state of TERMINAL_STATES) for (const to of EXECUTION_STATES) assert.equal(canTransition(state, to), false, `${state}→${to}`);
  for (const state of EXECUTION_STATES.filter((s) => !TERMINAL_STATES.has(s))) assert.ok(canTransition(state, "cancelled"), state);
  // Só uma aprovação consumida leva a `queued`, e só `queued` vem de `awaiting-approval`.
  for (const state of EXECUTION_STATES) {
    if (state !== "awaiting-approval") assert.equal(canTransition(state, "queued"), false, state);
    if (state !== "queued") assert.equal(canTransition(state, "preparing"), false, state);
  }
  assert.equal(canTransition("awaiting-approval", "running"), false);
  assert.equal(canTransition("running", "completed"), false, "resultado sempre passa pela validação");
  assert.equal(canTransition("failed", "queued"), false, "nada é retomado");
  // SR-5: reinício encerra tudo que estava ativo.
  for (const state of EXECUTION_STATES) {
    const after = stateAfterRestart(state);
    assert.ok(TERMINAL_STATES.has(after.state));
    assert.equal(after.reason, TERMINAL_STATES.has(state) ? null : "runtime-restarted");
    // B2: o mapeamento respeita a própria tabela de transições.
    if (!TERMINAL_STATES.has(state)) assert.ok(canTransition(state, after.state), `${state} → ${after.state} fora da tabela`);
  }
  assert.equal(stateAfterRestart("awaiting-approval").state, "cancelled", "nunca rodou");
  assert.equal(stateAfterRestart("running").state, "failed", "resultado desconhecido");
});

test("orçamentos Z23: cobrança antes da ação, estouro em cada dimensão, relógio que volta e sem modelo", () => {
  assert.deepEqual({ ...DEFAULT_EXECUTION_BUDGET }, { steps: 30, toolCalls: 60, sandboxRounds: 5, wallClockMs: 1_800_000, modelTokens: null });
  const t0 = 1_000_000;
  let usage = newBudgetUsage(t0);
  for (let i = 0; i < 60; i += 1) {
    const r = chargeBudget(DEFAULT_EXECUTION_BUDGET, usage, { kind: "tool-call" }, t0 + i);
    assert.ok(r.ok);
    usage = r.usage;
  }
  assert.deepEqual(chargeBudget(DEFAULT_EXECUTION_BUDGET, usage, { kind: "tool-call" }, t0 + 61), { ok: false, exceeded: "toolCalls" });
  let rounds = newBudgetUsage(t0);
  for (let i = 0; i < 5; i += 1) rounds = chargeBudget(DEFAULT_EXECUTION_BUDGET, rounds, { kind: "sandbox-round" }, t0).usage;
  assert.deepEqual(chargeBudget(DEFAULT_EXECUTION_BUDGET, rounds, { kind: "sandbox-round" }, t0), { ok: false, exceeded: "sandboxRounds" });
  assert.equal(chargeBudget(DEFAULT_EXECUTION_BUDGET, newBudgetUsage(t0), { kind: "step" }, t0 + 1_800_000).exceeded, "wallClockMs");
  assert.equal(chargeBudget(DEFAULT_EXECUTION_BUDGET, newBudgetUsage(t0), { kind: "step" }, t0 - 1).exceeded, "wallClockMs", "relógio voltou");
  assert.equal(chargeBudget(DEFAULT_EXECUTION_BUDGET, newBudgetUsage(t0), { kind: "step" }, Number.NaN).exceeded, "wallClockMs");
  assert.equal(chargeBudget(DEFAULT_EXECUTION_BUDGET, newBudgetUsage(t0), { kind: "model-tokens", tokens: 1 }, t0).exceeded, "modelTokens", "sem teto definido (Z9) nenhum token é permitido");
  const withModel = { ...DEFAULT_EXECUTION_BUDGET, modelTokens: 100 };
  assert.ok(chargeBudget(withModel, newBudgetUsage(t0), { kind: "model-tokens", tokens: 100 }, t0).ok);
  assert.equal(chargeBudget(withModel, newBudgetUsage(t0), { kind: "model-tokens", tokens: 101 }, t0).exceeded, "modelTokens");
  assert.equal(chargeBudget(withModel, newBudgetUsage(t0), { kind: "model-tokens", tokens: -5 }, t0).exceeded, "modelTokens");
});

const binding = (over = {}) => ({
  taskId: "task_11111111-1111-4111-8111-111111111111",
  planHash: "a".repeat(64),
  agentId: "code-reviewer",
  baseCommit: "b".repeat(40),
  tools: ["list_files", "read_file"],
  network: "none",
  limits: { cpus: 1, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 },
  restrictedGrants: [],
  imageDigest: `sha256:${"c".repeat(64)}`,
  commands: [],
  budget: DEFAULT_EXECUTION_BUDGET,
  ...over,
});
const hashOf = (b) => createHash("sha256").update(canonicalExecutionBinding(b)).digest("hex");

test("vínculo da aprovação (Z21): ordem das chaves não importa; QUALQUER campo alterado muda o hash", () => {
  const base = hashOf(binding());
  const reordered = Object.fromEntries(Object.entries(binding()).reverse());
  assert.equal(hashOf(reordered), base);
  const changes = {
    taskId: "task_22222222-2222-4222-8222-222222222222", planHash: "d".repeat(64), agentId: "security-reviewer", baseCommit: "e".repeat(40),
    tools: ["read_file"], limits: { cpus: 2, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 }, restrictedGrants: [".github/workflows/ci.yml"],
    imageDigest: `sha256:${"f".repeat(64)}`, commands: [["npm", "test"]], budget: { ...DEFAULT_EXECUTION_BUDGET, toolCalls: 61 },
  };
  assert.deepEqual(Object.keys(changes).sort(), EXECUTION_BINDING_FIELDS.filter((f) => f !== "network").sort(), "todo campo variável testado");
  for (const [field, value] of Object.entries(changes)) assert.notEqual(hashOf(binding({ [field]: value })), base, field);
  // Campos fora do contrato, digest inválido, rede e comandos malformados são recusados.
  assert.throws(() => canonicalExecutionBinding({ ...binding(), extra: 1 }), ExecutionContractError);
  const { imageDigest, ...missing } = binding();
  void imageDigest;
  assert.throws(() => canonicalExecutionBinding(missing), ExecutionContractError);
  assert.throws(() => canonicalExecutionBinding(binding({ imageDigest: "node:24" })), ExecutionContractError);
  assert.throws(() => canonicalExecutionBinding(binding({ network: "bridge" })), ExecutionContractError);
  assert.throws(() => canonicalExecutionBinding(binding({ commands: [[]] })), ExecutionContractError);
  assert.throws(() => canonicalExecutionBinding(binding({ limits: { cpus: Number.POSITIVE_INFINITY } })), ExecutionContractError);
});

test("processo filho (Z19): ambiente só com a lista fechada; tokens e chaves nunca passam", () => {
  const parent = {
    PATH: "C:\\Windows", Path: "C:\\x", SystemRoot: "C:\\Windows", TEMP: "C:\\t", AGENTES_RUNTIME_TOKEN: "segredo", AGENTES_RUNTIME_WRITE_TOKEN: "segredo",
    ANTHROPIC_API_KEY: "segredo", OPENAI_API_KEY: "segredo", GITHUB_TOKEN: "segredo", NODE_OPTIONS: "--require x", HOME: "C:\\u", AGENTES_RUNTIME_DATA_DIR: "C:\\d",
  };
  const env = childEnvironment(parent);
  for (const key of Object.keys(env)) assert.ok(CHILD_ENV_ALLOWLIST.includes(key), key);
  assert.ok(!JSON.stringify(env).includes("segredo"));
  assert.equal(env.NODE_OPTIONS, undefined, "NODE_OPTIONS permitiria carregar código no filho");
  assert.equal(env.SYSTEMROOT, "C:\\Windows");
});

test("mensagens do filho: esquema estrito (dado não confiável)", () => {
  const ok = parseChildMessage(JSON.stringify({ type: "tool-request", callId: "call_0123456789abcdef", tool: "read_file", args: { path: "docs/a.md" } }));
  assert.equal(ok.type, "tool-request");
  assert.ok(Object.isFrozen(ok));
  assert.equal(parseChildMessage('{"type":"done","reason":"finished"}').type, "done");
  for (const raw of [
    "não é json", "null", "[]", '{"type":"exec","cmd":"rm -rf /"}',
    JSON.stringify({ type: "tool-request", callId: "call_0123456789abcdef", tool: "read_file", args: { path: "x" }, approve: true }),
    JSON.stringify({ type: "tool-request", callId: "x", tool: "read_file", args: {} }),
    JSON.stringify({ type: "tool-request", callId: "call_0123456789abcdef", tool: "Read-File", args: {} }),
    JSON.stringify({ type: "tool-request", callId: "call_0123456789abcdef", tool: "read_file", args: { path: 1 } }),
    JSON.stringify({ type: "tool-request", callId: "call_0123456789abcdef", tool: "read_file", args: { path: "x".repeat(16 * 1024 + 1) } }),
    '{"type":"tool-request","callId":"call_0123456789abcdef","tool":"read_file","args":{"__proto__":{"x":"1"}}}',
    JSON.stringify({ type: "step", summary: "x".repeat(501) }),
    JSON.stringify({ type: "done", reason: "approved-myself" }),
    "x".repeat(64 * 1024 + 1),
  ]) assert.throws(() => parseChildMessage(raw), ExecutionContractError, raw.slice(0, 60));
});

test("revisão da PR #3, B4: limite da mensagem do filho é em BYTES UTF-8, não em unidades UTF-16", async () => {
  const { parseChildMessage, MAX_CHILD_MESSAGE_BYTES } = await import("../packages/contracts/src/execution.ts");
  // "€" ocupa 1 unidade UTF-16 e 3 bytes: cabe pelo .length e pelos limites de campo, passa do limite em bytes.
  const big = "€".repeat(10_000);
  const euros = JSON.stringify({ type: "tool-request", callId: "call_0123456789abcdef", tool: "read_file", args: { a: big, b: big, c: big, d: big } });
  assert.ok(euros.length <= MAX_CHILD_MESSAGE_BYTES && new TextEncoder().encode(euros).length > MAX_CHILD_MESSAGE_BYTES);
  const ascii = JSON.stringify({ type: "tool-request", callId: "call_0123456789abcdef", tool: "read_file", args: { a: "x".repeat(10_000) } });
  assert.equal(parseChildMessage(ascii).type, "tool-request", "controle: mesma forma, dentro do limite");
  assert.throws(() => parseChildMessage(euros), /fora do contrato/);
});

test("utf8ByteLength igual ao TextEncoder (ASCII, 2, 3 e 4 bytes, surrogates soltos)", async () => {
  const { utf8ByteLength } = await import("../packages/contracts/src/execution.ts");
  for (const text of ["", "abc", "ção", "€", "😀", "a😀b", "\uD800", "\uDC00x", "\uD800\uD800\uDC00", "x".repeat(1000) + "€😀"]) {
    assert.equal(utf8ByteLength(text), new TextEncoder().encode(text).length, JSON.stringify(text));
  }
});
