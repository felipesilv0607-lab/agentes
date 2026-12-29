/**
 * Execution Coordinator do Bloco 5B (ADR 0004 rev. 2, aceita em 2026-12-23; S14, S17,
 * S18, A1, SR-2, SR-4, SR-5, SR-10, SR-13, Z15, Z18, Z19, Z21, Z22, Z23).
 *
 * É um COMPONENTE do runtime, não um agente: não aprova, não escolhe ferramentas e não
 * concede permissões (S2). Coordena:
 *   - ciclo de vida pela máquina de estados do contrato (toda transição conferida por
 *     `canTransition`; transição fora da tabela é erro interno, nunca aplicada);
 *   - aprovação vinculada à execução exata: o vínculo é calculado pelo runtime (nunca
 *     vem do cliente), a pessoa confirma o hash que viu e um código de uso único exibido
 *     só no terminal (Z22); o Approval Service emite e CONSOME a aprovação na mesma
 *     operação (uso único, hash conferido de novo no consumo);
 *   - fila de tamanho 1 (S14): no máximo uma execução ativa;
 *   - laço no processo filho sem tokens (Z19), mensagens validadas pelo contrato;
 *   - Permission Engine em toda ferramenta (SR-2), uma chamada por vez (SR-10);
 *   - orçamentos Z23 cobrados ANTES de cada ação, no relógio monotônico, mais um
 *     temporizador de tempo total (falha fechada, sem changeset);
 *   - cancelamento em qualquer estado ativo (derruba o filho, revoga aprovações da
 *     tarefa, descarta o workspace);
 *   - recuperação: nada é persistido nem retomado (SR-5, S18); órfãos do sandbox são
 *     removidos na inicialização (`recover`).
 *
 * PORTÃO DA S20: com `gate.realExecution === false` (o único valor usado pelo runtime,
 * `S20_GATE`), nenhuma execução sai de `awaiting-approval`: a aprovação é recusada com
 * `execution-gate-closed`. Abrir o portão exige autorização específica do responsável.
 *
 * Nada de conteúdo (arquivos, saídas, texto do laço) vai para o DTO, eventos ou logs:
 * só estados, motivos, contagens e hashes (I28).
 */

import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";

import {
  canonicalExecutionBinding,
  canTransition,
  chargeBudget,
  DEFAULT_EXECUTION_BUDGET,
  NO_SANDBOX_IMAGE,
  newBudgetUsage,
  parseChildMessage,
  TERMINAL_STATES,
} from "../../../../packages/contracts/src/execution.ts";
import type {
  BudgetCharge,
  BudgetUsage,
  ExecutionBinding,
  ExecutionBudget,
  ExecutionDto,
  ExecutionReason,
  ExecutionState,
  ExecutionTransitionDto,
} from "../../../../packages/contracts/src/execution.ts";
import { ApprovalError, normalizeRequest } from "../approval/approvalService.ts";
import type { ApprovalService } from "../approval/approvalService.ts";
import type { PermissionEngine } from "../permissions/engine.ts";
// Nunca `sandbox/dockerRunner.ts` (nem só tipo): o cliente Docker continua inalcançável pela
// produção enquanto Z15 vale (guarda F5). A rodada chega só pela porta injetada (`SandboxPort`).
import type { ExecutionLimits as SandboxLimits } from "../sandbox/limits.ts";
import { writeTar } from "../sandbox/tar.ts";
import { validateChangeset } from "../workspace/changeset.ts";
import { DEFAULT_WORKSPACE_LIMITS } from "../workspace/workspaceManager.ts";
import type { SelectedFile, WorkspaceManifest } from "../workspace/workspaceManager.ts";
import { gateAllows } from "./gate.ts";
import type { ExecutionGate } from "./gate.ts";
import { fullyIsolated } from "./loopProcess.ts";
import type { LoopHandle, LoopLauncher } from "./loopProcess.ts";
import { commandFromArgs, createMemoryWorkspace, runFileTool, toolsForRole } from "./tools.ts";
import type { MemoryWorkspace, ToolOutcome } from "./tools.ts";

/** Mesmos valores de `DEFAULT_SANDBOX_LIMITS` (Z11; conferido em teste): CPU 1, 1 GiB, 256 processos, 600 s, 512 MiB. */
export const DEFAULT_EXECUTION_LIMITS: SandboxLimits = Object.freeze({ cpus: 1, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 });

/** Estados de uma rodada (mesmos de `SandboxStatus` do Sandbox Runner). */
export type SandboxRoundStatus = "completed" | "agent-failed" | "timeout" | "memory-limit" | "output-too-large" | "invalid-output" | "engine-failed" | "cancelled";

/** Mensagens do filho em espera (SR-10 é uma chamada por vez; folga para `step`s). */
export const MAX_QUEUED_CHILD_MESSAGES = 64;

