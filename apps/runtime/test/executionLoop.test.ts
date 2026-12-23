/**
 * 5B.4 (Z19): processo filho REAL do laço. Ambiente sem tokens nem NODE_OPTIONS,
 * argumentos do Node fixos, diretório temporário, linha acima do limite cortada antes
 * do parse, `kill` efetivo, órfão encerrado quando o runtime morre, e uma execução
 * ponta a ponta pelo Coordinator com o lançador real (portão aberto SÓ neste teste).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createApprovalService } from "../src/approval/approvalService.ts";
import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createExecutionCoordinator } from "../src/execution/coordinator.ts";
import { createProcessLauncher } from "../src/execution/loopProcess.ts";
import type { LoopHandle } from "../src/execution/loopProcess.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const TOKEN = "segredo-do-runtime-que-nunca-passa-0123456789";
const PARENT_ENV = {
  PATH: process.env.PATH ?? process.env.Path,
  SYSTEMROOT: process.env.SYSTEMROOT,
  TEMP: process.env.TEMP,
  AGENTES_RUNTIME_TOKEN: TOKEN,
  AGENTES_RUNTIME_WRITE_TOKEN: TOKEN,
  ANTHROPIC_API_KEY: TOKEN,
  NODE_OPTIONS: "--require /tmp/malicioso.js",
  GITHUB_TOKEN: TOKEN,
};

function collect(handle: LoopHandle): { lines: (string | null)[]; exited: Promise<number | null> } {
  const lines: (string | null)[] = [];
  handle.onLine((line) => lines.push(line));
  const exited = new Promise<number | null>((resolve) => handle.onExit(resolve));
  return { lines, exited };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (condition: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return condition();
};

test("Z19: o filho recebe só a lista fechada de variáveis, argumentos fixos e cwd temporário; nenhum token", async () => {
  const handle = createProcessLauncher(path.join(FIXTURES, "loopReport.ts"), PARENT_ENV, process.execPath).launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"1".repeat(32)}`, bindingHash: "a".repeat(64) });
  assert.ok(await waitFor(() => lines.length >= 2, 15_000), "relatório e pedido de ferramenta");
  const report = JSON.parse(JSON.parse(lines[0]!).summary) as { user: string | null; profile: string | null; env: string[]; execArgv: string[]; cwd: string };
  if (process.env.SYSTEMROOT !== undefined) {
    assert.equal(report.user, "agentes-loop", "identidade da conta não chega ao filho");
    assert.equal(path.resolve(report.profile!).toLowerCase(), path.resolve(tmpdir()).toLowerCase());
  }
  // Lista fechada do contrato + as obrigatórias do libuv no Windows, com valores neutros.
  const allowed = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG", "HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME", "USERPROFILE"];
  for (const key of report.env) assert.ok(allowed.includes(key), `variável inesperada no filho: ${key}`);
  assert.ok(!report.env.includes("NODE_OPTIONS") && !report.env.some((key) => key.startsWith("AGENTES_")));
  assert.ok(!lines.join("\n").includes(TOKEN), "o valor do token nunca aparece no filho");
  assert.ok(report.execArgv.includes("--disallow-code-generation-from-strings"));
  assert.ok(!report.execArgv.some((arg) => arg.startsWith("--inspect") || arg.startsWith("--require") || arg.startsWith("--import")));
  assert.equal(path.resolve(report.cwd).toLowerCase(), path.resolve(tmpdir()).toLowerCase(), "fora do repositório");
  const toolRequest = JSON.parse(lines[1]!) as { callId: string };
  handle.send({ type: "tool-result", callId: toolRequest.callId, ok: true, data: "conteúdo" });
  assert.ok(await waitFor(() => lines.length >= 4, 10_000));
  assert.equal(JSON.parse(lines[2]!).summary, "untrusted:true", "o cliente marca todo resultado como não confiável (SR-3)");
  assert.deepEqual(JSON.parse(lines[3]!), { type: "done", reason: "finished" });
  handle.kill();
  await exited;
});

test("5B.4: linha acima de MAX_CHILD_MESSAGE_BYTES é cortada antes do parse (sinal null) e kill encerra o filho", async () => {
  const handle = createProcessLauncher(path.join(FIXTURES, "loopFlood.ts"), PARENT_ENV, process.execPath).launch();
  const { lines, exited } = collect(handle);
  assert.ok(await waitFor(() => lines.length > 0, 15_000));
  assert.deepEqual(lines, [null]);
  const pid = handle.pid!;
  assert.ok(alive(pid));
  handle.kill();
  await exited;
  assert.ok(await waitFor(() => !alive(pid), 5_000), "processo encerrado");
});

test("5B.4: runtime morto sem limpar → o filho percebe o stdin fechado e encerra (sem órfão)", async () => {
  const run = spawnSync(process.execPath, [path.join(FIXTURES, "orphanParent.ts")], { encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH ?? process.env.Path ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "" } });
  const pid = Number(run.stdout.trim());
  assert.ok(Number.isSafeInteger(pid) && pid > 0, `pid do filho: ${run.stdout} ${run.stderr}`);
  assert.ok(await waitFor(() => !alive(pid), 10_000), "o filho órfão não sobrevive ao runtime");
});

test("ponta a ponta com o lançador real: aprovação → processo filho → ferramenta pelo motor → completed", async () => {
  const catalog = loadRuntimeCatalog(DEFAULT_REPO_ROOT);
  const codes = new Map<string, string>();
  const files = [{ path: "README.md", data: Buffer.from("leia-me"), executable: false }];
  const coordinator = createExecutionCoordinator({
    approvals: createApprovalService(catalog.ids),
    engine: createPermissionEngine(catalog.agents, { isolationEnabled: false }),
    accessModeOf: (id) => catalog.get(id)?.accessMode,
    // Portão aberto SÓ aqui, com programa de teste determinístico: validação em modo controlado.
    gate: { realExecution: true },
    taskInfo: () => ({ state: "planned", agentIds: ["security-reviewer"], planHash: createHash("sha256").update("p").digest("hex") }),
    baseCommit: () => "c".repeat(40),
    workspace: (agentId, baseCommit) => ({ files, manifest: { baseCommit, agentId, entries: [{ path: "README.md", sha256: createHash("sha256").update("leia-me").digest("hex"), size: 7, executable: false }], excluded: [] } }),
    launcher: createProcessLauncher(path.join(FIXTURES, "loopReport.ts"), PARENT_ENV, process.execPath),
    sandbox: null,
    announceCode: (id, code) => void codes.set(id, code),
  });
  const prepared = coordinator.prepare("conv-e2e", "task-e2e", "security-reviewer");
  coordinator.approve(prepared.executionId, { bindingHash: prepared.bindingHash, code: codes.get(prepared.executionId)! });
  assert.ok(await waitFor(() => coordinator.get(prepared.executionId).state === "completed", 20_000), `estado: ${coordinator.get(prepared.executionId).state}`);
  const done = coordinator.get(prepared.executionId);
  assert.deepEqual(done.usage, { steps: 2, toolCalls: 1, sandboxRounds: 0 });
  assert.equal(done.result!.changedFiles, 0);
});

test("cancelamento com o lançador real derruba o processo filho", async () => {
  const handle = createProcessLauncher(path.join(FIXTURES, "loopHang.ts"), PARENT_ENV, process.execPath).launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"2".repeat(32)}`, bindingHash: "b".repeat(64) });
  assert.ok(await waitFor(() => lines.length > 0, 15_000));
  const pid = handle.pid!;
  handle.kill();
  await exited;
  assert.ok(await waitFor(() => !alive(pid), 5_000));
});
