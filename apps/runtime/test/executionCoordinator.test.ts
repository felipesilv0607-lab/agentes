/**
 * Execution Coordinator (5B.1–5B.3, 5B.5, 5B.6): ciclo de vida, portão da S20,
 * aprovação vinculada (replay, hash trocado, código do terminal), fila de tamanho 1,
 * orçamentos, protocolo do filho, cancelamento, Permission Engine em toda ferramenta
 * (I27 dinâmico) e nenhum conteúdo no DTO (I28). Lançador simulado: nenhum processo.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { DEFAULT_EXECUTION_BUDGET, NO_SANDBOX_IMAGE, parseExecutionDto } from "../../../packages/contracts/src/execution.ts";
import type { ExecutionBudget, ExecutionDto, ParentToChild } from "../../../packages/contracts/src/execution.ts";
import { createApprovalService } from "../src/approval/approvalService.ts";
import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createExecutionCoordinator, ExecutionError, MAX_CODE_ATTEMPTS, STOP_CONFIRM_MS } from "../src/execution/coordinator.ts";
import type { CoordinatorOptions, ExecutionGate, SandboxPort } from "../src/execution/coordinator.ts";
import { accessModesForStage, gateAllows, S20_GATE, S20_STAGES } from "../src/execution/gate.ts";
import type { LoopHandle, LoopIsolation, LoopLauncher } from "../src/execution/loopProcess.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";
import type { PermissionEngine } from "../src/permissions/engine.ts";

const catalog = loadRuntimeCatalog(DEFAULT_REPO_ROOT);
const OPEN: ExecutionGate = { realExecution: true, s20Stage: "write" };
const SECRET_CONTENT = "CONTEUDO-DO-ARQUIVO-QUE-NUNCA-VAI-PARA-O-DTO";
// Montado em tempo de execução: o literal no fonte seria (corretamente) acusado pela varredura de segredos,
// e permitir o hash do cabeçalho liberaria qualquer chave PKCS#8 real.
const PEM_HEADER = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

interface FakeHandle extends LoopHandle {
  readonly sent: ParentToChild[];
  push(line: string | null): void;
  exit(code: number | null): void;
  killed: boolean;
}

const FULL_ISOLATION: LoopIsolation = Object.freeze({ filesystem: true, childProcesses: true, workers: true, network: true, signals: true });

/**
 * Lançador falso. `kill` confirma a saída no próximo ciclo, como um processo real; com
 * `stubborn`, o processo nunca confirma (teste de parada não confirmada).
 */