/** Janela para aprovar uma execução preparada (mesma validade da aprovação, ADR 0006 D11). */
export const APPROVE_WINDOW_MS = 15 * 60 * 1000;
/** Tentativas de código de aprovação por execução (Z22); depois, `expired`. */
export const MAX_CODE_ATTEMPTS = 5;
/** Execuções aguardando aprovação ao mesmo tempo. */
export const MAX_AWAITING_EXECUTIONS = 16;
/** Execuções guardadas em memória (terminais mais antigas saem primeiro). */
export const MAX_STORED_EXECUTIONS = 128;
/** Identidade do aprovador: a SESSÃO local (dono do token de escrita + código do terminal), nunca o corpo. */
export const LOCAL_APPROVER_ID = "local-user";
/**
 * Prazo para CONFIRMAR uma parada pedida (M1/M3): o processo do laço precisa sair e a
 * rodada do sandbox precisa responder. Pior caso do runner depois do abort (revisão M1,
 * achado 5): guarda 15 s + estado 15 s + rm 15 s + conferência 15 s = 60 s; com margem, 90 s.
 * Sem confirmação, `failed` com `stop-unconfirmed`/`sandbox-stop-unconfirmed` (e a fila trava).
 */
export const STOP_CONFIRM_MS = 90_000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type { ExecutionGate } from "./gate.ts";

export interface ExecutionTaskInfo {
  readonly state: string;
  /** Agentes do plano da tarefa (a execução é de UM deles por vez). */
  readonly agentIds: readonly string[];
  /** SHA-256 (hex) do plano aprovado da tarefa. */
  readonly planHash: string;
}

/** Rodadas do sandbox (5B.6). `null` no runtime enquanto Z15 vale (sem imagem nem comandos). */
export interface SandboxPort {
  /** `sha256:<64 hex>` da imagem fixada. */
  readonly imageDigest: string;
  /**
   * `signal`: abortado quando a execução precisa parar (M1). Com `status: "cancelled"`, a
   * porta informa se o motor CONFIRMOU a parada (`stop`); nunca presumida. `removal`
   * `unconfirmed` = o contêiner pode continuar existindo (a fila trava; revisão M1, achado 4).
   */
  run(argv: readonly string[], input: Buffer, limits: SandboxLimits, signal: AbortSignal): Promise<{ readonly status: SandboxRoundStatus; readonly exitCode: number | null; readonly stop: "not-requested" | "confirmed" | "unconfirmed"; readonly removal?: "confirmed" | "unconfirmed" | "not-created" }>;
  removeOrphans(): Promise<number>;
}

export interface CoordinatorOptions {
  readonly approvals: ApprovalService;
  readonly engine: PermissionEngine;
  readonly accessModeOf: (agentId: string) => string | undefined;
  readonly gate: ExecutionGate;
  readonly taskInfo: (conversationId: string, taskId: string) => ExecutionTaskInfo | null;
  readonly baseCommit: () => string;
  readonly workspace: (agentId: string, baseCommit: string) => { readonly files: readonly SelectedFile[]; readonly manifest: WorkspaceManifest };
  readonly launcher: LoopLauncher | null;
  readonly sandbox: SandboxPort | null;
  /** Comandos fixos oferecidos (Z15: vazio no runtime). */
  readonly commands?: readonly (readonly string[])[];
  /** Mostra o código de uso único SÓ no terminal do runtime (Z22). */
  readonly announceCode: (executionId: string, code: string) => void;
  readonly budget?: ExecutionBudget;
  readonly limits?: SandboxLimits;
  readonly approveWindowMs?: number;
  readonly now?: () => Date;
  readonly monotonic?: () => number;
}

export type ExecutionErrorCode =
  | "invalid-request"
  | "not-found"
  | "task-not-planned"
  | "capacity"
  | "execution-gate-closed"
  | "execution-not-awaiting"
  | "execution-busy"
  | "binding-changed"
  | "invalid-approval-code"
  | "approval-refused"
  | "isolation-unavailable"
  | "recovery-pending"
  | "intervention-required"
  | "runtime-closing";

const STATUS_OF: Readonly<Record<ExecutionErrorCode, number>> = {
  "invalid-request": 400,
  "not-found": 404,
  "task-not-planned": 409,
  capacity: 503,
  "execution-gate-closed": 423,
  "execution-not-awaiting": 409,
  "execution-busy": 409,
  "binding-changed": 409,
  "invalid-approval-code": 403,
  "approval-refused": 403,
  "isolation-unavailable": 423,
  "recovery-pending": 503,
  "intervention-required": 503,
  "runtime-closing": 503,
};

export class ExecutionError extends Error {
  readonly code: ExecutionErrorCode;
  readonly status: number;
  constructor(code: ExecutionErrorCode) {
    super(code);
    this.name = "ExecutionError";
    this.code = code;
    this.status = STATUS_OF[code];
  }
}

