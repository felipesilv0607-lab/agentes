/**
 * Approval Service (ADR 0004, S1/S2; I25–I26): expirada, reutilizada, plano ou
 * parâmetros alterados, agente ou orquestrador tentando aprovar.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { ApprovalError, APPROVAL_TTL_MS, createApprovalService, MAX_PENDING_APPROVALS, MAX_RETIRED_APPROVALS, paramsHashOf, normalizeRequest } from "../src/approval/approvalService.ts";
import type { ApprovalRequest } from "../src/approval/approvalService.ts";
import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createHash } from "node:crypto";
import { canonicalExecutionBinding, DEFAULT_EXECUTION_BUDGET } from "../../../packages/contracts/src/execution.ts";

const ids = loadRuntimeCatalog(DEFAULT_REPO_ROOT).ids;
const human = { kind: "human", id: "pessoa-local" } as const;

const request = (overrides: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  taskId: "task-1",
  planHash: "a".repeat(64),
  agentId: "code-reviewer",
  baseCommit: "b".repeat(40),
  tools: ["read_file", "list_dir"],
  network: "none",
  limits: { cpus: 1, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 },
  restrictedGrants: [],
  imageDigest: `sha256:${"c".repeat(64)}`,
  commands: [],
  budget: { ...DEFAULT_EXECUTION_BUDGET },
  ...overrides,
});

const code = (fn: () => unknown): string => {
  try {
    fn();
    return "ok";
  } catch (error) {
    return error instanceof ApprovalError ? error.code : `inesperado: ${String(error)}`;
  }
};

test("aprovação humana válida é consumida uma única vez (I25: reutilizada)", () => {
  const service = createApprovalService(ids);
  const record = service.approve(request(), human);
  assert.match(record.paramsHash, /^[0-9a-f]{64}$/);
  assert.ok(Object.isFrozen(record));
  assert.equal(service.consume(record.approvalId, request()).approvalId, record.approvalId);
  assert.equal(code(() => service.consume(record.approvalId, request())), "approval-used");
  assert.equal(service.pendingCount(), 0);
});

test("aprovação expirada é recusada (I25) e também não pode ser reutilizada", () => {
  let clock = 1_000_000;
  const service = createApprovalService(ids, { now: () => clock });
  const record = service.approve(request(), human);
  clock += APPROVAL_TTL_MS;
  assert.equal(code(() => service.consume(record.approvalId, request())), "approval-expired");
  assert.equal(code(() => service.consume(record.approvalId, request())), "approval-used");
});

test("qualquer parâmetro alterado invalida a aprovação (plano, agente, commit, ferramentas, limites, concessões)", () => {
  const variants: Partial<ApprovalRequest>[] = [
    { planHash: "c".repeat(64) },
    { agentId: "security-reviewer" },
    { baseCommit: "d".repeat(40) },
    { tools: ["read_file", "list_dir", "write_file"] },
    { limits: { cpus: 2, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 } },
    { restrictedGrants: [".github/workflows/**"] },
    { taskId: "task-2" },
  ];
  for (const variant of variants) {
    const service = createApprovalService(ids);
    const record = service.approve(request(), human);
    assert.equal(code(() => service.consume(record.approvalId, request(variant))), "approval-mismatch", JSON.stringify(variant));
    // Tentativa inválida consome: não há segunda chance com os parâmetros certos.
    assert.equal(code(() => service.consume(record.approvalId, request())), "approval-used");
  }
  // Ordem de ferramentas não muda o hash (normalização), conteúdo sim.
  assert.equal(paramsHashOf(normalizeRequest(request({ tools: ["list_dir", "read_file"] }), new Set(ids))), paramsHashOf(normalizeRequest(request(), new Set(ids))));
});

test("agente, orquestrador ou aprovador não humano nunca aprovam (I26)", () => {
  const service = createApprovalService(ids);
  assert.equal(code(() => service.approve(request({ agentId: "developer" }), { kind: "human", id: "developer" })), "self-approval");
  for (const id of ids.filter((id) => id !== "code-reviewer")) {
    assert.equal(code(() => service.approve(request(), { kind: "human", id })), "approver-not-human", id);
  }
  for (const id of ["orchestrator", "runtime", "system"]) assert.equal(code(() => service.approve(request(), { kind: "human", id })), "approver-not-human", id);
  for (const approver of [{ kind: "agent", id: "x" }, { kind: "human", id: "" }, { kind: "human", id: "-x" }, null]) {
    assert.equal(code(() => service.approve(request(), approver as never)), "approver-not-human", JSON.stringify(approver));
  }
  assert.equal(service.pendingCount(), 0);
});

test("requisição malformada é recusada (falha fechada)", () => {
  const service = createApprovalService(ids);
  const bad: unknown[] = [
    { ...request(), extra: 1 },
    request({ agentId: "agente-inexistente" }),
    request({ planHash: "x" }),
    request({ baseCommit: "HEAD" }),
    request({ network: "bridge" as never }),
    request({ tools: ["read_file", "read_file"] }),
    request({ tools: ["rm -rf /"] }),
    request({ limits: { cpus: 0, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 } }),
    request({ limits: { cpus: 1, memoryMiB: 1024, pids: 256, timeoutSeconds: 600 } as never }),
    request({ taskId: "../x" }),
  ];
  for (const item of bad) assert.equal(code(() => service.approve(item as ApprovalRequest, human)), "invalid-request", JSON.stringify(item));
});

test("cancelamento revoga aprovações pendentes da tarefa", () => {
  const service = createApprovalService(ids);
  const a = service.approve(request(), human);
  const b = service.approve(request({ taskId: "task-2" }), human);
  assert.equal(service.revokeTask("task-1"), 1);
  assert.equal(code(() => service.consume(a.approvalId, request())), "approval-used");
  assert.equal(service.consume(b.approvalId, request({ taskId: "task-2" })).taskId, "task-2");
});

test("revisão 2026-12-17: identidades comparadas sem caixa e requisição copiada uma única vez (getter não troca valor validado)", () => {
  const service = createApprovalService(ids);
  for (const id of ["Developer", "ORCHESTRATOR", "Coordinator", "Runtime"]) {
    assert.ok(["approver-not-human", "self-approval"].includes(code(() => service.approve(request(), { kind: "human", id }))), id);
  }
  assert.equal(code(() => service.approve(request({ agentId: "developer" }), { kind: "human", id: "DEVELOPER" })), "self-approval");
  // Getter que devolve um valor na validação e outro na cópia.
  let reads = 0;
  const limits = { memoryMiB: 512, pids: 64, timeoutSeconds: 60, workspaceMiB: 128, get cpus() { reads += 1; return reads === 1 ? 1 : 999; } };
  const normalized = normalizeRequest({ ...request(), limits } as ApprovalRequest, new Set(ids));
  assert.equal(normalized.limits.cpus, 1);
  assert.equal(reads, 1);
  assert.equal(code(() => normalizeRequest(undefined as never, new Set(ids))), "invalid-request");
});

test("RV-B-M2 (d): concessões só dentro de RESTRICTED_WRITE_GLOBS; `**` e áreas comuns são recusadas", () => {
  const service = createApprovalService(ids);
  for (const grants of [[".github/**"], [".github/workflows/**"], [".github/workflows/deploy.yml"], [".github/*.yml"], [".github/dependabot.yml", ".github/workflows/**"]]) {
    assert.ok(service.approve(request({ restrictedGrants: grants }), human).approvalId, JSON.stringify(grants));
  }
  for (const grants of [["**"], ["*"], ["**/*"], ["docs/**"], ["apps/runtime/src/**"], [".github"], [".github/"], ["*/workflows/**"], [".git*/**"], [".github/../src/**"], [".github/./x"], [".github//x"], [".GITHUB/**"], [".github/**", "docs/**"]]) {
    assert.equal(code(() => service.approve(request({ restrictedGrants: grants }), human)), "invalid-request", JSON.stringify(grants));
  }
});

test("RV-B-M2 (c): limites aprovados usam os mesmos tetos e regras do Sandbox Runner", async () => {
  const { buildCreateArgs } = await import("../src/sandbox/dockerRunner.ts");
  const { EXECUTION_LIMIT_CEILINGS } = await import("../src/sandbox/limits.ts");
  const image = `registry.local/agentes/base@sha256:${"e".repeat(64)}`;
  const base = { cpus: 1, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 };
  const cases = [
    base,
    { ...base, cpus: EXECUTION_LIMIT_CEILINGS.cpus },
    { ...base, cpus: EXECUTION_LIMIT_CEILINGS.cpus + 1 }, // antes: o runner aceitava até 8
    { ...base, memoryMiB: EXECUTION_LIMIT_CEILINGS.memoryMiB },
    { ...base, memoryMiB: EXECUTION_LIMIT_CEILINGS.memoryMiB + 1 }, // antes: o runner aceitava até 16384
    { ...base, workspaceMiB: 1024 }, // tmpfs = memória: antes a aprovação aceitava, o runner recusava
    { ...base, workspaceMiB: 2048 },
    { ...base, pids: 4097 },
    { ...base, timeoutSeconds: 3601 },
    { ...base, cpus: 1.5 },
  ];
  for (const limits of cases) {
    let approvalOk = true;
    try {
      normalizeRequest(request({ limits }), new Set(ids));
    } catch {
      approvalOk = false;
    }
    let runnerOk = true;
    try {
      buildCreateArgs(image, ["true"], limits);
    } catch {
      runnerOk = false;
    }
    assert.equal(approvalOk, runnerOk, `divergência entre aprovação e runner: ${JSON.stringify(limits)}`);
  }
  assert.equal(code(() => normalizeRequest(request({ limits: { ...base, workspaceMiB: 1024 } }), new Set(ids))), "invalid-request");
  // Tetos adotados = os mais restritivos dos dois lados (4 CPUs, 8 GiB); recusados nos dois.
  assert.deepEqual({ ...EXECUTION_LIMIT_CEILINGS }, { cpus: 4, memoryMiB: 8192, pids: 4096, timeoutSeconds: 3600, workspaceMiB: 4096 });
  for (const limits of [{ ...base, cpus: 5 }, { ...base, memoryMiB: 8193 }]) {
    assert.equal(code(() => normalizeRequest(request({ limits }), new Set(ids))), "invalid-request", JSON.stringify(limits));
    assert.throws(() => buildCreateArgs(image, ["true"], limits), JSON.stringify(limits));
  }
  assert.doesNotThrow(() => buildCreateArgs(image, ["true"], base));
});

test("limites (2026-12-23): uma aprovação válida por tarefa; a anterior é revogada", () => {
  const service = createApprovalService(ids);
  const first = service.approve(request(), human);
  const second = service.approve(request({ planHash: "c".repeat(64) }), human);
  assert.equal(service.pendingCount(), 1);
  assert.equal(code(() => service.consume(first.approvalId, request())), "approval-used");
  assert.equal(service.consume(second.approvalId, request({ planHash: "c".repeat(64) })).approvalId, second.approvalId);
});

test("limites (2026-12-23): capacidade recusa a nova aprovação sem descartar as válidas; expiradas liberam vaga", () => {
  let clock = 5_000_000;
  const service = createApprovalService(ids, { now: () => clock });
  const records = Array.from({ length: MAX_PENDING_APPROVALS }, (_, i) => service.approve(request({ taskId: `task-cap-${i}` }), human));
  assert.equal(code(() => service.approve(request({ taskId: "task-extra" }), human)), "approval-capacity");
  assert.equal(service.pendingCount(), MAX_PENDING_APPROVALS);
  // Todas as válidas continuam consumíveis (nenhuma foi despejada).
  assert.equal(service.consume(records[0]!.approvalId, request({ taskId: "task-cap-0" })).taskId, "task-cap-0");
  clock += APPROVAL_TTL_MS;
  assert.equal(service.pendingCount(), 0, "expiradas saem do mapa");
  assert.equal(code(() => service.approve(request({ taskId: "task-extra" }), human)), "ok");
  // Expirada podada: informada como expirada uma vez e depois como reutilizada.
  assert.equal(code(() => service.consume(records[1]!.approvalId, request({ taskId: "task-cap-1" }))), "approval-expired");
  assert.equal(code(() => service.consume(records[1]!.approvalId, request({ taskId: "task-cap-1" }))), "approval-used");
});

test("limites (2026-12-23): registro de aposentadas é limitado e um id esquecido continua recusado", () => {
  let clock = 9_000_000;
  const service = createApprovalService(ids, { now: () => clock });
  const firstId = service.approve(request({ taskId: "task-old" }), human).approvalId;
  service.revokeTask("task-old");
  for (let i = 0; i < MAX_RETIRED_APPROVALS; i += 1) {
    const r = service.approve(request({ taskId: `task-r-${i % 8}` }), human);
    service.consume(r.approvalId, request({ taskId: `task-r-${i % 8}` }));
    clock += 1;
  }
  assert.equal(code(() => service.consume(firstId, request({ taskId: "task-old" }))), "unknown-approval");
  assert.equal(service.pendingCount(), 0);
});

test("revisão cruzada B2/B3: relógio que volta não revive aprovação vencida; tarefa sem caixa", () => {
  // Relógio de parede volta 1 h; o monotônico avança além do prazo (cenário da revisão).
  let wall = 2_000_000;
  let mono = 0;
  const service = createApprovalService(ids, { now: () => wall, monotonic: () => mono });
  const record = service.approve(request({ taskId: "task-clock" }), human);
  wall -= 60 * 60_000;
  mono += APPROVAL_TTL_MS;
  assert.equal(code(() => service.consume(record.approvalId, request({ taskId: "task-clock" }))), "approval-expired");
  // E o contrário: relógio de parede adiantado não encurta uma aprovação válida.
  const fresh = service.approve(request({ taskId: "task-clock-2" }), human);
  wall += 24 * 60 * 60_000;
  assert.equal(service.consume(fresh.approvalId, request({ taskId: "task-clock-2" })).approvalId, fresh.approvalId);
  const upper = service.approve(request({ taskId: "Task-Case" }), human);
  const lower = service.approve(request({ taskId: "task-case" }), human);
  assert.equal(code(() => service.consume(upper.approvalId, request({ taskId: "Task-Case" }))), "approval-used");
  assert.equal(service.revokeTask("TASK-CASE"), 1);
  assert.equal(code(() => service.consume(lower.approvalId, request({ taskId: "task-case" }))), "approval-used");
});

test("5B.3 (Z21, RV-B-M2 a): o hash é o SHA-256 da forma canônica do contrato e cobre imagem, comandos e orçamento", () => {
  const base = request();
  assert.equal(paramsHashOf(normalizeRequest(base, new Set(ids))), createHash("sha256").update(canonicalExecutionBinding(normalizeRequest(base, new Set(ids))), "utf8").digest("hex"));
  const variants: Partial<ApprovalRequest>[] = [
    { imageDigest: `sha256:${"d".repeat(64)}` },
    { commands: [["npm", "test"]] },
    { budget: { ...DEFAULT_EXECUTION_BUDGET, steps: 29 } },
    { budget: { ...DEFAULT_EXECUTION_BUDGET, wallClockMs: 60_000 } },
  ];
  for (const variant of variants) {
    const service = createApprovalService(ids);
    const record = service.approve(base, human);
    assert.equal(code(() => service.consume(record.approvalId, request(variant))), "approval-mismatch", JSON.stringify(variant));
    // A tentativa trocada consumiu a aprovação: nem o pedido original passa depois (uso único).
    assert.equal(code(() => service.consume(record.approvalId, base)), "approval-used");
  }
  // Ordem dos comandos faz parte do que foi aprovado.
  const service = createApprovalService(ids);
  const ordered = service.approve(request({ commands: [["a"], ["b"]] }), human);
  assert.equal(code(() => service.consume(ordered.approvalId, request({ commands: [["b"], ["a"]] }))), "approval-mismatch");
});

test("5B.3: orçamento acima da diretriz Z23, modelo sem teto aprovado e comandos malformados são recusados", () => {
  const service = createApprovalService(ids);
  const invalid: Partial<ApprovalRequest>[] = [
    { budget: { ...DEFAULT_EXECUTION_BUDGET, steps: 31 } },
    { budget: { ...DEFAULT_EXECUTION_BUDGET, toolCalls: 0 } },
    { budget: { ...DEFAULT_EXECUTION_BUDGET, wallClockMs: 30 * 60 * 1000 + 1 } },
    { budget: { ...DEFAULT_EXECUTION_BUDGET, modelTokens: 1000 } },
    { budget: { ...DEFAULT_EXECUTION_BUDGET, extra: 1 } as never },
    { imageDigest: "sha256:abc" },
    { imageDigest: "alpine:latest" },
    { commands: [[]] },
    { commands: [["ok"], ["ok"]] },
    { commands: [["rm", "-rf\u0000/"]] },
    { commands: "npm test" as never },
    { commands: Array.from({ length: 17 }, (_, i) => [`c${i}`]) },
  ];
  for (const variant of invalid) assert.equal(code(() => service.approve(request(variant), human)), "invalid-request", JSON.stringify(variant));
  assert.equal(service.pendingCount(), 0);
});