function fakeLauncher(options: { stubborn?: boolean; isolation?: LoopIsolation } = {}): LoopLauncher & { handles: FakeHandle[] } {
  const handles: FakeHandle[] = [];
  return {
    handles,
    isolation: options.isolation ?? FULL_ISOLATION,
    launch(): LoopHandle {
      const lineListeners: ((line: string | null) => void)[] = [];
      const exitListeners: ((code: number | null) => void)[] = [];
      const handle: FakeHandle = {
        pid: undefined,
        sent: [],
        killed: false,
        send(message) {
          this.sent.push(message);
        },
        onLine: (listener) => void lineListeners.push(listener),
        onExit: (listener) => void exitListeners.push(listener),
        kill() {
          if (handle.killed) return;
          handle.killed = true;
          if (options.stubborn !== true) setImmediate(() => exitListeners.forEach((listener) => listener(null)));
        },
        push: (line) => lineListeners.forEach((listener) => listener(line)),
        exit: (code) => exitListeners.forEach((listener) => listener(code)),
      };
      handles.push(handle);
      return handle;
    },
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

interface Setup {
  coordinator: ReturnType<typeof createExecutionCoordinator>;
  launcher: ReturnType<typeof fakeLauncher>;
  codes: Map<string, string>;
  tasks: Map<string, { state: string; agentIds: string[]; planHash: string }>;
  events: ExecutionDto[];
  evaluations: { path: unknown; kind: unknown }[];
  clock: { mono: number };
}

function setup(overrides: Partial<CoordinatorOptions> & { isolation?: boolean; agentId?: string; launcherOptions?: Parameters<typeof fakeLauncher>[0]; skipRecover?: boolean } = {}): Setup {
  const launcher = fakeLauncher(overrides.launcherOptions);
  const codes = new Map<string, string>();
  const agentId = overrides.agentId ?? "code-reviewer";
  const tasks = new Map([
    ["task-1", { state: "planned", agentIds: [agentId], planHash: sha("plano-1") }],
    ["task-2", { state: "planned", agentIds: [agentId], planHash: sha("plano-2") }],
  ]);
  const real = createPermissionEngine(catalog.agents, { isolationEnabled: overrides.isolation ?? false });
  const evaluations: { path: unknown; kind: unknown }[] = [];
  const engine: PermissionEngine = {
    evaluate(agent, action) {
      evaluations.push({ path: (action as { path?: unknown }).path, kind: (action as { kind?: unknown }).kind });
      return real.evaluate(agent, action);
    },
  };
  const clock = { mono: 1000 };
  const files = [
    { path: "README.md", data: Buffer.from(SECRET_CONTENT), executable: false },
    { path: "docs/guia.md", data: Buffer.from("guia"), executable: false },
  ];
  const coordinator = createExecutionCoordinator({
    approvals: createApprovalService(catalog.ids),
    engine,
    accessModeOf: (id) => catalog.get(id)?.accessMode,
    gate: OPEN,
    taskInfo: (_conversation, task) => tasks.get(task) ?? null,
    baseCommit: () => "b".repeat(40),
    workspace: (id, commit) => ({
      files,
      manifest: { baseCommit: commit, agentId: id, entries: files.map((file) => ({ path: file.path, sha256: sha(file.data.toString()), size: file.data.length, executable: false })), excluded: [] },
    }),
    launcher,
    sandbox: null,
    announceCode: (id, code) => void codes.set(id, code),
    monotonic: () => clock.mono,
    now: () => new Date("2026-12-23T12:00:00Z"),
    ...overrides,
  });
  // Inicialização: a recuperação (sem sandbox, síncrona) precisa terminar antes de aprovar.
  if (overrides.skipRecover !== true) void coordinator.recover();
  const events: ExecutionDto[] = [];
  coordinator.subscribe((dto) => events.push(dto));
  return { coordinator, launcher, codes, tasks, events, evaluations, clock };
}

const errorCode = (fn: () => unknown): string => {
  try {
    fn();
    return "ok";
  } catch (error) {
    return error instanceof ExecutionError ? `${error.code}:${error.status}` : `inesperado: ${String(error)}`;
  }
};

const approve = (s: Setup, dto: ExecutionDto): ExecutionDto => s.coordinator.approve(dto.executionId, { bindingHash: dto.bindingHash, code: s.codes.get(dto.executionId)! });

let calls = 0;
const request = (tool: string, args: Record<string, string>): string => JSON.stringify({ type: "tool-request", callId: `call_${(++calls).toString(16).padStart(16, "0")}`, tool, args });
const results = (handle: FakeHandle): { ok: boolean; data: string }[] =>
  handle.sent.filter((message) => message.type === "tool-result").map((message) => ({ ok: (message as { ok: boolean }).ok, data: (message as { data: string }).data }));

test("5B.1: ciclo completo awaiting → queued → preparing → running → validating → completed, só com transições do contrato", async () => {
  const s = setup();
  const prepared = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(prepared.state, "awaiting-approval");
  assert.equal(prepared.executionGate, "open");
  assert.match(prepared.executionId, /^exec_[0-9a-f]{32}$/);
  // O vínculo é do runtime: imagem marcadora e nenhum comando (Z15), orçamento da diretriz (Z23), rede none.
  assert.equal(prepared.binding.imageDigest, NO_SANDBOX_IMAGE);
  assert.deepEqual(prepared.binding.commands, []);
  assert.deepEqual(prepared.binding.budget, DEFAULT_EXECUTION_BUDGET);
  assert.deepEqual(prepared.binding.tools, ["list_files", "read_file"], "papel somente leitura: só listar e ler");
  assert.equal(approve(s, prepared).state, "queued");
  await flush();
  const handle = s.launcher.handles[0]!;
  assert.deepEqual(handle.sent[0], { type: "start", executionId: prepared.executionId, bindingHash: prepared.bindingHash });
  assert.equal(s.coordinator.get(prepared.executionId).state, "running");
  handle.push(JSON.stringify({ type: "step", summary: "lendo" }));
  handle.push(request("list_files", {}));
  handle.push(request("read_file", { path: "README.md" }));
  handle.push(JSON.stringify({ type: "done", reason: "finished" }));
  await flush();
  const done = s.coordinator.get(prepared.executionId);
  assert.equal(done.state, "completed");
  assert.deepEqual(done.history.map((entry) => entry.state), ["awaiting-approval", "queued", "preparing", "running", "validating", "completed"]);
  assert.deepEqual(done.usage, { steps: 1, toolCalls: 2, sandboxRounds: 0 });
  assert.deepEqual(done.result, { changedFiles: 0, violations: 0, changesetSha256: null });
  assert.equal(handle.killed, true, "filho encerrado ao terminar");
  const [listed, read] = results(handle);
  assert.deepEqual(listed, { ok: true, data: "README.md\ndocs/guia.md" });
  assert.deepEqual(read, { ok: true, data: SECRET_CONTENT });
  // I28: nenhum DTO emitido carrega conteúdo; todos passam pelo validador estrito do dashboard.
  for (const event of s.events) {
    assert.ok(!JSON.stringify(event).includes(SECRET_CONTENT));
    parseExecutionDto(JSON.parse(JSON.stringify(event)));
  }
});

test("S20: com o portão do runtime (fechado), nada sai de awaiting-approval e nada é consumido ou lançado", () => {
  assert.equal(S20_GATE.realExecution, false);
  const approvals = createApprovalService(catalog.ids);
  const s = setup({ gate: S20_GATE, approvals });
  const prepared = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(prepared.executionGate, "closed");
  assert.equal(errorCode(() => approve(s, prepared)), "execution-gate-closed:423");
  assert.equal(s.coordinator.get(prepared.executionId).state, "awaiting-approval");
  assert.equal(approvals.pendingCount(), 0);
  assert.equal(s.launcher.handles.length, 0);
});

test("5B.3: prepare é idempotente por tarefa; hash trocado, código errado, replay e troca de tarefa são recusados", async () => {
  const s = setup();
  const a = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(s.coordinator.prepare("conv-1", "task-1", "code-reviewer").executionId, a.executionId, "mesma tarefa = mesma execução");
  assert.equal(s.coordinator.prepare("conv-1", "TASK-1".toLowerCase(), "code-reviewer").executionId, a.executionId);
  // Agente fora do plano da tarefa: recusado (o cliente não escolhe agente arbitrário).
  assert.equal(errorCode(() => s.coordinator.prepare("conv-1", "task-1", "developer")), "invalid-request:400");
  const b = s.coordinator.prepare("conv-1", "task-2", "code-reviewer");
  assert.notEqual(b.executionId, a.executionId);
  // Hash diferente do que a execução tem: recusado, sem gastar tentativa de código.
  assert.equal(errorCode(() => s.coordinator.approve(a.executionId, { bindingHash: "f".repeat(64), code: s.codes.get(a.executionId)! })), "binding-changed:409");
  // Código de OUTRA execução: recusado.
  assert.equal(errorCode(() => s.coordinator.approve(a.executionId, { bindingHash: a.bindingHash, code: s.codes.get(b.executionId)! })), "invalid-approval-code:403");
  // Campos extras ou faltando.
  assert.equal(errorCode(() => s.coordinator.approve(a.executionId, { bindingHash: a.bindingHash })), "invalid-request:400");
  assert.equal(errorCode(() => s.coordinator.approve(a.executionId, { bindingHash: a.bindingHash, code: "x", approverId: "eu" })), "invalid-request:400");
  assert.equal(approve(s, a).state, "queued");
  // Replay da mesma aprovação: a execução não aguarda mais.
  assert.equal(errorCode(() => approve(s, a)), "execution-not-awaiting:409");
  await flush();
  // S14: com A ativa, B não entra (fila de tamanho 1).
  assert.equal(errorCode(() => approve(s, b)), "execution-busy:409");
});

test("Z22: cinco códigos errados expiram a execução; o código certo depois não vale mais", () => {
  const s = setup();
  const a = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  for (let i = 1; i <= MAX_CODE_ATTEMPTS; i += 1) {
    assert.equal(errorCode(() => s.coordinator.approve(a.executionId, { bindingHash: a.bindingHash, code: `ERRADO${i}` })), "invalid-approval-code:403");
  }
  const after = s.coordinator.get(a.executionId);
  assert.equal(after.state, "expired");
  assert.equal(after.reason, "too-many-code-attempts");
  assert.equal(errorCode(() => approve(s, a)), "execution-not-awaiting:409");
});

test("5B.3: plano alterado entre a preparação e a aprovação cancela a execução (vínculo velho nunca é aprovado)", () => {
  const s = setup();
  const a = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  s.tasks.set("task-1", { ...s.tasks.get("task-1")!, planHash: sha("plano-alterado") });
  assert.equal(errorCode(() => approve(s, a)), "binding-changed:409");
  assert.equal(s.coordinator.get(a.executionId).state, "cancelled");
  // Tarefa cancelada na 5A não pode ser preparada.
  s.tasks.set("task-2", { ...s.tasks.get("task-2")!, state: "cancelled" });
  assert.equal(errorCode(() => s.coordinator.prepare("conv-1", "task-2", "code-reviewer")), "task-not-planned:409");
});

test("prazo de aprovação vencido (relógio monotônico): expired", async () => {
  const s = setup();
  const a = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  s.clock.mono += 15 * 60 * 1000;
  const after = s.coordinator.get(a.executionId);
  assert.equal(after.state, "expired");
  assert.equal(after.reason, "approval-window-expired");
  await s.coordinator.shutdown();
});

async function running(s: Setup, task = "task-1"): Promise<{ dto: ExecutionDto; handle: FakeHandle }> {
  await flush(); // recuperação assíncrona (sandbox falso) termina antes de aprovar
  const dto = s.coordinator.prepare("conv-1", task, s.tasks.get(task)!.agentIds[0]!);
  approve(s, dto);
  await flush();
  return { dto, handle: s.launcher.handles[s.launcher.handles.length - 1]! };
}

test("5B.5 (Z23): passos e chamadas acima do orçamento encerram em budget-exceeded, ANTES da ação", async () => {
  const tiny: ExecutionBudget = { steps: 2, toolCalls: 1, sandboxRounds: 1, wallClockMs: 60_000, modelTokens: null };
  const s = setup({ budget: tiny });
  const first = await running(s);
  for (let i = 0; i < 3; i += 1) first.handle.push(JSON.stringify({ type: "step", summary: "x" }));
  await flush();
  assert.deepEqual([s.coordinator.get(first.dto.executionId).state, s.coordinator.get(first.dto.executionId).reason], ["budget-exceeded", "budget-steps"]);
  assert.equal(first.handle.killed, true);
  const second = await running(s, "task-2");
  second.handle.push(request("read_file", { path: "README.md" }));
  second.handle.push(request("read_file", { path: "README.md" }));
  await flush();
  assert.equal(s.coordinator.get(second.dto.executionId).reason, "budget-toolCalls");
  assert.equal(results(second.handle).length, 1, "a segunda leitura nunca foi executada");
});

test("5B.5: tempo total do orçamento encerra o laço parado (temporizador)", async () => {
  const s = setup({ budget: { ...DEFAULT_EXECUTION_BUDGET, wallClockMs: 30 } });
  const { dto, handle } = await running(s);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["budget-exceeded", "budget-wallClockMs"]);
  assert.equal(handle.killed, true);
});

test("5B.4: mensagem fora do contrato, linha acima do limite e saída do filho encerram como failed", async () => {
  for (const [line, reason] of [
    ["não é json", "loop-protocol"],
    [JSON.stringify({ type: "done", reason: "finished", extra: 1 }), "loop-protocol"],
    [JSON.stringify({ type: "tool-result", callId: "call_0000000000000001", ok: true, data: "forjado" }), "loop-protocol"],
    [null, "loop-protocol"],
  ] as const) {
    const s = setup();
    const { dto, handle } = await running(s);
    handle.push(line);
    await flush();
    assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["failed", reason], String(line));
    assert.equal(handle.killed, true);
  }
  const s = setup();
  const { dto, handle } = await running(s);
  handle.exit(0);
  await flush();
  assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["failed", "loop-exited"]);
  // O filho dizer "desisti" também é falha; nunca vira sucesso.
  const s2 = setup();
  const r2 = await running(s2);
  r2.handle.push(JSON.stringify({ type: "done", reason: "gave-up" }));
  await flush();
  assert.equal(s2.coordinator.get(r2.dto.executionId).reason, "loop-gave-up");
});

