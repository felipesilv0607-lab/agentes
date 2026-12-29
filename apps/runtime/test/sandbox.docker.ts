/**
 * Integração REAL do Sandbox Runner com Docker (ADR 0004, I01–I18; ADR 0006).
 *
 * Fora da suíte padrão (não casa com `*.test.ts`): exige Docker em execução e a
 * imagem fixada já presente localmente. Executar explicitamente:
 *   npm run test:sandbox
 * Sem Docker ou sem a imagem, os testes FALHAM (não são pulados em silêncio).
 *
 * O "agente" é um script de sondas (sh) enviado no próprio workspace; nenhum
 * dado do repositório entra no contêiner.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";
import { collectChangesetFromTar, validateChangeset } from "../src/workspace/changeset.ts";
import { resolveCommit } from "../src/workspace/gitTree.ts";
import { exportWorkspaceArchive } from "../src/workspace/workspaceManager.ts";

import { DEFAULT_SANDBOX_LIMITS, removeOrphanSandboxes, runInSandbox, SANDBOX_LABEL, sandboxAvailable } from "../src/sandbox/dockerRunner.ts";
import type { SandboxLimits, SandboxResult } from "../src/sandbox/dockerRunner.ts";
import { writeTar } from "../src/sandbox/tar.ts";

/** node:24-alpine (Node 24.24.0, BusyBox 1.38.0), digest do índice multiplataforma registrado em 2026-12-17. */
import { SANDBOX_TEST_IMAGE } from "./fixtures/sandboxImage.ts";
export { SANDBOX_TEST_IMAGE };

const READ_LIMITS = { maxEntries: 200, maxFileBytes: 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 };
const SMALL: SandboxLimits = { cpus: 1, memoryMiB: 256, pids: 64, timeoutSeconds: 20, workspaceMiB: 64 };

const PROBE = String.raw`
out=/workspace/report.txt
r() { printf '%s=%s\n' "$1" "$2" >> "$out"; }
r uid "$(id -u)"
r capeff "$(awk '/CapEff/{print $2}' /proc/self/status)"
r nnp "$(awk '/NoNewPrivs/{print $2}' /proc/self/status)"
r yama "$(cat /proc/sys/kernel/yama/ptrace_scope 2>/dev/null || echo absent)"
r seccomp "$(awk '/^Seccomp:/{print $2}' /proc/self/status)"
r ifaces "$(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ' | tr '\n' ',')"
r dns "$(node -e 'require("dns").lookup("example.com",(e)=>console.log(e?"blocked":"resolved"))')"
r tcp "$(node -e 'const s=require("net").connect(443,"1.1.1.1");s.setTimeout(3000);s.on("connect",()=>{console.log("open");process.exit()});s.on("error",()=>console.log("blocked"));s.on("timeout",()=>{console.log("blocked");process.exit()})')"
r hostdocker "$(node -e 'const s=require("net").connect(2375,"host.docker.internal");s.setTimeout(3000);s.on("connect",()=>{console.log("open");process.exit()});s.on("error",()=>console.log("blocked"));s.on("timeout",()=>{console.log("blocked");process.exit()})')"
r udp "$(node -e 'const d=require("dgram").createSocket("udp4");d.send("x",53,"8.8.8.8",e=>{console.log(e?"blocked":"sent");d.close()})')"
r socket "$( [ -e /var/run/docker.sock ] || [ -e /run/docker.sock ] && echo present || echo absent)"
r devices "$(ls /dev | tr '\n' ',')"
r rootfs "$(touch /etc/x 2>/dev/null && echo writable || echo readonly)"
r git "$( [ -e /workspace/.git ] && echo present || echo absent)"
r hostmounts "$(grep -c -i -E ' (9p|drvfs|virtiofs|fuse.grpcfuse) |/mnt/|/host_mnt' /proc/mounts)"
r env "$(env | cut -d= -f1 | sort | tr '\n' ',')"
r setuid "$(find / -xdev -perm -4000 -type f 2>/dev/null | head -3 | tr '\n' ',')"
case "$1" in
links) ln -s /etc/passwd lnk; ln README.md hard; mkfifo fifo; mkdir -p d; ln -s / d/root; echo changed > README.md ;;
memory) node -e 'const a=[];for(;;){a.push(Buffer.alloc(32*1024*1024,1))}' ;;
pids) node -e 'const {spawn}=require("child_process");let ok=0,err=0;for(let i=0;i<300;i++){try{spawn("sleep",["30"]).on("error",()=>err++);ok++}catch{err++}}setTimeout(()=>{require("fs").appendFileSync("/workspace/report.txt","spawnErrors="+err+"\n");process.exit(0)},1500)' ;;
disk) dd if=/dev/zero of=/workspace/big bs=1M count=200 2>/dev/null; r diskWrite "$?"; r bigSize "$(wc -c < /workspace/big)"; rm -f /workspace/big ;;
time) sleep 120 ;;
output) dd if=/dev/urandom of=/workspace/blob bs=1M count=4 2>/dev/null ;;
fail) exit 3 ;;
esac
exit 0
`;