interface ExecutionRecord {
  /** Revisão monotônica (contrato `revision`): +1 a cada emissão. */
  revision: number;
  readonly executionId: string;
  readonly conversationId: string;
  readonly taskId: string;
  readonly binding: ExecutionBinding;
  readonly bindingHash: string;
  readonly codeDigest: Buffer;
  readonly createdAt: Date;
  readonly approveBeforeMono: number;
  readonly approveBefore: Date;
  state: ExecutionState;
  reason: ExecutionReason | null;
  updatedAt: Date;
  codeAttempts: number;
  usage: BudgetUsage | null;
  result: ExecutionDto["result"];
  history: ExecutionTransitionDto[];
  handle: LoopHandle | null;
  workspace: MemoryWorkspace | null;
  timer: ReturnType<typeof setTimeout> | null;
  chain: Promise<void>;
  /** Mensagens do filho na fila (limite: MAX_QUEUED_CHILD_MESSAGES). */
  queued: number;
  /** Parada pedida e ainda não confirmada: estado final pretendido. */
  stopping: { readonly to: ExecutionState; readonly reason: ExecutionReason | null } | null;
  /** Processo do laço ainda não confirmou a saída. */
  childAlive: boolean;
  /** Rodada do sandbox em andamento. */
  round: AbortController | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  /** Avisados quando a execução chega a um estado terminal (encerramento do runtime). */
  waiters: Array<() => void>;
}

/** SHA-256 (hex) do JSON canônico (chaves ordenadas) do plano da tarefa: entra no vínculo (`planHash`). */
export function planHashOf(plan: unknown): string {
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
    if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
    }
    return JSON.stringify(value) ?? "null";
  };
  return createHash("sha256").update(canonical(plan), "utf8").digest("hex");
}

const isoSeconds = (date: Date): string => new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().replace(".000Z", "Z");
const digest = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface ExecutionCoordinator {
  /** Prepara (ou devolve a já preparada, idempotente por tarefa e agente) a execução: `awaiting-approval`. */
  prepare(conversationId: string, taskId: string, agentId: string): ExecutionDto;
  /** Aprovação humana vinculada (hash visto + código do terminal). */
  approve(executionId: string, input: unknown): ExecutionDto;
  cancel(executionId: string): ExecutionDto;
  get(executionId: string): ExecutionDto;
  /** Execução mais recente da tarefa, ou `null`. */
  latestForTask(conversationId: string, taskId: string): ExecutionDto | null;
  subscribe(listener: (dto: ExecutionDto) => void): () => void;
  /**
   * Inicialização (SR-5/S18): remove órfãos do sandbox. Nada é retomado. Até concluir
   * com sucesso, nenhuma aprovação é aceita (`recovery-pending`, fail-closed).
   */
  recover(): Promise<number>;
  /**
   * A tarefa mudou (ex.: cancelada no chat): execuções não terminais dela cujo vínculo não
   * vale mais são encerradas JÁ (`cancelled/task-not-planned`), inclusive as que aguardam
   * aprovação (revisão de backend 2026-12-23, bug 1: ficavam pendentes e ocupavam capacidade).
   */
  taskChanged(conversationId: string, taskId: string): void;
  /** Estado da recuperação da inicialização (para o aviso no terminal). */
  recoveryState(): "pending" | "done" | "failed";
  /**
   * Encerramento do runtime: execução ativa é PARADA (filho e rodada) e vira `failed` com
   * `runtime-restarted` (interrompida, resultado desconhecido — nunca `cancelled` nem
   * `completed`); espera a confirmação até `STOP_CONFIRM_MS`.
   */
  shutdown(): Promise<void>;
  activeCount(): number;
}