test("cancelamento em cada estado ativo; terminal não muda; mensagens depois do cancelamento são ignoradas", async () => {
  const s = setup();
  const awaiting = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(s.coordinator.cancel(awaiting.executionId).state, "cancelled");
  assert.equal(s.coordinator.cancel(awaiting.executionId).state, "cancelled", "idempotente");
  const { dto, handle } = await running(s, "task-2");
  // M3: pedir o cancelamento NÃO é estar cancelada — só depois de o processo confirmar a saída.
  const requested = s.coordinator.cancel(dto.executionId);
  assert.deepEqual([requested.state, requested.stopRequested], ["running", true]);
  assert.equal(s.coordinator.cancel(dto.executionId).stopRequested, true, "repetir é idempotente");
  assert.equal(handle.killed, true);
  handle.push(request("read_file", { path: "README.md" }));
  await flush();
  const final = s.coordinator.get(dto.executionId);
  assert.deepEqual([final.state, final.reason, final.stopRequested], ["cancelled", "cancelled-by-user", false]);
  assert.equal(results(handle).length, 0);
  assert.equal(s.coordinator.get(dto.executionId).state, "cancelled");
  assert.equal(s.coordinator.activeCount(), 0);
});

test("revisão da PR #4, B3: plano ALTERADO (mesmo estado) durante a execução: a próxima ferramenta não roda", async () => {
  const s = setup();
  const { dto, handle } = await running(s);
  s.tasks.set("task-1", { ...s.tasks.get("task-1")!, planHash: sha("plano-trocado") });
  handle.push(request("read_file", { path: "README.md" }));
  await flush();
  assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["cancelled", "task-not-planned"]);
  assert.equal(results(handle).length, 0);
});