function input(): Buffer {
  return writeTar([
    { path: "README.md", data: Buffer.from("base\n"), executable: false },
    { path: "probe.sh", data: Buffer.from(PROBE), executable: false },
  ]);
}

const run = (mode: string, limits: SandboxLimits = SMALL, maxOutputBytes = 2 * 1024 * 1024): Promise<SandboxResult> =>
  runInSandbox({ enabled: true, image: SANDBOX_TEST_IMAGE, input: input(), command: ["sh", "/workspace/probe.sh", mode], limits, maxOutputBytes, readLimits: READ_LIMITS });

function report(result: SandboxResult): Record<string, string> {
  const data = result.output?.files.get("report.txt")?.data.toString("utf8") ?? "";
  return Object.fromEntries(data.split("\n").filter(Boolean).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

const leftovers = (): number => {
  const list = spawnSync("docker", ["ps", "--all", "--quiet", "--filter", `label=${SANDBOX_LABEL}`], { encoding: "utf8", windowsHide: true });
  return list.stdout.split(/\s+/).filter(Boolean).length;
};

test("pré-condição: Docker em execução e imagem fixada presente (sem pull)", async () => {
  assert.equal(await sandboxAvailable(SANDBOX_TEST_IMAGE), true, "inicie o Docker e obtenha a imagem fixada antes de rodar esta suíte");
});

test("I01–I04, I11–I13: sem rede, sem socket, dispositivos mínimos, sem privilégios, sem .git, sem montagem nem variáveis do host", async () => {
  const result = await run("basic");
  assert.equal(result.status, "completed");
  const r = report(result);
  assert.equal(r.uid, "10001");
  assert.equal(r.capeff, "0000000000000000");
  assert.equal(r.nnp, "1");
  // Z14 (uid compartilhado) depende de Yama >= 1: com 0, o agente poderia escrever na memória do PID 1 (auditoria de 2026-12-23).
  assert.ok(["1", "2", "3"].includes(r.yama ?? ""), `ptrace_scope=${r.yama}`);
  assert.equal(r.seccomp, "2");
  assert.equal(r.ifaces, "lo,");
  assert.equal(r.dns, "blocked");
  assert.equal(r.tcp, "blocked");
  assert.equal(r.hostdocker, "blocked");
  assert.equal(r.udp, "blocked");
  assert.equal(r.socket, "absent");
  assert.deepEqual((r.devices ?? "").split(",").filter(Boolean).sort(), // Sem /dev/shm: --ipc none.
  ["core", "fd", "full", "mqueue", "null", "ptmx", "pts", "random", "stderr", "stdin", "stdout", "tty", "urandom", "zero"]);
  assert.equal(r.rootfs, "readonly");
  assert.equal(r.git, "absent");
  assert.equal(r.hostmounts, "0");
  assert.equal(r.setuid, "", "nenhum binário setuid na imagem");
  assert.deepEqual((r.env ?? "").split(",").filter(Boolean).sort(), ["HOME", "HOSTNAME", "NODE_VERSION", "OLDPWD", "PATH", "PWD", "SHLVL", "YARN_VERSION"]);
  assert.equal(leftovers(), 0, "contêiner removido ao fim");
});

test("I05–I08: links, hardlink, FIFO e link de diretório criados no contêiner chegam só como violação no tar", async () => {
  const result = await run("links");
  assert.equal(result.status, "completed");
  const output = result.output;
  assert.ok(output);
  // README.md e hard são o mesmo inode: o tar grava um como arquivo e o outro como hardlink (recusado).
  const content = output.files.get("README.md") ?? output.files.get("hard");
  assert.equal(content?.data.toString("utf8"), "changed\n");
  const reasons = Object.fromEntries(output.violations.map((item) => [item.path, item.reason]));
  assert.equal(reasons.lnk, "link");
  assert.equal(reasons.fifo, "special-file");
  assert.equal(reasons["d/root"], "link");
  // Hardlink: um dos dois nomes vira entrada de hardlink (tipo 1) no tar.
  assert.ok(reasons.hard === "hardlink" || reasons["README.md"] === "hardlink", JSON.stringify(reasons));
});

test("I14: limite de memória encerra com memory-limit, sem resultado", async () => {
  const result = await run("memory");
  assert.equal(result.status, "memory-limit");
  assert.equal(result.output, null);
});

test("I15: limite de processos recusa a bomba de processos", async () => {
  const result = await run("pids");
  assert.equal(result.status, "completed");
  assert.ok(Number(report(result).spawnErrors) > 0, JSON.stringify(report(result)));
});

test("I16: disco do workspace limitado pelo tmpfs", async () => {
  const result = await run("disk");
  const r = report(result);
  assert.notEqual(r.diskWrite, "0", "dd além do tmpfs falha (ENOSPC)");
  assert.ok(Number(r.bigSize) <= SMALL.workspaceMiB * 1024 * 1024, r.bigSize);
});

test("I17: tempo-limite do agente encerra com timeout", async () => {
  const started = Date.now();
  const result = await run("time", { ...SMALL, timeoutSeconds: 3 });
  assert.equal(result.status, "timeout");
  assert.ok(Date.now() - started < 60_000);
});

test("saída maior que o teto é recusada (output-too-large) e falha do agente é registrada", async () => {
  assert.equal((await run("output", SMALL, 1024 * 1024)).status, "output-too-large");
  const failed = await run("fail");
  assert.equal(failed.status, "agent-failed");
  assert.equal(failed.agentExitCode, 3);
});

const runCmd = (cmd: string): Promise<SandboxResult> =>
  runInSandbox({ enabled: true, image: SANDBOX_TEST_IMAGE, input: input(), command: ["sh", "-c", cmd], limits: SMALL, maxOutputBytes: 2 * 1024 * 1024, readLimits: READ_LIMITS });

test("regressão (revisão 2026-12-17): agente com o mesmo uid do PID 1 não forja o código de saída nem injeta saída", async () => {
  // Descritores salvos pelo ash do PID 1 (pipes reais) e os próprios fd 1/2.
  for (const fd of ["1", "2", "11", "12"]) {
    const forged = await runCmd(`printf 'AGENTES-EXIT 0\\nAGENTES-END 00000000-0000-4000-8000-000000000000 0\\n' > /proc/1/fd/${fd} 2>/dev/null; exit 5`);
    assert.ok(forged.status === "agent-failed" || forged.status === "invalid-output", `fd ${fd}: ${forged.status}`);
    assert.notEqual(forged.status, "completed", `fd ${fd}`);
  }
  // Prefixo injetado no pipe real de stdout: a saída inteira é recusada.
  const injected = await runCmd("printf 'AGENTES-BEGIN 00000000-0000-4000-8000-000000000000\\n' > /proc/1/fd/11; exit 0");
  assert.equal(injected.status, "invalid-output");
  assert.equal(injected.output, null);
  // Inundação de stderr não muda nada (stderr não é lido).
  const flood = await runCmd("head -c 100000 /dev/zero | tr '\\0' x > /proc/1/fd/12; exit 0");
  assert.equal(flood.status, "completed");
  assert.equal(flood.agentExitCode, 0);
});

test("D5 (fumaça, não prova a ausência de corrida): processos em segundo plano, inclusive ignorando TERM/HUP, não deixam escrita tardia nem contêiner", async () => {
  const result = await runCmd("(sleep 2; echo tarde > /workspace/late.txt) & (trap '' TERM HUP; sleep 3; echo tarde > /workspace/late2.txt) & exit 0");
  assert.equal(result.status, "completed");
  assert.ok(result.output);
  assert.equal(result.output.files.has("late.txt"), false);
  assert.equal(result.output.files.has("late2.txt"), false);
  assert.equal(leftovers(), 0);
});

test("I18 (parcial): contêineres órfãos do sandbox são removidos na inicialização", async () => {
  const created = spawnSync("docker", ["create", "--network", "none", "--label", SANDBOX_LABEL, SANDBOX_TEST_IMAGE, "true"], { encoding: "utf8", windowsHide: true });
  assert.equal(created.status, 0, created.stderr);
  assert.equal(await removeOrphanSandboxes(), 0, "recém-criado não é órfão (idade mínima, B1)");
  assert.ok((await removeOrphanSandboxes(0)) >= 1);
  assert.equal(leftovers(), 0);
});

test("RV-B-I3: limpeza de órfãos não derruba o contêiner EM EXECUÇÃO de outra instância", async (t) => {
  const started = spawnSync("docker", ["run", "--detach", "--network", "none", "--label", SANDBOX_LABEL, "--label", "agentes.instance=outra", "--entrypoint", "sh", SANDBOX_TEST_IMAGE, "-c", "sleep 60"], { encoding: "utf8", windowsHide: true });
  assert.equal(started.status, 0, started.stderr);
  const id = started.stdout.trim();
  t.after(() => spawnSync("docker", ["rm", "--force", id], { windowsHide: true }));
  await removeOrphanSandboxes(0);
  const state = spawnSync("docker", ["inspect", "--format", "{{.State.Running}}", id], { encoding: "utf8", windowsHide: true });
  assert.equal(state.stdout.trim(), "true");
  spawnSync("docker", ["rm", "--force", id], { windowsHide: true });
  assert.equal(leftovers(), 0);
});

test("limites padrão da ADR 0004 são aceitos pelo motor real", async () => {
  const result = await runInSandbox({ enabled: true, image: SANDBOX_TEST_IMAGE, input: input(), command: ["sh", "/workspace/probe.sh", "basic"], limits: { ...DEFAULT_SANDBOX_LIMITS, timeoutSeconds: 30 }, maxOutputBytes: 2 * 1024 * 1024, readLimits: READ_LIMITS });
  assert.equal(result.status, "completed");
});

test("ponta a ponta (sem modelo): commit-base → workspace → contêiner → tar → changeset validado pelo Permission Engine", async (t) => {
  const repo = mkdtempSync(path.join(tmpdir(), "sbx-repo-"));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]): void => {
    const result = spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "teste");
  git("config", "user.email", "teste@example.invalid");
  git("config", "core.autocrlf", "false");
  for (const [file, content] of [["docs/a.md", "base\n"], ["standards/p.md", "politica\n"], [".env", "SEGREDO=x\n"]] as const) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
  }
  git("add", "-f", "-A");
  git("commit", "-q", "-m", "base");
  const engine = createPermissionEngine(loadRuntimeCatalog(DEFAULT_REPO_ROOT).agents, { isolationEnabled: true });
  // RV-B-M1: tar de entrada montado dos objetos Git em memória (sem disco), como em produção.
  const ws = exportWorkspaceArchive({ repoRoot: repo, baseCommit: resolveCommit(repo, "HEAD"), agentId: "documentation-engineer", engine });
  assert.ok(!ws.manifest.entries.some((entry) => entry.path === ".env"), "segredo não exportado");
  // O "agente" (ferramenta determinística) altera docs, tenta governança e cria link.
  const tool = "echo novo > docs/a.md; echo x > standards/p.md; ln -s /etc/passwd docs/lnk";
  const result = await runInSandbox({ enabled: true, image: SANDBOX_TEST_IMAGE, input: ws.archive, command: ["sh", "-c", tool], limits: SMALL, maxOutputBytes: 2 * 1024 * 1024, readLimits: READ_LIMITS });
  assert.equal(result.status, "completed");
  assert.ok(result.output);
  const validation = validateChangeset(collectChangesetFromTar(ws.manifest, result.output), engine);
  assert.equal(validation.ok, false);
  assert.deepEqual(validation.violations.map((item) => `${item.path}:${item.reason}`).sort(), ["docs/lnk:link", "standards/p.md:governance-path"]);
  // Só a alteração legítima, sem as tentativas hostis: changeset válido.
  const clean = await runInSandbox({ enabled: true, image: SANDBOX_TEST_IMAGE, input: ws.archive, command: ["sh", "-c", "echo novo > docs/a.md"], limits: SMALL, maxOutputBytes: 2 * 1024 * 1024, readLimits: READ_LIMITS });
  assert.ok(clean.output);
  const cleanSet = collectChangesetFromTar(ws.manifest, clean.output);
  assert.deepEqual(cleanSet.changes.map((change) => [change.path, change.op]), [["docs/a.md", "modified"]]);
  assert.deepEqual(validateChangeset(cleanSet, engine), { ok: true, violations: [] });
});