export function createExecutionCoordinator(options: CoordinatorOptions): ExecutionCoordinator {
  const now = options.now ?? (() => new Date());
  const monotonic = options.monotonic ?? ((): number => performance.now());
  const budget = options.budget ?? DEFAULT_EXECUTION_BUDGET;
  const limits = options.limits ?? DEFAULT_EXECUTION_LIMITS;
  const approveWindow = options.approveWindowMs ?? APPROVE_WINDOW_MS;
  const commands = options.commands ?? [];
  const records = new Map<string, ExecutionRecord>();
  const listeners = new Set<(dto: ExecutionDto) => void>();
  let recovery: "pending" | "done" | "failed" = "pending";
  let recovering: Promise<number> | null = null;
  let interventionRequired = false;
  let closing = false;

  const toDto = (record: ExecutionRecord): ExecutionDto =>
    Object.freeze({
      schemaVersion: "1.0",
      executionId: record.executionId,
      conversationId: record.conversationId,
      taskId: record.taskId,
      agentId: record.binding.agentId,
      state: record.state,
      reason: record.reason,
      bindingHash: record.bindingHash,
      binding: record.binding,
      executionGate: options.gate.realExecution === true ? "open" : "closed",
      createdAt: isoSeconds(record.createdAt),
      updatedAt: isoSeconds(record.updatedAt),
      approveBefore: isoSeconds(record.approveBefore),
      usage: Object.freeze({ steps: record.usage?.steps ?? 0, toolCalls: record.usage?.toolCalls ?? 0, sandboxRounds: record.usage?.sandboxRounds ?? 0 }),
      result: record.result,
      history: Object.freeze([...record.history]),
      stopRequested: record.stopping !== null,
      revision: record.revision,
    });

  const emit = (record: ExecutionRecord): void => {
    record.revision += 1;
    const dto = toDto(record);
    for (const listener of listeners) {
      try {
        listener(dto);
      } catch {
        // Assinante com falha não interrompe a execução.
      }
    }
  };

  /** Libera tudo que a execução segura (filho, rodada, temporizadores, workspace). Idempotente. */
  const release = (record: ExecutionRecord): void => {
    if (record.timer !== null) clearTimeout(record.timer);
    record.timer = null;
    if (record.stopTimer !== null) clearTimeout(record.stopTimer);
    record.stopTimer = null;
    record.stopping = null;
    record.round?.abort();
    record.handle?.kill();
    record.handle = null;
    record.workspace = null;
  };

  /** Única forma de mudar o estado: conferida pela tabela do contrato. */
  const move = (record: ExecutionRecord, to: ExecutionState, reason: ExecutionReason | null = null): boolean => {
    if (!canTransition(record.state, to)) return false;
    record.state = to;
    record.reason = reason;
    record.updatedAt = now();
    record.history.push(Object.freeze({ at: isoSeconds(record.updatedAt), state: to, reason }));
    if (TERMINAL_STATES.has(to)) {
      release(record);
      // Aprovações ainda pendentes da tarefa nunca sobrevivem a uma execução encerrada.
      options.approvals.revokeTask(record.taskId);
    }
    emit(record);
    if (TERMINAL_STATES.has(to)) for (const waiter of record.waiters.splice(0)) waiter();
    return true;
  };

  /** Fecha a parada quando processo e rodada CONFIRMARAM o fim. */
  const settleStop = (record: ExecutionRecord): void => {
    const stopping = record.stopping;
    if (stopping === null || record.childAlive || record.round !== null) return;
    move(record, stopping.to, stopping.reason);
  };

  /**
   * Única forma de ENCERRAR (M1/M3): sem processo nem rodada ativos, muda já; senão pede a
   * parada (aborta a rodada, mata o filho) e só muda quando ambos confirmarem. A primeira
   * causa prevalece. Sem confirmação em `STOP_CONFIRM_MS`: `failed` não confirmado.
   */
  const end = (record: ExecutionRecord, to: ExecutionState, reason: ExecutionReason | null): void => {
    if (TERMINAL_STATES.has(record.state) || record.stopping !== null) return;
    if (!record.childAlive && record.round === null) {
      move(record, to, reason);
      return;
    }
    record.stopping = Object.freeze({ to, reason });
    if (record.timer !== null) clearTimeout(record.timer);
    record.timer = null;
    record.round?.abort();
    record.handle?.kill();
    record.stopTimer = setTimeout(() => {
      if (record.stopping === null) return;
      failUnconfirmed(record, record.round !== null ? "sandbox-stop-unconfirmed" : "stop-unconfirmed");
    }, STOP_CONFIRM_MS);
    record.stopTimer.unref();
    emit(record);
  };

  /**
   * Parada NÃO confirmada: a execução termina como `failed` (nunca "cancelada"), mas o
   * processo ou o contêiner podem continuar vivos. A fila de 1 (S14) não pode ser liberada
   * para outra execução: trava até intervenção (reinício do runtime + `recover()`)
   * (revisão adversarial 2026-12-23, achado 1, reproduzido).
   */
  function failUnconfirmed(record: ExecutionRecord, reason: "stop-unconfirmed" | "sandbox-stop-unconfirmed"): void {
    interventionRequired = true;
    record.stopping = null;
    record.round = null;
    move(record, "failed", reason);
  }

  const fail = (record: ExecutionRecord, reason: ExecutionReason): void => {
    end(record, "failed", reason);
  };

  /** Prazo de aprovação vencido: `expired` (verificado em toda leitura e por temporizador). */
  const expireIfDue = (record: ExecutionRecord): void => {
    if (record.state === "awaiting-approval" && monotonic() >= record.approveBeforeMono) move(record, "expired", "approval-window-expired");
  };

  const find = (executionId: unknown): ExecutionRecord => {
    const record = typeof executionId === "string" ? records.get(executionId) : undefined;
    if (record === undefined) throw new ExecutionError("not-found");
    expireIfDue(record);
    return record;
  };

  const active = (): ExecutionRecord | undefined => [...records.values()].find((record) => !TERMINAL_STATES.has(record.state) && record.state !== "awaiting-approval");

  const evict = (): void => {
    if (records.size < MAX_STORED_EXECUTIONS) return;
    for (const [id, record] of records) {
      if (TERMINAL_STATES.has(record.state)) {
        records.delete(id);
        if (records.size < MAX_STORED_EXECUTIONS) return;
      }
    }
    throw new ExecutionError("capacity");
  };

  /** Cobra o orçamento ANTES da ação; estouro encerra a execução (falha fechada). */
  const charge = (record: ExecutionRecord, kind: BudgetCharge): boolean => {
    if (record.usage === null) return false;
    const result = chargeBudget(record.binding.budget, record.usage, kind, monotonic());
    if (!result.ok) {
      end(record, "budget-exceeded", `budget-${result.exceeded}`);
      return false;
    }
    record.usage = result.usage;
    return true;
  };

  const sendResult = (record: ExecutionRecord, callId: string, outcome: ToolOutcome): void => {
    record.handle?.send({ type: "tool-result", callId, ok: outcome.ok, data: outcome.data });
  };

  async function runCommand(record: ExecutionRecord, args: Readonly<Record<string, string>>): Promise<ToolOutcome> {
    const argv = commandFromArgs(args, record.binding.commands);
    if (argv === null) return { ok: false, data: "command-not-approved" };
    const sandbox = options.sandbox;
    if (sandbox === null || record.binding.imageDigest === NO_SANDBOX_IMAGE || sandbox.imageDigest !== record.binding.imageDigest) return { ok: false, data: "sandbox-unavailable" };
    if (!charge(record, { kind: "sandbox-round" })) return { ok: false, data: "budget" };
    const workspace = record.workspace!;
    const executable = new Map(workspace.manifest.entries.map((entry) => [entry.path, entry.executable]));
    const input = writeTar(workspace.list().map((path) => ({ path, data: workspace.read(path)!, executable: executable.get(path) ?? false })));
    const round = new AbortController();
    record.round = round;
    let outcome: Awaited<ReturnType<SandboxPort["run"]>> | null = null;
    try {
      outcome = await sandbox.run(argv, input, record.binding.limits, round.signal);
    } catch {
      outcome = null;
    }
    if (record.round === round) record.round = null;
    // Contêiner possivelmente ainda existente: nada mais roda até intervenção (achado 4).
    if (outcome?.removal === "unconfirmed" && !TERMINAL_STATES.has(record.state)) {
      failUnconfirmed(record, "sandbox-stop-unconfirmed");
      return { ok: false, data: "stopped" };
    }
    if (record.stopping !== null || TERMINAL_STATES.has(record.state)) {
      // Parada pedida durante a rodada: só fecha se o motor CONFIRMOU (ou a rodada já tinha
      // terminado sozinha). Falha da porta ou parada não confirmada nunca vira "cancelada".
      const confirmed = outcome !== null && (outcome.status !== "cancelled" || outcome.stop === "confirmed");
      if (!confirmed && !TERMINAL_STATES.has(record.state)) failUnconfirmed(record, "sandbox-stop-unconfirmed");
      else settleStop(record);
      return { ok: false, data: "stopped" };
    }
    if (outcome === null) return { ok: false, data: "sandbox-failed" };
    // Z18: só o código de saída volta ao laço; a saída do comando é descartada e o tar
    // de saída NUNCA é aplicado ao workspace na v1 (A1).
    return { ok: outcome.status === "completed" && outcome.exitCode === 0, data: `status:${outcome.status};exit:${outcome.exitCode ?? "none"}` };
  }

  function validate(record: ExecutionRecord): void {
    if (record.stopping !== null || !move(record, "validating")) return;
    const workspace = record.workspace;
    if (workspace === null) return fail(record, "internal-error");
    const changes = workspace.changes();
    const changeset = { baseCommit: record.binding.baseCommit, agentId: record.binding.agentId, changes, violations: [] };
    const validation = validateChangeset(changeset, options.engine);
    const changesetSha256 =
      changes.length === 0 ? null : createHash("sha256").update(JSON.stringify(changes.map((change) => [change.path, change.op, change.afterSha256])), "utf8").digest("hex");
    record.result = Object.freeze({ changedFiles: changes.length, violations: validation.violations.length, changesetSha256 });
    // Só metadados ficam: o conteúdo do changeset é descartado (aplicação por patch, R7
    // passo 8, não está autorizada; Z10).
    if (!validation.ok) return fail(record, "validation-failed");
    // "Concluída" só depois de o processo do laço CONFIRMAR a saída (nunca antes).
    end(record, "completed", null);
  }

  async function handleLine(record: ExecutionRecord, line: string | null): Promise<void> {
    if (record.state !== "running" || record.stopping !== null) return;
    if (line === null) return fail(record, "loop-protocol");
    let message;
    try {
      message = parseChildMessage(line);
    } catch {
      return fail(record, "loop-protocol");
    }
    switch (message.type) {
      case "step":
        if (charge(record, { kind: "step" })) emit(record);
        return;
      case "done":
        if (message.reason === "gave-up") return fail(record, "loop-gave-up");
        return validate(record);
      case "tool-request": {
        // A tarefa da 5A foi cancelada no meio: a execução não continua.
        const info = options.taskInfo(record.conversationId, record.taskId);
        // Mesma conferência do `taskChanged` (revisão da PR #4, B3): estado, plano e agente.
        if (info === null || info.state !== "planned" || info.planHash !== record.binding.planHash || !info.agentIds.includes(record.binding.agentId)) {
          end(record, "cancelled", "task-not-planned");
          return;
        }
        if (!charge(record, { kind: "tool-call" })) return;
        let outcome: ToolOutcome;
        if (message.tool === "run_command" && record.binding.tools.includes("run_command")) {
          outcome = await runCommand(record, message.args);
          if (record.state !== "running" || record.stopping !== null) return; // parada durante a rodada
        } else {
          outcome = runFileTool({ agentId: record.binding.agentId, engine: options.engine, workspace: record.workspace!, tools: record.binding.tools }, message.tool, message.args);
        }
        sendResult(record, message.callId, outcome);
        emit(record);
        return;
      }
    }
  }

  function start(record: ExecutionRecord): void {
    if (!move(record, "preparing")) return;
    try {
      const exported = options.workspace(record.binding.agentId, record.binding.baseCommit);
      record.workspace = createMemoryWorkspace(exported.files, exported.manifest, DEFAULT_WORKSPACE_LIMITS);
    } catch {
      return fail(record, "workspace-failed");
    }
    // Defesa em profundidade: o portão é conferido de novo antes de qualquer processo.
    if (options.gate.realExecution !== true || options.launcher === null) return fail(record, "internal-error");
    // P1 (liberação por papel): o modo de acesso do agente precisa estar na etapa aberta.
    if (!gateAllows(options.gate, options.accessModeOf(record.binding.agentId))) return fail(record, "internal-error");
    // M3: sem isolamento completo do filho (no Node 24, a rede), nada é lançado.
    if (!fullyIsolated(options.launcher.isolation)) return fail(record, "isolation-unavailable");
    // Reentrância (assinante que cancelou durante `preparing`): nada é lançado (revisão, achado 2).
    if (record.state !== "preparing" || record.stopping !== null) return;
    let handle: LoopHandle;
    try {
      handle = options.launcher.launch();
    } catch {
      return fail(record, "loop-start-failed");
    }
    record.usage = newBudgetUsage(monotonic());
    if (!move(record, "running")) {
      // Estado mudou entre o lançamento e o `running`: o filho nunca fica sem dono.
      handle.kill();
      return;
    }
    record.handle = handle;
    record.childAlive = true;
    record.timer = setTimeout(() => {
      if (record.state === "running") end(record, "budget-exceeded", "budget-wallClockMs");
    }, record.binding.budget.wallClockMs);
    // Temporizadores não seguram o processo: quem mantém o runtime vivo é o servidor HTTP.
    record.timer.unref();
    // A saída entra na MESMA fila das linhas (revisão cruzada 2026-12-23, achado 1): um `done`
    // enviado antes de o filho sair é processado antes do `loop-exited`.
    const enqueue = (work: () => void | Promise<void>): void => {
      record.queued += 1;
      record.chain = record.chain
        .then(work)
        .catch(() => {
          // Cadeia SEMPRE resolvida (achado 4): uma falha aqui nunca vira rejeição não tratada.
          try {
            if (!TERMINAL_STATES.has(record.state)) fail(record, "internal-error");
          } catch {
            // nada a fazer: o registro já está em estado terminal ou inconsistente demais
          }
        })
        .finally(() => {
          record.queued -= 1;
        });
    };
    handle.onExit(() => {
      // Confirmação de saída do processo: fecha uma parada pedida imediatamente.
      record.childAlive = false;
      if (record.stopping !== null) return settleStop(record);
      // Saída sem parada pedida: depois das linhas já recebidas (um `done` legítimo vence).
      enqueue(() => {
        if (record.state === "running" && record.stopping === null) fail(record, "loop-exited");
        else if (record.stopping !== null) settleStop(record);
      });
    });
    // SR-10: uma mensagem por vez, na ordem; a próxima espera a anterior (inclusive rodadas do sandbox).
    // Fila limitada (revisão de segurança M2): o protocolo é de uma chamada por vez, então um filho
    // que inunda o runtime enquanto uma ação está pendente é encerrado em vez de crescer a memória.
    handle.onLine((line) => {
      if (record.queued >= MAX_QUEUED_CHILD_MESSAGES) {
        if (record.state === "running") fail(record, "loop-protocol");
        return;
      }
      enqueue(() => handleLine(record, line));
    });
    handle.send({ type: "start", executionId: record.executionId, bindingHash: record.bindingHash });
  }

  return Object.freeze({
    prepare(conversationId: string, taskId: string, agentId: string): ExecutionDto {
      for (const value of [conversationId, taskId, agentId]) if (typeof value !== "string" || !SAFE_ID.test(value)) throw new ExecutionError("invalid-request");
      if (closing) throw new ExecutionError("runtime-closing");
      const info = options.taskInfo(conversationId, taskId);
      if (info === null || info.state !== "planned") throw new ExecutionError("task-not-planned");
      // Só um agente do plano da tarefa (o orquestrador escolheu; o cliente não inventa).
      if (!info.agentIds.includes(agentId)) throw new ExecutionError("invalid-request");
      // Vencidas saem da contagem antes de qualquer decisão (revisão, achado 3).
      for (const record of records.values()) expireIfDue(record);
      // Idempotente: a execução não terminal da MESMA conversa, tarefa e agente é devolvida (nunca duas).
      for (const record of records.values()) {
        if (record.conversationId !== conversationId || record.taskId !== taskId || record.binding.agentId !== agentId) continue;
        if (!TERMINAL_STATES.has(record.state)) return toDto(record);
      }
      const accessMode = options.accessModeOf(agentId);
      if (accessMode === undefined) throw new ExecutionError("task-not-planned");
      const awaiting = [...records.values()].filter((record) => record.state === "awaiting-approval").length;
      if (awaiting >= MAX_AWAITING_EXECUTIONS) throw new ExecutionError("capacity");
      evict();
      const binding: ExecutionBinding = Object.freeze({
        taskId,
        planHash: info.planHash,
        agentId,
        baseCommit: options.baseCommit(),
        tools: Object.freeze(toolsForRole(accessMode, commands.length > 0)),
        network: "none",
        limits: Object.freeze({ ...limits }),
        restrictedGrants: Object.freeze([]),
        imageDigest: options.sandbox?.imageDigest ?? NO_SANDBOX_IMAGE,
        commands: Object.freeze(commands.map((argv) => Object.freeze([...argv]))),
        budget: Object.freeze({ ...budget }),
      });
      // O vínculo preparado passa AGORA pela mesma validação do Approval Service (orçamento,
      // comandos, imagem, limites): o que a pessoa vê é exatamente o que poderia ser aprovado.
      try {
        normalizeRequest(binding, new Set([agentId]));
      } catch {
        throw new ExecutionError("approval-refused");
      }
      const bindingHash = createHash("sha256").update(canonicalExecutionBinding(binding), "utf8").digest("hex");
      // randomInt é uniforme para qualquer tamanho de alfabeto (alerta CodeQL de viés por módulo:
      // com 32 símbolos não havia viés, mas a garantia não pode depender do tamanho da lista).
      let code = "";
      for (let index = 0; index < 8; index += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      const createdAt = now();
      const record: ExecutionRecord = {
        executionId: `exec_${randomUUID().replace(/-/g, "")}`,
        conversationId,
        taskId,
        binding,
        bindingHash,
        codeDigest: digest(code),
        createdAt,
        approveBeforeMono: monotonic() + approveWindow,
        approveBefore: new Date(createdAt.getTime() + approveWindow),
        state: "awaiting-approval",
        reason: null,
        updatedAt: createdAt,
        codeAttempts: 0,
        usage: null,
        result: null,
        history: [Object.freeze({ at: isoSeconds(createdAt), state: "awaiting-approval", reason: null })],
        handle: null,
        workspace: null,
        timer: null,
        chain: new Promise<void>((resolve) => resolve()),
        queued: 0,
        stopping: null,
        revision: 0,
        childAlive: false,
        round: null,
        stopTimer: null,
        waiters: [],
      };
      records.set(record.executionId, record);
      record.timer = setTimeout(() => expireIfDue(record), approveWindow + 1);
      record.timer.unref();
      options.announceCode(record.executionId, code);
      emit(record);
      return toDto(record);
    },

    approve(executionId: string, input: unknown): ExecutionDto {
      const record = find(executionId);
      if (record.state !== "awaiting-approval") throw new ExecutionError("execution-not-awaiting");
      if (input === null || typeof input !== "object" || Array.isArray(input) || Object.keys(input).sort().join(",") !== "bindingHash,code") throw new ExecutionError("invalid-request");
      const { bindingHash, code } = input as Record<string, unknown>;
      if (typeof bindingHash !== "string" || !/^[0-9a-f]{64}$/.test(bindingHash) || typeof code !== "string" || code.length > 64) throw new ExecutionError("invalid-request");
      // S20: portão fechado = nenhuma execução real. Nada é consumido.
      if (options.gate.realExecution !== true) throw new ExecutionError("execution-gate-closed");
      // P1 (revisão da PR #4): a etapa aberta não libera este papel = portão fechado para ele.
      // Nada é consumido (código, tentativas e vínculo ficam como estavam).
      if (!gateAllows(options.gate, options.accessModeOf(record.binding.agentId))) throw new ExecutionError("execution-gate-closed");
      // Recuperação da inicialização precisa ter terminado com sucesso (fail-closed).
      if (closing) throw new ExecutionError("runtime-closing");
      if (recovery !== "done") throw new ExecutionError("recovery-pending");
      // Parada anterior não confirmada: processo/contêiner podem estar vivos (fila de 1 travada).
      if (interventionRequired) throw new ExecutionError("intervention-required");
      // M3: lançador ausente ou sem isolamento completo → recusa ANTES de consumir algo.
      if (options.launcher === null || !fullyIsolated(options.launcher.isolation)) throw new ExecutionError("isolation-unavailable");
      // S14: fila de tamanho 1.
      if (active() !== undefined) throw new ExecutionError("execution-busy");
      // O hash que a pessoa viu precisa ser o da execução exata.
      if (bindingHash !== record.bindingHash) throw new ExecutionError("binding-changed");
      // O plano não pode ter mudado entre a preparação e a aprovação.
      const info = options.taskInfo(record.conversationId, record.taskId);
      if (info === null || info.state !== "planned" || info.planHash !== record.binding.planHash || !info.agentIds.includes(record.binding.agentId)) {
        move(record, "cancelled", "task-not-planned");
        throw new ExecutionError("binding-changed");
      }
      // Z22: código de uso único exibido só no terminal; tentativas limitadas.
      record.codeAttempts += 1;
      if (!timingSafeEqual(digest(code.toUpperCase()), record.codeDigest)) {
        if (record.codeAttempts >= MAX_CODE_ATTEMPTS) move(record, "expired", "too-many-code-attempts");
        throw new ExecutionError("invalid-approval-code");
      }
      // Approval Service: emite e consome na mesma operação, com o vínculo do runtime.
      try {
        const approval = options.approvals.approve(record.binding, { kind: "human", id: LOCAL_APPROVER_ID });
        // O hash aprovado precisa ser o que a pessoa viu (o serviço recalcula pelo vínculo).
        if (approval.paramsHash !== record.bindingHash) throw new ApprovalError("approval-mismatch");
        options.approvals.consume(approval.approvalId, record.binding);
      } catch (error) {
        if (error instanceof ApprovalError) throw new ExecutionError("approval-refused");
        throw error;
      }
      if (record.timer !== null) clearTimeout(record.timer);
      record.timer = null;
      move(record, "queued");
      // O laço começa fora da requisição HTTP (a resposta não espera o filho).
      new Promise<void>((resolve) => resolve()).then(
        () => start(record),
        () => undefined,
      ).catch(() => fail(record, "internal-error"));
      return toDto(record);
    },

    cancel(executionId: string): ExecutionDto {
      const record = find(executionId);
      // Idempotente: repetir durante a parada ou depois do fim não muda nada.
      end(record, "cancelled", "cancelled-by-user");
      return toDto(record);
    },

    get: (executionId: string) => toDto(find(executionId)),

    latestForTask(conversationId: string, taskId: string): ExecutionDto | null {
      let latest: ExecutionRecord | null = null;
      for (const record of records.values()) {
        if (record.conversationId === conversationId && record.taskId === taskId) {
          expireIfDue(record);
          latest = record;
        }
      }
      return latest === null ? null : toDto(latest);
    },

    subscribe(listener: (dto: ExecutionDto) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Uma vez por inicialização (memorizada): nunca roda de novo com execução viva; falha é definitiva. */
    recover(): Promise<number> {
      recovering ??= (async () => {
        try {
          const removed = options.sandbox === null ? 0 : await options.sandbox.removeOrphans();
          recovery = "done";
          return removed;
        } catch (error) {
          recovery = "failed";
          throw error;
        }
      })();
      return recovering;
    },

    recoveryState: () => recovery,

    taskChanged(conversationId: string, taskId: string): void {
      for (const record of records.values()) {
        if (record.conversationId !== conversationId || record.taskId !== taskId || TERMINAL_STATES.has(record.state)) continue;
        const info = options.taskInfo(conversationId, taskId);
        if (info !== null && info.state === "planned" && info.planHash === record.binding.planHash && info.agentIds.includes(record.binding.agentId)) continue;
        end(record, "cancelled", "task-not-planned");
      }
    },

    async shutdown(): Promise<void> {
      // Nada novo é preparado nem aprovado durante o encerramento (revisão, achado 3).
      closing = true;
      const pending: Promise<void>[] = [];
      for (const record of records.values()) {
        if (TERMINAL_STATES.has(record.state)) continue;
        pending.push(new Promise<void>((resolve) => record.waiters.push(resolve)));
        // Nunca rodou (aguardando aprovação): `cancelled`. Ativa: interrompida, resultado
        // desconhecido (`failed`, como `stateAfterRestart` do contrato).
        if (record.stopping === null) end(record, record.state === "awaiting-approval" ? "cancelled" : "failed", "runtime-restarted");
        // Transição recusada pela tabela: nada a esperar (não trava o encerramento).
        if (!TERMINAL_STATES.has(record.state) && record.stopping === null) for (const waiter of record.waiters.splice(0)) waiter();
      }
      for (const wait of pending) await wait;
    },

    activeCount: () => (active() === undefined ? 0 : 1),
  });
}