test("tarefa cancelada na 5A durante a execução: a próxima ferramenta não roda e a execução é cancelada", async () => {
  const s = setup();
  const { dto, handle } = await running(s);
  s.tasks.set("task-1", { ...s.tasks.get("task-1")!, state: "cancelled" });
  handle.push(request("read_file", { path: "README.md" }));
  await flush();
  assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["cancelled", "task-not-planned"]);
  assert.equal(results(handle).length, 0);
});

test("SR-2/I27 dinâmico: toda ferramenta de arquivo consulta o Permission Engine; sem isolamento a escrita é negada", async () => {
  const s = setup({ agentId: "developer" });
  const { dto, handle } = await running(s);
  assert.deepEqual(dto.binding.tools, ["list_files", "read_file", "write_file"]);
  s.evaluations.length = 0;
  handle.push(request("read_file", { path: "README.md" }));
  handle.push(request("read_file", { path: "../fora.txt" }));
  handle.push(request("write_file", { path: "docs/novo.md", content: "oi" }));
  handle.push(request("run_command", { argv: '["npm","test"]' }));
  handle.push(request("read_file", { path: "README.md", extra: "x" }));
  await flush();
  assert.deepEqual(
    s.evaluations.map((item) => [item.kind, item.path]),
    [["read", "README.md"], ["read", "../fora.txt"], ["write", "docs/novo.md"]],
    "cada ferramenta de arquivo com argumentos válidos passou pelo motor, antes de agir",
  );
  const outcomes = results(handle);
  assert.equal(outcomes[0]!.ok, true);
  assert.match(outcomes[1]!.data, /^denied:/);
  assert.equal(outcomes[2]!.data, "denied:isolation-unavailable", "isolationEnabled: false nega toda escrita, por esse motivo");
  assert.equal(outcomes[3]!.data, "tool-not-allowed", "run_command fora da lista (Z15)");
  assert.equal(outcomes[4]!.data, "invalid-arguments");
});

test("com isolamento (teste): escrita permitida gera changeset validado; governança negada; segredo reprova a validação", async () => {
  const s = setup({ agentId: "developer", isolation: true });
  const ok = await running(s);
  ok.handle.push(request("write_file", { path: "docs/novo.md", content: "texto novo" }));
  ok.handle.push(request("write_file", { path: "packages/agent-catalog/src/governance.ts", content: "x" }));
  // Caixa: o motor recusa o que diverge do escopo (readme.md); o workspace recusa o que colide com um arquivo existente.
  ok.handle.push(request("write_file", { path: "docs/Guia.md", content: "colisão de caixa" }));
  ok.handle.push(request("write_file", { path: "readme.md", content: "fora da caixa do escopo" }));
  ok.handle.push(JSON.stringify({ type: "done", reason: "finished" }));
  await flush();
  const outcomes = results(ok.handle);
  assert.deepEqual(outcomes.map((item) => item.ok), [true, false, false, false]);
  assert.match(outcomes[1]!.data, /^denied:governance/);
  assert.equal(outcomes[2]!.data, "case-collision");
  assert.equal(outcomes[3]!.data, "denied:case-mismatch");
  const done = s.coordinator.get(ok.dto.executionId);
  assert.equal(done.state, "completed");
  assert.equal(done.result!.changedFiles, 1);
  assert.match(done.result!.changesetSha256!, /^[0-9a-f]{64}$/);
  const bad = await running(s, "task-2");
  bad.handle.push(request("write_file", { path: "docs/chave.md", content: `${PEM_HEADER}\n${"A".repeat(40)}` }));
  bad.handle.push(JSON.stringify({ type: "done", reason: "finished" }));
  await flush();
  assert.deepEqual([s.coordinator.get(bad.dto.executionId).state, s.coordinator.get(bad.dto.executionId).reason], ["failed", "validation-failed"]);
});

test("5B.6: run_command só com argv IDÊNTICO ao vínculo, cobrando rodada; só o código de saída volta (Z18)", async () => {
  const digest = `sha256:${"e".repeat(64)}`;
  const runs: { argv: readonly string[]; bytes: number }[] = [];
  const sandbox: SandboxPort = {
    imageDigest: digest,
    async run(argv, input) {
      runs.push({ argv, bytes: input.length });
      return { status: "completed", exitCode: 0, stop: "not-requested" };
    },
    removeOrphans: async () => 2,
  };
  const s = setup({ sandbox, commands: [["node", "--version"]], budget: { ...DEFAULT_EXECUTION_BUDGET, sandboxRounds: 1 } });
  const { dto, handle } = await running(s);
  assert.equal(dto.binding.imageDigest, digest);
  assert.deepEqual(dto.binding.commands, [["node", "--version"]]);
  assert.ok(dto.binding.tools.includes("run_command"));
  handle.push(request("run_command", { argv: '["node","--version","--extra"]' }));
  handle.push(request("run_command", { argv: '["node","--version"]' }));
  handle.push(request("run_command", { argv: '["node","--version"]' }));
  await flush();
  const outcomes = results(handle);
  assert.equal(outcomes[0]!.data, "command-not-approved");
  assert.equal(outcomes[1]!.data, "status:completed;exit:0");
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0]!.argv, ["node", "--version"]);
  assert.ok(runs[0]!.bytes > 0, "workspace enviado por tar");
  assert.equal(s.coordinator.get(dto.executionId).reason, "budget-sandboxRounds", "segunda rodada além do orçamento");
  assert.equal(await s.coordinator.recover(), 2, "recuperação remove órfãos pelo sandbox");
});