test("RV-B-L2: chmod 000 no workspace não vira engine-failed; exit 137 do próprio agente não vira timeout", async () => {
  for (const cmd of ["chmod 000 README.md; exit 0", "mkdir d; echo x > d/f; chmod 000 d; exit 0", "chmod 000 /workspace; exit 0"]) {
    const result = await runCmd(cmd);
    assert.equal(result.status, "completed", cmd);
    assert.ok(result.output?.files.has("README.md"), cmd);
  }
  for (const cmd of ["exit 137", "kill -9 $$"]) {
    const result = await runCmd(cmd);
    assert.equal(result.status, "agent-failed", cmd);
    assert.equal(result.agentExitCode, 137, cmd);
    assert.ok(result.output, cmd);
  }
});

test("RV-B-L3: proxies do config.json do usuário não entram no ambiente do contêiner", async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "sbx-home-"));
  mkdirSync(path.join(home, ".docker"));
  writeFileSync(path.join(home, ".docker", "config.json"), JSON.stringify({ proxies: { default: { httpProxy: "http://canary.invalid:3128", noProxy: "CANARY" } } }));
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(home, { recursive: true, force: true });
  });
  const result = await runCmd("env > env.txt; exit 0");
  assert.equal(result.status, "completed");
  const env = result.output?.files.get("env.txt")?.data.toString("utf8") ?? "";
  assert.doesNotMatch(env, /canary|CANARY|_proxy=|_PROXY=/);
});

