/**
 * 5B.4 (Z19) + M3 (Adendo 3): processo filho REAL do laço. Ambiente sem tokens nem
 * NODE_OPTIONS e sem o nome da conta, argumentos fixos com `--permission`, linha acima do
 * limite cortada antes do parse, `kill` efetivo, órfão encerrado quando o runtime morre,
 * sonda adversarial (disco, segredos, subprocessos, workers, rede) e a recusa do
 * Coordinator a lançar enquanto a rede do filho não for isolada (Node 24).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createApprovalService } from "../src/approval/approvalService.ts";
import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createExecutionCoordinator, ExecutionError } from "../src/execution/coordinator.ts";
import { createProcessLauncher, fullyIsolated, PROCESS_LAUNCHER_ISOLATION } from "../src/execution/loopProcess.ts";
import type { LoopHandle } from "../src/execution/loopProcess.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
/** Leitura permitida ao filho: só os módulos que os programas de teste importam. */
const READS = [path.join(FIXTURES, "loopWire.ts"), path.join(DEFAULT_REPO_ROOT, "apps/runtime/src/execution/loopClient.ts")];
const launcherFor = (program: string) => createProcessLauncher(path.join(FIXTURES, program), PARENT_ENV, process.execPath, READS);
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
  const handle = launcherFor("loopReport.ts").launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"1".repeat(32)}`, bindingHash: "a".repeat(64) });
  assert.ok(await waitFor(() => lines.length >= 2, 15_000), "relatório e pedido de ferramenta");
  const report = JSON.parse(JSON.parse(lines[0]!).summary) as { user: string | null; values: string; env: string[]; flags: string[]; cwd: string };
  // O nome da conta e o da PASTA do perfil podem diferir (ex.: conta "X Y", pasta "Micro"): confere os dois.
  const markers = [userInfo().username, path.basename(homedir()), homedir(), tmpdir()].map((value) => value.toLowerCase());
  if (process.env.SYSTEMROOT !== undefined) {
    assert.equal(report.user, "agentes-loop", "identidade da conta não chega ao filho");
    // Pastas temporárias e perfil OPACOS (resíduo de 2026-12-23 corrigido).
    for (const marker of markers) {
      assert.ok(!report.values.toLowerCase().includes(marker), `caminho com dado da conta (${marker}): ${report.values}`);
      assert.ok(!report.cwd.toLowerCase().includes(marker), "cwd sem dado da conta");
    }
  }
  // Lista fechada do contrato + as obrigatórias do libuv no Windows, com valores neutros.
  const allowed = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG", "HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "USERDOMAIN", "USERNAME", "USERPROFILE"];
  for (const key of report.env) assert.ok(allowed.includes(key), `variável inesperada no filho: ${key}`);
  assert.ok(!report.env.includes("NODE_OPTIONS") && !report.env.some((key) => key.startsWith("AGENTES_")));
  assert.ok(!lines.join("\n").includes(TOKEN), "o valor do token nunca aparece no filho");
  assert.ok(report.flags.includes("--disallow-code-generation-from-strings"));
  assert.ok(report.flags.includes("--permission"), "modelo de permissões do Node ligado (M3)");
  assert.ok(!report.flags.some((flag) => ["--allow-fs-write", "--allow-child-process", "--allow-worker", "--allow-addons", "--allow-wasi"].includes(flag)), "nenhuma permissão além da leitura dos módulos");
  assert.ok(!report.flags.some((arg) => arg.startsWith("--inspect") || arg.startsWith("--require") || arg.startsWith("--import")));
  assert.ok(!path.resolve(report.cwd).toLowerCase().startsWith(DEFAULT_REPO_ROOT.toLowerCase()), "fora do repositório");
  const toolRequest = JSON.parse(lines[1]!) as { callId: string };
  handle.send({ type: "tool-result", callId: toolRequest.callId, ok: true, data: "conteúdo" });
  assert.ok(await waitFor(() => lines.length >= 4, 10_000));
  assert.equal(JSON.parse(lines[2]!).summary, "untrusted:true", "o cliente marca todo resultado como não confiável (SR-3)");
  assert.deepEqual(JSON.parse(lines[3]!), { type: "done", reason: "finished" });
  handle.kill();
  await exited;
});

test("5B.4: linha acima de MAX_CHILD_MESSAGE_BYTES é cortada antes do parse (sinal null) e kill encerra o filho", async () => {
  const handle = launcherFor("loopFlood.ts").launch();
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

test("M3: com o lançador REAL (rede não isolada no Node 24) o Coordinator recusa aprovar e nada é lançado (fail-closed)", async () => {
  assert.equal(PROCESS_LAUNCHER_ISOLATION.network, false);
  assert.equal(PROCESS_LAUNCHER_ISOLATION.signals, false);
  assert.equal(fullyIsolated({ ...PROCESS_LAUNCHER_ISOLATION, network: true }), false, "rede sozinha não basta: sinais também");
  assert.equal(fullyIsolated(PROCESS_LAUNCHER_ISOLATION), false);
  const catalog = loadRuntimeCatalog(DEFAULT_REPO_ROOT);
  const codes = new Map<string, string>();
  const files = [{ path: "README.md", data: Buffer.from("leia-me"), executable: false }];
  let launched = 0;
  const real = launcherFor("loopReport.ts");
  const coordinator = createExecutionCoordinator({
    approvals: createApprovalService(catalog.ids),
    engine: createPermissionEngine(catalog.agents, { isolationEnabled: false }),
    accessModeOf: (id) => catalog.get(id)?.accessMode,
    // Portão aberto SÓ aqui: prova que, mesmo com ele aberto, o isolamento incompleto bloqueia.
    gate: { realExecution: true, s20Stage: "write" },
    taskInfo: () => ({ state: "planned", agentIds: ["security-reviewer"], planHash: createHash("sha256").update("p").digest("hex") }),
    baseCommit: () => "c".repeat(40),
    workspace: (agentId, baseCommit) => ({ files, manifest: { baseCommit, agentId, entries: [{ path: "README.md", sha256: createHash("sha256").update("leia-me").digest("hex"), size: 7, executable: false }], excluded: [] } }),
    launcher: { isolation: real.isolation, launch: () => ((launched += 1), real.launch()) },
    sandbox: null,
    announceCode: (id, code) => void codes.set(id, code),
  });
  await coordinator.recover();
  const prepared = coordinator.prepare("conv-e2e", "task-e2e", "security-reviewer");
  assert.throws(() => coordinator.approve(prepared.executionId, { bindingHash: prepared.bindingHash, code: codes.get(prepared.executionId)! }), (error: unknown) => error instanceof ExecutionError && error.code === "isolation-unavailable" && error.status === 423);
  assert.equal(coordinator.get(prepared.executionId).state, "awaiting-approval");
  assert.equal(launched, 0, "nenhum processo lançado");
});

test("M3 (sonda adversarial, processo real): sem ler segredos nem o repositório, sem escrever, sem subprocessos/workers; a REDE continua aberta (lacuna medida)", async () => {
  const handle = launcherFor("loopProbe.ts").launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"3".repeat(32)}`, bindingHash: "c".repeat(64) });
  assert.ok(await waitFor(() => lines.length >= 1, 15_000), "relatório da sonda");
  const report = JSON.parse(JSON.parse(lines[0]!).summary) as Record<string, string>;
  for (const key of ["lerSegredo", "listarRepo", "escrever", "spawn", "exec", "fork", "worker", "binding"]) assert.equal(report[key], "ERR_ACCESS_DENIED", `${key}: ${report[key]}`);
  assert.equal(report.tcp, "permitido", "Node 24 não restringe rede: por isso isolation.network = false e o Coordinator recusa lançar");
  // Lacuna medida (revisão M3, Alta): sinais e prioridade de outros processos da conta.
  assert.equal(report.prioridade, "permitido");
  assert.equal(report.sinalZero, "permitido");
  assert.equal(PROCESS_LAUNCHER_ISOLATION.signals, false, "por isso o lançador declara sinais NÃO isolados");
  handle.kill();
  await exited;
});