test("SR-5/S18: encerramento PARA a ativa e a marca interrompida (failed/runtime-restarted, nunca cancelada nem concluída); runtime novo não conhece execuções antigas", async () => {
  const s = setup();
  const { dto, handle } = await running(s);
  await s.coordinator.shutdown();
  assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["failed", "runtime-restarted"]);
  assert.equal(handle.killed, true);
  const fresh = setup();
  assert.equal(errorCode(() => fresh.coordinator.get(dto.executionId)), "not-found:404");
  assert.equal(await fresh.coordinator.recover(), 0);
});

test("revisão cruzada (achado 1): filho que envia `done` e sai durante uma rodada do sandbox conclui — a saída entra na mesma fila", async () => {
  let release: () => void = () => undefined;
  const sandbox: SandboxPort = {
    imageDigest: `sha256:${"e".repeat(64)}`,
    run: () => new Promise((resolve) => (release = () => resolve({ status: "completed", exitCode: 0, stop: "not-requested" }))),
    removeOrphans: async () => 0,
  };
  const s = setup({ sandbox, commands: [["node", "--version"]] });
  const { dto, handle } = await running(s);
  handle.push(request("run_command", { argv: '["node","--version"]' }));
  handle.push(JSON.stringify({ type: "done", reason: "finished" }));
  handle.exit(0);
  await flush();
  release();
  await flush();
  assert.equal(s.coordinator.get(dto.executionId).state, "completed", "o done enfileirado não é perdido pela saída");
});

test("revisão de segurança (M2): inundação de mensagens com uma ação pendente encerra o laço em vez de crescer a memória", async () => {
  const sandbox: SandboxPort = { imageDigest: `sha256:${"e".repeat(64)}`, run: () => new Promise(() => undefined), removeOrphans: async () => 0 };
  const s = setup({ sandbox, commands: [["node", "--version"]] });
  const { dto, handle } = await running(s);
  handle.push(request("run_command", { argv: '["node","--version"]' }));
  for (let i = 0; i < 1000; i += 1) handle.push(JSON.stringify({ type: "step", summary: "x" }));
  await flush();
  const final = s.coordinator.get(dto.executionId);
  assert.deepEqual([final.state, final.reason], ["failed", "loop-protocol"]);
  assert.equal(handle.killed, true);
});

// ---------------------------------------------------------------------------
// Adendo 3 (2026-12-23): M1 (parada confirmada da rodada), M3 (processo e isolamento),
// recuperação fail-closed, validação na preparação e integridade da aprovação.
// ---------------------------------------------------------------------------

type RoundReply = Awaited<ReturnType<SandboxPort["run"]>>;

/** Sandbox falso que respeita o sinal: ao abortar, responde com a parada informada. */
function abortableSandbox(onAbort: (() => Promise<RoundReply>) | "never") {
  const seen: { aborted: boolean } = { aborted: false };
  const sandbox: SandboxPort = {
    imageDigest: `sha256:${"e".repeat(64)}`,
    run: (_argv, _input, _limits, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          seen.aborted = true;
          if (onAbort === "never") return;
          onAbort().then(resolve, reject);
        });
      }),
    removeOrphans: async () => 0,
  };
  return { sandbox, seen };
}

async function inRound(sandbox: SandboxPort, launcherOptions?: Parameters<typeof fakeLauncher>[0]) {
  const s = setup({ sandbox, commands: [["node", "--version"]], launcherOptions });
  const { dto, handle } = await running(s);
  handle.push(request("run_command", { argv: '["node","--version"]' }));
  await flush();
  return { s, dto, handle };
}

test("M1: cancelar durante a rodada aborta o sinal; só fica 'cancelled' quando a rodada CONFIRMA a parada e o processo sai", async () => {
  let confirm: () => void = () => undefined;
  const { sandbox, seen } = abortableSandbox(() => new Promise((resolve) => (confirm = () => resolve({ status: "cancelled", exitCode: null, stop: "confirmed" }))));
  const { s, dto, handle } = await inRound(sandbox);
  const requested = s.coordinator.cancel(dto.executionId);
  assert.equal(seen.aborted, true, "o sinal da rodada foi abortado");
  assert.equal(handle.killed, true);
  await flush();
  const pending = s.coordinator.get(dto.executionId);
  assert.deepEqual([requested.stopRequested, pending.state, pending.stopRequested], [true, "running", true], "sem confirmação do sandbox, nada de 'cancelada'");
  confirm();
  await flush();
  const final = s.coordinator.get(dto.executionId);
  assert.deepEqual([final.state, final.reason, final.stopRequested], ["cancelled", "cancelled-by-user", false]);
  assert.equal(results(handle).length, 0, "nenhum resultado da rodada cancelada volta ao laço");
});

test("M1: parada da rodada NÃO confirmada (motor responde em execução, falha ou some) → failed/sandbox-stop-unconfirmed", async () => {
  for (const reply of [async (): Promise<RoundReply> => ({ status: "cancelled", exitCode: null, stop: "unconfirmed" }), async (): Promise<RoundReply> => { throw new Error("docker indisponível"); }]) {
    const { sandbox } = abortableSandbox(reply);
    const { s, dto } = await inRound(sandbox);
    s.coordinator.cancel(dto.executionId);
    await flush();
    const final = s.coordinator.get(dto.executionId);
    assert.deepEqual([final.state, final.reason], ["failed", "sandbox-stop-unconfirmed"]);
  }
});