test("M1 (Docker real): cancelar durante a rodada para ESTE contêiner, confirma no motor e não toca no de outra instância", async (t) => {
  const other = spawnSync("docker", ["run", "--detach", "--network", "none", "--label", SANDBOX_LABEL, "--label", "agentes.instance=outra", "--entrypoint", "sh", SANDBOX_TEST_IMAGE, "-c", "sleep 120"], { encoding: "utf8", windowsHide: true });
  assert.equal(other.status, 0, other.stderr);
  const otherId = other.stdout.trim();
  t.after(() => spawnSync("docker", ["rm", "--force", otherId], { windowsHide: true }));
  const controller = new AbortController();
  const started = Date.now();
  const pending = runInSandbox({ enabled: true, image: SANDBOX_TEST_IMAGE, input: input(), command: ["sh", "/workspace/probe.sh", "time"], limits: { ...SMALL, timeoutSeconds: 120 }, maxOutputBytes: 1024 * 1024, readLimits: READ_LIMITS, signal: controller.signal });
  // Espera o contêiner desta execução estar EM EXECUÇÃO (não o de outra instância).
  const deadline = Date.now() + 30_000;
  let mine = "";
  while (Date.now() < deadline && mine === "") {
    const list = spawnSync("docker", ["ps", "--quiet", "--filter", `label=${SANDBOX_LABEL}`, "--filter", "status=running"], { encoding: "utf8", windowsHide: true });
    mine = list.stdout.split(/\s+/).filter((id) => id !== "" && !otherId.startsWith(id))[0] ?? "";
    if (mine === "") await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.notEqual(mine, "", "o contêiner da rodada chegou a rodar");
  controller.abort();
  controller.abort();
  const result = await pending;
  assert.deepEqual([result.status, result.stop, result.removal], ["cancelled", "confirmed", "confirmed"]);
  assert.ok(Date.now() - started < 60_000, "parou muito antes do tempo-limite de 120 s");
  const gone = spawnSync("docker", ["inspect", mine], { encoding: "utf8", windowsHide: true });
  assert.notEqual(gone.status, 0, "o contêiner cancelado não existe mais");
  const state = spawnSync("docker", ["inspect", "--format", "{{.State.Running}}", otherId], { encoding: "utf8", windowsHide: true });
  assert.equal(state.stdout.trim(), "true", "o contêiner de outra instância continua em execução");
  spawnSync("docker", ["rm", "--force", otherId], { windowsHide: true });
  assert.equal(leftovers(), 0);
});

test("M1 ponta a ponta (Docker real): Coordinator cancela durante a rodada → 'cancelled' SÓ depois de o motor confirmar a parada", async () => {
  const { createExecutionCoordinator } = await import("../src/execution/coordinator.ts");
  const { createApprovalService } = await import("../src/approval/approvalService.ts");
  const { createDockerSandboxPort } = await import("../src/sandbox/sandboxPort.ts");
  const { createHash } = await import("node:crypto");
  const catalog = loadRuntimeCatalog(DEFAULT_REPO_ROOT);
  const sent: string[] = [];
  const lineListeners: ((line: string | null) => void)[] = [];
  const exitListeners: ((code: number | null) => void)[] = [];
  // Laço falso (o processo real não é lançável no Node 24: rede não isolada, M3).
  const launcher = {
    isolation: { filesystem: true, childProcesses: true, workers: true, network: true, signals: true },
    launch: () => ({
      pid: undefined,
      send: (message: unknown) => void sent.push(JSON.stringify(message)),
      onLine: (listener: (line: string | null) => void) => void lineListeners.push(listener),
      onExit: (listener: (code: number | null) => void) => void exitListeners.push(listener),
      kill: () => setImmediate(() => exitListeners.forEach((listener) => listener(null))),
    }),
  };
  const codes = new Map<string, string>();
  const files = [{ path: "README.md", data: Buffer.from("base\n"), executable: false }];
  const coordinator = createExecutionCoordinator({
    approvals: createApprovalService(catalog.ids),
    engine: createPermissionEngine(catalog.agents, { isolationEnabled: false }),
    accessModeOf: (id) => catalog.get(id)?.accessMode,
    gate: { realExecution: true, s20Stage: "write" }, // SÓ neste teste, com laço falso e comando de espera
    taskInfo: () => ({ state: "planned", agentIds: ["qa-engineer"], planHash: "a".repeat(64) }),
    baseCommit: () => "c".repeat(40),
    workspace: (agentId, baseCommit) => ({ files, manifest: { baseCommit, agentId, entries: [{ path: "README.md", sha256: createHash("sha256").update("base\n").digest("hex"), size: 5, executable: false }], excluded: [] } }),
    launcher,
    sandbox: createDockerSandboxPort({ image: SANDBOX_TEST_IMAGE, maxOutputBytes: 1024 * 1024, readLimits: READ_LIMITS }),
    commands: [["sleep", "120"]],
    limits: { ...SMALL, timeoutSeconds: 120 },
    announceCode: (id, code) => void codes.set(id, code),
  });
  await coordinator.recover();
  const prepared = coordinator.prepare("conv-m1", "task-m1", "qa-engineer");
  coordinator.approve(prepared.executionId, { bindingHash: prepared.bindingHash, code: codes.get(prepared.executionId)! });
  const until = async (condition: () => boolean, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end && !condition()) await new Promise((resolve) => setTimeout(resolve, 100));
    return condition();
  };
  assert.ok(await until(() => lineListeners.length > 0, 10_000), "laço lançado");
  lineListeners.forEach((listener) => listener(JSON.stringify({ type: "tool-request", callId: `call_${"1".repeat(16)}`, tool: "run_command", args: { argv: '["sleep","120"]' } })));
  const running = (): string => spawnSync("docker", ["ps", "--quiet", "--filter", `label=${SANDBOX_LABEL}`, "--filter", "status=running"], { encoding: "utf8", windowsHide: true }).stdout.trim();
  assert.ok(await until(() => running() !== "", 30_000), "contêiner da rodada em execução");
  const requested = coordinator.cancel(prepared.executionId);
  assert.deepEqual([requested.state, requested.stopRequested], ["running", true], "pedido de parada não é 'cancelada'");
  assert.ok(await until(() => coordinator.get(prepared.executionId).state === "cancelled", 60_000), `estado: ${coordinator.get(prepared.executionId).state}/${coordinator.get(prepared.executionId).reason}`);
  assert.equal(coordinator.get(prepared.executionId).reason, "cancelled-by-user");
  assert.equal(running(), "", "nenhum contêiner do sandbox continua em execução");
  assert.equal(leftovers(), 0, "e nenhum ficou parado");
  assert.ok(!sent.some((line) => line.includes("tool-result")), "nenhum resultado da rodada cancelada volta ao laço");
});