test("ordem exit/close (achado 2): `done` escrito logo antes de sair SEMPRE chega antes do fim do processo", async () => {
  for (let i = 0; i < 15; i += 1) {
    const handle = launcherFor("loopDoneExit.ts").launch();
    const { lines, exited } = collect(handle);
    let linesAtExit = -1;
    handle.onExit(() => void (linesAtExit = lines.length));
    handle.send({ type: "start", executionId: `exec_${"4".repeat(32)}`, bindingHash: "d".repeat(64) });
    await exited;
    assert.equal(linesAtExit, 1, `rodada ${i}: ${JSON.stringify(lines)}`);
    assert.deepEqual(JSON.parse(lines[0]!), { type: "done", reason: "finished" });
  }
});

test("cancelamento com o lançador real derruba o processo filho", async () => {
  const handle = launcherFor("loopHang.ts").launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"2".repeat(32)}`, bindingHash: "b".repeat(64) });
  assert.ok(await waitFor(() => lines.length > 0, 15_000));
  const pid = handle.pid!;
  handle.kill();
  await exited;
  assert.ok(await waitFor(() => !alive(pid), 5_000));
});

test("M3 (revisão, Baixa): caminhos de leitura do filho são MÓDULOS absolutos — nunca raiz, diretório, `..`, curinga ou controle", () => {
  const program = path.join(FIXTURES, "loopReport.ts");
  for (const bad of ["C:\\", "/", DEFAULT_REPO_ROOT, `${FIXTURES}${path.sep}..${path.sep}..${path.sep}x.ts`, "relativo.ts", `${program}?`, `${program};C:\\`, `${program}\u0000`, "C:\\a\\*.ts", "C:\\a,b.ts"]) {
    assert.throws(() => createProcessLauncher(program, PARENT_ENV, process.execPath, [bad]), /inválido/, JSON.stringify(bad));
  }
  assert.ok(createProcessLauncher(program, PARENT_ENV, process.execPath, READS));
});