test("M1/M3: sandbox que nunca responde ou processo que não sai → failed não confirmado depois de STOP_CONFIRM_MS (nunca 'cancelled')", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sandbox } = abortableSandbox("never");
  const round = await inRound(sandbox);
  round.s.coordinator.cancel(round.dto.executionId);
  t.mock.timers.tick(STOP_CONFIRM_MS - 1);
  await flush();
  assert.equal(round.s.coordinator.get(round.dto.executionId).state, "running");
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual([round.s.coordinator.get(round.dto.executionId).state, round.s.coordinator.get(round.dto.executionId).reason], ["failed", "sandbox-stop-unconfirmed"]);

  const stubborn = setup({ launcherOptions: { stubborn: true } });
  const { dto } = await running(stubborn);
  stubborn.coordinator.cancel(dto.executionId);
  t.mock.timers.tick(STOP_CONFIRM_MS);
  await flush();
  assert.deepEqual([stubborn.coordinator.get(dto.executionId).state, stubborn.coordinator.get(dto.executionId).reason], ["failed", "stop-unconfirmed"]);
  assert.equal(stubborn.coordinator.activeCount(), 0);
  // O processo pode estar vivo: NENHUMA outra execução é aprovada até intervenção (revisão, achado 1).
  const next = stubborn.coordinator.prepare("conv-1", "task-2", "code-reviewer");
  assert.equal(errorCode(() => approve(stubborn, next)), "intervention-required:503");
  assert.equal(stubborn.launcher.handles.length, 1, "nenhum segundo processo");
});

test("M1: concorrência — conclusão, orçamento e cancelamento no mesmo ciclo: a PRIMEIRA causa vence, uma única transição terminal", async () => {
  const s = setup();
  const { dto, handle } = await running(s);
  handle.push(JSON.stringify({ type: "done", reason: "finished" }));
  s.coordinator.cancel(dto.executionId); // antes de a fila processar o `done`
  s.coordinator.cancel(dto.executionId);
  await flush();
  const final = s.coordinator.get(dto.executionId);
  assert.deepEqual([final.state, final.reason], ["cancelled", "cancelled-by-user"]);
  assert.equal(final.history.filter((entry) => ["completed", "cancelled", "failed"].includes(entry.state)).length, 1);
  assert.equal(final.result, null, "o `done` que chegou depois do pedido de parada não valida nada");
});

test("M3: lançador sem isolamento completo (rede no Node 24) → aprovação recusada ANTES de consumir; start também recusa (fail-closed)", async () => {
  const s = setup({ launcherOptions: { isolation: { filesystem: true, childProcesses: true, workers: true, network: false, signals: false } } });
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(errorCode(() => approve(s, dto)), "isolation-unavailable:423");
  const after = s.coordinator.get(dto.executionId);
  assert.equal(after.state, "awaiting-approval", "nada consumido nem lançado");
  assert.equal(s.launcher.handles.length, 0);
  // O código certo continua valendo: a recusa não contou como tentativa.
  assert.equal(errorCode(() => approve(s, dto)), "isolation-unavailable:423");
  // Com o portão fechado, a resposta continua 423 do portão (verificado antes).
  const closed = setup({ gate: S20_GATE, launcherOptions: { isolation: { filesystem: true, childProcesses: true, workers: true, network: false, signals: false } } });
  const c = closed.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(errorCode(() => approve(closed, c)), "execution-gate-closed:423");
});

test("recuperação fail-closed: sem recover() concluído, ou com falha do motor, nenhuma aprovação é aceita", async () => {
  const pending = setup({ skipRecover: true });
  const a = pending.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(errorCode(() => approve(pending, a)), "recovery-pending:503");
  const broken = setup({ skipRecover: true, sandbox: { imageDigest: `sha256:${"e".repeat(64)}`, run: async () => ({ status: "completed", exitCode: 0, stop: "not-requested" }), removeOrphans: async () => { throw new Error("motor indisponível"); } } });
  await assert.rejects(broken.coordinator.recover());
  const b = broken.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(errorCode(() => approve(broken, b)), "recovery-pending:503");
  assert.equal(b.state, "awaiting-approval");
});

test("preparação valida o vínculo como o Approval Service: orçamento acima da diretriz, comandos inválidos e imagem malformada são recusados JÁ no prepare", () => {
  const cases: Array<Partial<CoordinatorOptions>> = [
    { budget: { ...DEFAULT_EXECUTION_BUDGET, steps: DEFAULT_EXECUTION_BUDGET.steps + 1 } },
    { budget: { ...DEFAULT_EXECUTION_BUDGET, modelTokens: 1000 } },
    { commands: [["rm", "-rf", "\n"]], sandbox: { imageDigest: `sha256:${"e".repeat(64)}`, run: async () => ({ status: "completed", exitCode: 0, stop: "not-requested" }), removeOrphans: async () => 0 } },
    { sandbox: { imageDigest: "latest", run: async () => ({ status: "completed", exitCode: 0, stop: "not-requested" }), removeOrphans: async () => 0 } },
  ];
  for (const overrides of cases) {
    const s = setup(overrides);
    assert.equal(errorCode(() => s.coordinator.prepare("conv-1", "task-1", "code-reviewer")), "approval-refused:403", JSON.stringify(overrides));
  }
});

test("integridade: hash e código de uma execução não aprovam OUTRA (troca de tarefa); idempotência exige a mesma conversa", async () => {
  const s = setup();
  await flush();
  const a = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  const b = s.coordinator.prepare("conv-1", "task-2", "code-reviewer");
  assert.notEqual(a.bindingHash, b.bindingHash);
  assert.equal(errorCode(() => s.coordinator.approve(b.executionId, { bindingHash: a.bindingHash, code: s.codes.get(b.executionId)! })), "binding-changed:409");
  assert.equal(errorCode(() => s.coordinator.approve(b.executionId, { bindingHash: b.bindingHash, code: s.codes.get(a.executionId)! })), "invalid-approval-code:403");
  // Outra conversa com o mesmo id de tarefa não reaproveita a execução preparada.
  assert.notEqual(s.coordinator.prepare("conv-2", "task-1", "code-reviewer").executionId, a.executionId);
});

