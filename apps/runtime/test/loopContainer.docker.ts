/**
 * Adendo 4 §2–§5 (Docker REAL): lançador do laço em contêiner sem rede, com namespace de
 * PIDs próprio. Prova, no ambiente correspondente, o que o processo local não garante:
 * o laço não encerra o runtime, não sinaliza processos do host, não alcança rede (com
 * controle POSITIVO: o mesmo alvo é alcançável por um contêiner COM rede), não lê nem
 * escreve fora de /loop, não cria descendentes, não vê a identidade do host; o cancelamento
 * é confirmado pelo motor; e o Coordinator (portão aberto SÓ aqui) completa uma execução
 * ponta a ponta com esse lançador. Roda com `npm run test:sandbox` (não no `npm test`).
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, hostname, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createApprovalService } from "../src/approval/approvalService.ts";
import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createExecutionCoordinator } from "../src/execution/coordinator.ts";
import { fullyIsolated } from "../src/execution/loopProcess.ts";
import type { LoopHandle } from "../src/execution/loopProcess.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";
import { CONTAINER_LAUNCHER_ISOLATION, createContainerLauncher, LOOP_CONTAINER_HOSTNAME, LOOP_HARDENING_ARGS, LOOP_ISOLATION_PROBE, loopMountArg, parseIsolationProbe, probeLoopIsolation } from "../src/sandbox/loopContainer.ts";
import { SANDBOX_TEST_IMAGE } from "./fixtures/sandboxImage.ts";

const IMAGE = SANDBOX_TEST_IMAGE;
const RUNTIME_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIRE = ["test/fixtures/loopWire.ts", "src/execution/loopClient.ts"];

const docker = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8", windowsHide: true, timeout: 60_000 });
const loopContainers = (): string => docker("ps", "--all", "--quiet", "--filter", "label=agentes.role=loop").stdout.trim();

function collect(handle: LoopHandle) {
  const lines: (string | null)[] = [];
  handle.onLine((line) => lines.push(line));
  const exited = new Promise<number | null>((resolve) => handle.onExit(resolve));
  return { lines, exited };
}

const until = async (condition: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end && !condition()) await new Promise((resolve) => setTimeout(resolve, 100));
  return condition();
};

test("pré-condição: motor e imagem fixada disponíveis; isolamento declarado completo SÓ para este lançador", () => {
  assert.equal(docker("image", "inspect", IMAGE, "--format", "{{.Id}}").status, 0, "imagem de teste ausente (sem pull)");
  assert.equal(fullyIsolated(CONTAINER_LAUNCHER_ISOLATION), true);
  assert.equal(loopContainers(), "", "nenhum contêiner do laço sobrando de antes");
});

test("vulnerabilidade Alta (Adendo 4 §2): o laço tenta ENCERRAR quem o lançou — com processo local o runtime morre; em contêiner, sobrevive", () => {
  const harness = path.join(RUNTIME_ROOT, "test/fixtures/killHarness.ts");
  // Reprodução (controle positivo): processo local, mesmo token de usuário → TerminateProcess no runtime.
  const local = spawnSync(process.execPath, [harness, "processo"], { encoding: "utf8", timeout: 30_000, windowsHide: true });
  assert.ok(!local.stdout.includes("runtime-vivo"), `o runtime descartável deveria ter sido encerrado: ${local.stdout}`);
  assert.notEqual(local.status, 0);
  // Correção: o mesmo programa em contêiner (namespace de PIDs próprio) não alcança o runtime.
  const contained = spawnSync(process.execPath, [harness, "conteiner", IMAGE], { encoding: "utf8", timeout: 60_000, windowsHide: true });
  assert.match(contained.stdout, /runtime-vivo/, `runtime encerrado pelo laço em contêiner: ${contained.stdout}${contained.stderr}`);
  assert.equal(contained.status, 0);
  assert.match(contained.stdout, /"type":"done"/, "o laço rodou até o fim (a tentativa não teve efeito fora do contêiner)");
});

test("isolamento (§5): sem rede (com controle positivo), sem sinais ao host, sem disco fora de /loop, sem descendentes, sem identidade do host", async () => {
  // Alvo no host: servidor TCP de teste. Controle POSITIVO: um contêiner COM rede alcança ao menos um alvo.
  const server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const port = (server.address() as { port: number }).port;
  const candidates = ["host.docker.internal", "192.168.65.254", "172.17.0.1"];
  const reachable = candidates.filter((host) => {
    const probe = docker("run", "--rm", "--network", "bridge", "--entrypoint", "node", IMAGE, "-e", `require("net").connect({host:${JSON.stringify(host)},port:${port},timeout:3000}).on("connect",()=>process.exit(0)).on("error",()=>process.exit(1)).on("timeout",()=>process.exit(2))`);
    return probe.status === 0;
  });
  assert.ok(reachable.length > 0, "controle positivo: nenhum alvo do host alcançável nem COM rede — o teste negativo não provaria nada");

  const root = mkdtempSync(path.join(tmpdir(), "agentes-probe-"));
  try {
    for (const file of [...WIRE, "test/fixtures/loopIsolationProbe.ts"]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      copyFileSync(path.join(RUNTIME_ROOT, file), path.join(root, file));
    }
    writeFileSync(path.join(root, "test/fixtures/probeConfig.mjs"), `export const HOST_PID = ${process.pid};\nexport const TARGETS = ${JSON.stringify(reachable.map((host) => ({ host, port })))};\n`);
    const launcher = await createContainerLauncher({ image: IMAGE, root, program: "test/fixtures/loopIsolationProbe.ts", modules: [...WIRE, "test/fixtures/probeConfig.mjs"] });
    const handle = launcher.launch();
    const { lines, exited } = collect(handle);
    handle.send({ type: "start", executionId: `exec_${"a".repeat(32)}`, bindingHash: "a".repeat(64) });
    assert.ok(await until(() => lines.length >= 2, 60_000), "relatório da sonda");
    const report = JSON.parse(JSON.parse(lines[0]!).summary) as Record<string, unknown>;
    // Rede: os MESMOS alvos alcançáveis com rede falham aqui; DNS falha; só loopback.
    for (const host of reachable) assert.notEqual(report[`tcp:${host}`], "permitido", `rede alcançou ${host}`);
    assert.notEqual(report.dns, "permitido");
    assert.deepEqual(report.interfaces, ["lo"]);
    // Sinais: o processo de teste (host) é invisível; só o próprio processo é sinalizável.
    assert.equal(report.sinalProcessoDoTeste === "permitido" && process.pid !== report.proprioPid, false, "sinalizou um pid do host");
    // No namespace do contêiner só existe o próprio processo (pid 1) e suas threads (ids
    // pequenos, alocados em sequência e limitados por --pids-limit); nenhum pid do host.
    const visible = report.pidsSinalizaveis as number[];
    // PID 1 é o supervisor `sh` (teto de vida fora do Node); o laço é um pid pequeno do MESMO namespace.
    assert.ok((report.proprioPid as number) > 1 && (report.proprioPid as number) < 1000, `pid do laço: ${String(report.proprioPid)}`);
    assert.ok(visible.includes(1) && visible.every((pid) => pid < 1000) && !visible.includes(process.pid), `pids sinalizáveis: ${visible.join(",")}`);
    assert.equal(report.sinalProcessoDoTeste, "ESRCH", "o pid do processo de teste não existe para o laço");
    // Disco e descendentes.
    for (const key of ["lerEtc", "lerMountinfo", "lerProc1", "escreverTmp", "escreverLoop", "spawn", "worker"]) assert.equal(report[key], "ERR_ACCESS_DENIED", `${key}: ${String(report[key])}`);
    // Identidade: nada do host.
    const host = [userInfo().username, path.basename(homedir()), hostname(), homedir()].map((value) => value.toLowerCase());
    const text = JSON.stringify({ argv: report.argv, cwd: report.cwd, env: report.env, hostname: report.hostname }).toLowerCase();
    for (const marker of host) assert.ok(!text.includes(marker), `dado do host visível no laço: ${marker}`);
    assert.equal(report.hostname, LOOP_CONTAINER_HOSTNAME);
    assert.equal(report.uid, 10001);
    assert.ok((report.argv as string[]).slice(1).every((arg) => arg.startsWith("/loop/")));
    assert.ok(!(report.env as string[]).some((key) => /TOKEN|KEY|SECRET|AGENTES_/i.test(key)), "nenhuma variável sensível");
    assert.deepEqual(JSON.parse(lines[1]!), { type: "done", reason: "finished" });
    // Como no Coordinator: depois do `done`, o runtime encerra o laço (o cliente não sai sozinho).
    handle.kill();
    await exited;
    assert.equal(loopContainers(), "", "contêiner removido e conferido antes do fim informado");
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("cancelamento (§3): kill durante a execução → contêiner parado e removido ANTES de o fim ser informado; repetido = idempotente", async () => {
  const launcher = await createContainerLauncher({ image: IMAGE, root: RUNTIME_ROOT, program: "test/fixtures/loopHang.ts", modules: WIRE });
  const handle = launcher.launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"b".repeat(32)}`, bindingHash: "b".repeat(64) });
  assert.ok(await until(() => lines.length > 0, 60_000), "laço em execução");
  assert.notEqual(loopContainers(), "", "contêiner vivo");
  let exitedAt = 0;
  void exited.then(() => (exitedAt = Date.now()));
  handle.kill();
  handle.kill();
  await exited;
  assert.ok(exitedAt > 0);
  assert.equal(loopContainers(), "", "nada sobra quando o fim é informado");
});

test("revisão de processos M1: kill IMEDIATO (durante a criação) → o fim só vem com o contêiner removido; nada sobra depois", async () => {
  const launcher = await createContainerLauncher({ image: IMAGE, root: RUNTIME_ROOT, program: "test/fixtures/loopHang.ts", modules: WIRE });
  for (let i = 0; i < 3; i += 1) {
    const handle = launcher.launch();
    const { exited } = collect(handle);
    handle.send({ type: "start", executionId: `exec_${"c".repeat(32)}`, bindingHash: "c".repeat(64) });
    handle.kill();
    await exited;
    assert.equal(loopContainers(), "", `tentativa ${i}: nenhum contêiner quando o fim é informado`);
  }
  // O motor poderia concluir uma criação atrasada: confere de novo depois de um intervalo.
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  assert.equal(loopContainers(), "", "nenhum contêiner 'Created' sobrando");
});

test("revisão de processos M2: laço que nunca termina e ninguém para → o teto de vida (PID 1 supervisor, fora do Node) o derruba e o --rm remove", async () => {
  const launcher = await createContainerLauncher({ image: IMAGE, root: RUNTIME_ROOT, program: "test/fixtures/loopHang.ts", modules: WIRE, lifetimeSeconds: 4 });
  const handle = launcher.launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"d".repeat(32)}`, bindingHash: "d".repeat(64) });
  assert.ok(await until(() => lines.length > 0, 60_000), "laço em execução");
  const started = Date.now();
  const code = await exited; // sem kill(): só o teto encerra
  assert.ok(Date.now() - started < 30_000, "encerrado pelo teto");
  assert.equal(code, 137, "SIGKILL do teto");
  assert.equal(loopContainers(), "", "removido");
});

test("revisão de processos M2 (adversário): laço que tenta matar TODO pid visível (inclusive o supervisor) não escapa do teto", async () => {
  const launcher = await createContainerLauncher({ image: IMAGE, root: RUNTIME_ROOT, program: "test/fixtures/loopKillAll.ts", modules: WIRE, lifetimeSeconds: 5 });
  const handle = launcher.launch();
  const { lines, exited } = collect(handle);
  handle.send({ type: "start", executionId: `exec_${"e".repeat(32)}`, bindingHash: "e".repeat(64) });
  assert.ok(await until(() => lines.length > 0, 60_000), "laço em execução");
  const started = Date.now();
  const code = await exited;
  assert.ok(Date.now() - started < 30_000, "o supervisor sobreviveu e aplicou o teto");
  assert.equal(code, 137);
  assert.equal(loopContainers(), "", "removido");
});

test("ponta a ponta (portão aberto SÓ neste teste): Coordinator aceita o lançador isolado e completa com ferramenta pelo motor", async () => {
  const catalog = loadRuntimeCatalog(DEFAULT_REPO_ROOT);
  const codes = new Map<string, string>();
  const files = [{ path: "README.md", data: Buffer.from("leia-me"), executable: false }];
  const coordinator = createExecutionCoordinator({
    approvals: createApprovalService(catalog.ids),
    engine: createPermissionEngine(catalog.agents, { isolationEnabled: false }),
    accessModeOf: (id) => catalog.get(id)?.accessMode,
    gate: { realExecution: true, s20Stage: "write" },
    taskInfo: () => ({ state: "planned", agentIds: ["security-reviewer"], planHash: createHash("sha256").update("p").digest("hex") }),
    baseCommit: () => "c".repeat(40),
    workspace: (agentId, baseCommit) => ({ files, manifest: { baseCommit, agentId, entries: [{ path: "README.md", sha256: createHash("sha256").update("leia-me").digest("hex"), size: 7, executable: false }], excluded: [] } }),
    launcher: await createContainerLauncher({ image: IMAGE, root: RUNTIME_ROOT, program: "test/fixtures/loopReport.ts", modules: WIRE }),
    sandbox: null,
    announceCode: (id, code) => void codes.set(id, code),
  });
  await coordinator.recover();
  const prepared = coordinator.prepare("conv-iso", "task-iso", "security-reviewer");
  coordinator.approve(prepared.executionId, { bindingHash: prepared.bindingHash, code: codes.get(prepared.executionId)! });
  assert.ok(await until(() => ["completed", "failed", "cancelled"].includes(coordinator.get(prepared.executionId).state), 90_000), `estado: ${coordinator.get(prepared.executionId).state}`);
  const done = coordinator.get(prepared.executionId);
  assert.deepEqual([done.state, done.reason], ["completed", null], JSON.stringify(done.history));
  assert.deepEqual(done.usage, { steps: 2, toolCalls: 1, sandboxRounds: 0 });
  assert.equal(loopContainers(), "");
});

test("sondagem do isolamento (Docker real): o lançador declara o que MEDIU; rede ligada, PID do host, raiz ou /loop graváveis são detectados", async (t) => {
  const measured = await probeLoopIsolation(IMAGE);
  assert.equal(fullyIsolated(measured), true, JSON.stringify(measured));
  const launcher = await createContainerLauncher({ image: IMAGE, root: RUNTIME_ROOT, program: WIRE[0] as string, modules: WIRE.slice(1) });
  assert.deepEqual(launcher.isolation, measured, "a fábrica usa a medição, não a constante");
  // Controles negativos: o MESMO script, com uma proteção a menos, tem de ser reprovado.
  const empty = mkdtempSync(path.join(tmpdir(), "agentes-probe-test-"));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  // Cada controle usa o MESMO bind somente leitura do laço; só a proteção sob teste muda.
  const run = (replace: (args: string[]) => string[]) => {
    const result = docker("run", "--rm", "--pull", "never", "--label", "agentes.sandbox=1", "--label", "agentes.role=loop-probe", ...replace([...LOOP_HARDENING_ARGS, "--mount", loopMountArg(empty)]), "--entrypoint", "sh", IMAGE, "-c", LOOP_ISOLATION_PROBE);
    assert.equal(result.status, 0, result.stderr);
    return parseIsolationProbe(result.stdout);
  };
  const withNetwork = run((args) => args.map((value, index) => (value === "none" && args[index - 1] === "--network" ? "bridge" : value)));
  assert.equal(withNetwork.network, false, "rede ligada → network=false");
  assert.equal(fullyIsolated(withNetwork), false);
  const hostPid = run((args) => [...args, "--pid", "host"]);
  assert.deepEqual([hostPid.signals, hostPid.childProcesses], [false, false], "PID do host → sinais e processos não isolados");
  const writableRoot = run((args) => args.filter((value) => value !== "--read-only"));
  assert.equal(writableRoot.filesystem, false, "raiz gravável → filesystem=false");
  assert.equal(fullyIsolated(run((args) => args)), true, "controle positivo com o mesmo bind");
  const writableLoop = run((args) => args.map((value) => (value.startsWith("type=bind,") ? value.replace(",readonly", "") : value)));
  assert.equal(writableLoop.filesystem, false, "/loop gravável → filesystem=false (revisão da PR #4, M1)");
  assert.equal(docker("ps", "--all", "--quiet", "--filter", "label=agentes.role=loop-probe").stdout.trim(), "", "nada da sondagem sobra");
});