test("encerramento com processo que não confirma a saída: resolve depois de STOP_CONFIRM_MS com failed/stop-unconfirmed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = setup({ launcherOptions: { stubborn: true } });
  const { dto } = await running(s);
  let done = false;
  const closing = s.coordinator.shutdown().then(() => void (done = true));
  await flush();
  assert.equal(done, false);
  t.mock.timers.tick(STOP_CONFIRM_MS);
  await closing;
  assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["failed", "stop-unconfirmed"]);
});

test("integridade: o hash que o Approval Service aprovou precisa ser o que a pessoa viu (serviço adulterado → recusa, nada lançado)", async () => {
  const real = createApprovalService(catalog.ids);
  const tampered = { ...real, approve: (request: Parameters<typeof real.approve>[0], approver: Parameters<typeof real.approve>[1]) => ({ ...real.approve(request, approver), paramsHash: "f".repeat(64) }) };
  const s = setup({ approvals: tampered as typeof real });
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(errorCode(() => approve(s, dto)), "approval-refused:403");
  assert.equal(s.launcher.handles.length, 0);
});

test("M3 (defesa em profundidade): isolamento que se degrada entre a aprovação e o lançamento → start recusa, nada é lançado", async () => {
  let reads = 0;
  const degrading = fakeLauncher();
  const launcher = {
    handles: degrading.handles,
    get isolation(): LoopIsolation {
      reads += 1;
      return reads === 1 ? FULL_ISOLATION : { ...FULL_ISOLATION, network: false, signals: false };
    },
    launch: () => degrading.launch(),
  };
  const s = setup({ launcher });
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  approve(s, dto);
  await flush();
  const final = s.coordinator.get(dto.executionId);
  assert.deepEqual([final.state, final.reason], ["failed", "isolation-unavailable"]);
  assert.equal(degrading.handles.length, 0);
});

test("revisão, achado 2: assinante que cancela durante `preparing` → nada é lançado (sem filho órfão)", async () => {
  const s = setup();
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  s.coordinator.subscribe((event) => {
    if (event.executionId === dto.executionId && event.state === "preparing") s.coordinator.cancel(dto.executionId);
  });
  approve(s, dto);
  await flush();
  assert.equal(s.coordinator.get(dto.executionId).state, "cancelled");
  assert.equal(s.launcher.handles.length, 0, "nenhum processo lançado");
});

test("revisão, achado 3: durante o encerramento nada é preparado nem aprovado", async () => {
  const s = setup();
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  const closing = s.coordinator.shutdown();
  assert.equal(errorCode(() => s.coordinator.prepare("conv-1", "task-2", "code-reviewer")), "runtime-closing:503");
  assert.equal(errorCode(() => approve(s, dto)), "execution-not-awaiting:409");
  await closing;
  assert.equal(s.launcher.handles.length, 0);
});

test("revisão, achado 4: recover() roda UMA vez (memorizada); falha é definitiva", async () => {
  let calls = 0;
  let fail = true;
  const s = setup({ skipRecover: true, sandbox: { imageDigest: `sha256:${"e".repeat(64)}`, run: async () => ({ status: "completed", exitCode: 0, stop: "not-requested" }), removeOrphans: async () => { calls += 1; if (fail) throw new Error("x"); return 0; } } });
  await assert.rejects(s.coordinator.recover());
  fail = false;
  await assert.rejects(s.coordinator.recover(), "não vira sucesso numa segunda chamada");
  assert.equal(calls, 1, "removeOrphans nunca roda de novo (poderia remover contêiner vivo)");
  assert.equal(s.coordinator.recoveryState(), "failed");
});

test("M1 (revisão, achado 4): rodada cuja REMOÇÃO do contêiner não se confirma → failed não confirmado e fila travada", async () => {
  const sandbox: SandboxPort = { imageDigest: `sha256:${"e".repeat(64)}`, run: async () => ({ status: "completed", exitCode: 0, stop: "not-requested", removal: "unconfirmed" }), removeOrphans: async () => 0 };
  const { s, dto } = await inRound(sandbox);
  await flush();
  const final = s.coordinator.get(dto.executionId);
  assert.deepEqual([final.state, final.reason], ["failed", "sandbox-stop-unconfirmed"]);
  const next = s.coordinator.prepare("conv-1", "task-2", "code-reviewer");
  assert.equal(errorCode(() => approve(s, next)), "intervention-required:503");
});

test("revisão de backend, bug 1: tarefa cancelada → execução AGUARDANDO aprovação encerrada já (sem ocupar capacidade); outra tarefa intacta", async () => {
  const s = setup();
  await flush();
  const a = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  const b = s.coordinator.prepare("conv-1", "task-2", "code-reviewer");
  s.coordinator.taskChanged("conv-1", "task-1");
  assert.equal(s.coordinator.get(a.executionId).state, "awaiting-approval", "tarefa ainda planejada: nada muda");
  s.tasks.set("task-1", { ...s.tasks.get("task-1")!, state: "cancelled" });
  s.coordinator.taskChanged("conv-1", "task-1");
  assert.deepEqual([s.coordinator.get(a.executionId).state, s.coordinator.get(a.executionId).reason], ["cancelled", "task-not-planned"]);
  assert.equal(s.coordinator.get(b.executionId).state, "awaiting-approval");
  // Conversa diferente com o mesmo id de tarefa não é afetada.
  s.coordinator.taskChanged("conv-2", "task-2");
  assert.equal(s.coordinator.get(b.executionId).state, "awaiting-approval");
});

test("contrato `revision` (revisão de frontend F2): cresce a cada mudança emitida, inclusive pedido de parada sem mudar updatedAt", async () => {
  const s = setup({ launcherOptions: { stubborn: true } });
  const { dto } = await running(s);
  const before = s.coordinator.get(dto.executionId);
  const requested = s.coordinator.cancel(dto.executionId);
  assert.equal(requested.updatedAt, before.updatedAt, "o pedido de parada não muda o horário");
  assert.ok(requested.revision > before.revision, "mas a revisão cresce");
  const revisions = s.events.filter((event) => event.executionId === dto.executionId).map((event) => event.revision);
  assert.ok(revisions.every((value, index) => index === 0 || value > revisions[index - 1]!), `monotônica: ${revisions.join(",")}`);
});

// Revisão de testes (IA, 2026-12-23): mutantes sobreviventes C5, C6, C8.

test("C5: agente RETIRADO do plano com o mesmo planHash → aprovação recusada (binding-changed) e execução cancelada", async () => {
  const s = setup();
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  s.tasks.set("task-1", { ...s.tasks.get("task-1")!, agentIds: [] });
  assert.equal(errorCode(() => approve(s, dto)), "binding-changed:409");
  assert.deepEqual([s.coordinator.get(dto.executionId).state, s.coordinator.get(dto.executionId).reason], ["cancelled", "task-not-planned"]);
  assert.equal(s.launcher.handles.length, 0);
});

test("C6: o código do terminal vale sem diferenciar maiúsculas e minúsculas (só normalização, mesma entropia)", async () => {
  const s = setup();
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  const lower = s.codes.get(dto.executionId)!.toLowerCase();
  assert.equal(s.coordinator.approve(dto.executionId, { bindingHash: dto.bindingHash, code: lower }).state, "queued");
});

test("C8: launch() reentrante que cancela a execução → o filho recém-lançado é morto, nunca fica sem dono", async () => {
  let coordinatorRef: ReturnType<typeof createExecutionCoordinator> | null = null;
  let target = "";
  const inner = fakeLauncher();
  const reentrant: typeof inner = {
    ...inner,
    launch() {
      const handle = inner.launch();
      coordinatorRef!.cancel(target);
      return handle;
    },
  };
  const s = setup({ launcher: reentrant });
  coordinatorRef = s.coordinator;
  await flush();
  const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  target = dto.executionId;
  approve(s, dto);
  await flush();
  assert.equal(inner.handles.length, 1);
  assert.equal(inner.handles[0]!.killed, true, "filho morto");
  assert.equal(s.coordinator.get(dto.executionId).state, "cancelled");
});

test("Z22: código de aprovação com 8 símbolos do alfabeto sem ambíguos, todos os símbolos alcançáveis (gerador uniforme)", () => {
  const s = setup();
  const seen = new Set<string>();
  for (let round = 0; round < 200; round += 1) {
    const dto = s.coordinator.prepare("conv-1", "task-1", "code-reviewer");
    const code = s.codes.get(dto.executionId)!;
    assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/, "sem I, O, 0 e 1");
    for (const symbol of code) seen.add(symbol);
    s.coordinator.cancel(dto.executionId);
  }
  // 1600 símbolos: com gerador uniforme a chance de faltar algum dos 32 é desprezível (< 1e-20).
  assert.equal(seen.size, 32);
});

test("revisão da PR #4, P1: etapa somente leitura aprova revisor e recusa (423, sem consumir nada) papel escritor", async () => {
  const readOnly: ExecutionGate = { realExecution: true, s20Stage: "read-only" };
  const writer = setup({ agentId: "developer", gate: readOnly });
  const dto = writer.coordinator.prepare("conv-1", "task-1", "developer");
  assert.equal(dto.state, "awaiting-approval", "preparar (prévia) continua possível");
  assert.equal(errorCode(() => approve(writer, dto)), "execution-gate-closed:423");
  assert.equal(writer.launcher.handles.length, 0, "nada lançado");
  // A recusa vem antes do código: a execução continua aguardando e repetir dá a mesma recusa (não esgota tentativas).
  assert.equal(writer.coordinator.get(dto.executionId).state, "awaiting-approval");
  for (let i = 0; i < MAX_CODE_ATTEMPTS + 1; i += 1) assert.equal(errorCode(() => approve(writer, dto)), "execution-gate-closed:423");
  assert.equal(writer.coordinator.get(dto.executionId).state, "awaiting-approval");
  const reviewer = setup({ agentId: "code-reviewer", gate: readOnly });
  const ok = reviewer.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(approve(reviewer, ok).state, "queued");
});

test("revisão da PR #4, P1: realExecution com etapa closed recusa todo papel; etapas são cumulativas e nenhuma libera modo desconhecido", () => {
  const closedStage = setup({ gate: { realExecution: true, s20Stage: "closed" } });
  const dto = closedStage.coordinator.prepare("conv-1", "task-1", "code-reviewer");
  assert.equal(errorCode(() => approve(closedStage, dto)), "execution-gate-closed:423");
  assert.deepEqual(S20_STAGES, ["closed", "read-only", "docs", "tests", "write"]);
  assert.deepEqual(accessModesForStage("closed"), []);
  assert.deepEqual(accessModesForStage("read-only"), ["read-only"]);
  for (let index = 1; index < S20_STAGES.length; index += 1) {
    for (const mode of accessModesForStage(S20_STAGES[index - 1]!)) assert.ok(accessModesForStage(S20_STAGES[index]!).includes(mode), `${S20_STAGES[index]} inclui ${mode}`);
  }
  for (const stage of S20_STAGES) {
    assert.equal(gateAllows({ realExecution: false, s20Stage: stage }, "read-only"), false, `portão fechado, ${stage}`);
    assert.equal(gateAllows({ realExecution: true, s20Stage: stage }, undefined), false);
    assert.equal(gateAllows({ realExecution: true, s20Stage: stage }, "publish"), false);
  }
  assert.equal(gateAllows({ realExecution: true, s20Stage: "__proto__" as never }, "read-only"), false, "etapa fora da lista");
  assert.equal(gateAllows(S20_GATE, "read-only"), false);
});

test("revisão da PR #4, P1: etapa reduzida entre a aprovação e o lançamento → nada é lançado (conferência em profundidade)", async () => {
  const gate = { realExecution: true, s20Stage: "write" as ExecutionGate["s20Stage"] };
  const s = setup({ agentId: "developer", gate });
  const dto = s.coordinator.prepare("conv-1", "task-1", "developer");
  assert.equal(approve(s, dto).state, "queued");
  gate.s20Stage = "read-only";
  await flush();
  assert.equal(s.launcher.handles.length, 0);
  const after = s.coordinator.get(dto.executionId);
  assert.equal(after.state, "failed");
});
