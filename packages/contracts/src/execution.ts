/**
 * Contrato de execução do Bloco 5B.
 *
 * Puro: não executa nada. ADR 0004 rev. 2 ACEITA em 2026-12-23 (Z1), com a S20
 * (execução real) atrás de portão próprio, DESLIGADO. Consumidores autorizados (Z20,
 * etapas 5B.1–5B.7): Approval Service, Execution Coordinator, cliente do dashboard e
 * testes (`scripts/execution-contract.test.mjs` confere a lista fechada). Contém:
 *   - máquina de estados da execução (SR-4, SR-5, R7 passo 4);
 *   - orçamentos do laço com falha fechada (Z23);
 *   - campos e forma canônica do vínculo de aprovação (Z21, RV-B-M2 a/b);
 *   - ambiente do processo filho do laço, sem tokens (Z19);
 *   - mensagens entre o runtime e o processo filho, com esquema estrito (SR-13).
 *
 *   - DTO da execução exposto ao dashboard, com validador estrito.
 */

/** Erro de validação do contrato (classe própria: a fronteira de E/S do runtime não usa `TypeError`). */
export class ExecutionContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExecutionContractError";
  }
}

/** Número finito sem `Number.isFinite`/`Infinity` (fora da lista do guarda): NaN e ±∞ falham em `x - x === 0`. */
const finite = (value: number): boolean => value - value === 0;

// ---------------------------------------------------------------------------
// Máquina de estados
// ---------------------------------------------------------------------------

export const EXECUTION_STATES = [
  "awaiting-approval", // plano existe; nenhuma aprovação consumida
  "queued", // aprovação consumida e vinculada; aguardando a fila (tamanho 1, S14)
  "preparing", // workspace descartável criado a partir dos objetos Git (Z24, RV-B-M1)
  "running", // laço do agente ativo no processo filho (Z19)
  "validating", // changeset coletado só pelo tar e validado (ADR 0006)
  "completed", // patch gerado para aplicação MANUAL pela pessoa (Z13); nada aplicado
  "failed",
  "cancelled",
  "expired", // aprovação expirou antes de entrar na fila
  "budget-exceeded", // Z23: falha fechada, sem changeset
] as const;
export type ExecutionState = (typeof EXECUTION_STATES)[number];

export const TERMINAL_STATES: ReadonlySet<ExecutionState> = new Set(["completed", "failed", "cancelled", "expired", "budget-exceeded"]);

/** Transições permitidas. Tudo que não está aqui é recusado. */
const TRANSITIONS: Readonly<Record<ExecutionState, readonly ExecutionState[]>> = {
  "awaiting-approval": ["queued", "cancelled", "expired"],
  queued: ["preparing", "cancelled", "failed"],
  preparing: ["running", "cancelled", "failed"],
  running: ["validating", "cancelled", "failed", "budget-exceeded"],
  validating: ["completed", "cancelled", "failed"],
  completed: [],
  failed: [],
  cancelled: [],
  expired: [],
  "budget-exceeded": [],
};

export function canTransition(from: ExecutionState, to: ExecutionState): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * SR-5: na inicialização, toda execução não terminal termina com motivo `runtime-restarted`;
 * nada é retomado sem nova aprovação. A que só AGUARDAVA aprovação nunca rodou: `cancelled`
 * (a tabela não permite awaiting-approval → failed); as demais: `failed` (resultado
 * desconhecido). Mesmo mapeamento do encerramento do Coordinator (revisão de persistência, B2).
 */
export function stateAfterRestart(state: ExecutionState): { readonly state: ExecutionState; readonly reason: "runtime-restarted" | null } {
  if (TERMINAL_STATES.has(state)) return { state, reason: null };
  return { state: state === "awaiting-approval" ? "cancelled" : "failed", reason: "runtime-restarted" };
}

// ---------------------------------------------------------------------------
// Orçamentos (Z23)
// ---------------------------------------------------------------------------

export interface ExecutionBudget {
  readonly steps: number;
  readonly toolCalls: number;
  readonly sandboxRounds: number;
  readonly wallClockMs: number;
  /** Teto de tokens do modelo: pendente (definido junto com Z9). `null` = nenhum modelo permitido. */
  readonly modelTokens: number | null;
}

/** Diretriz humana Z23 (2026-12-17). */
export const DEFAULT_EXECUTION_BUDGET: ExecutionBudget = Object.freeze({
  steps: 30,
  toolCalls: 60,
  sandboxRounds: 5,
  wallClockMs: 30 * 60 * 1000,
  modelTokens: null,
});

export interface BudgetUsage {
  readonly steps: number;
  readonly toolCalls: number;
  readonly sandboxRounds: number;
  readonly modelTokens: number;
  readonly startedAtMs: number;
}

export type BudgetCharge =
  | { readonly kind: "step" }
  | { readonly kind: "tool-call" }
  | { readonly kind: "sandbox-round" }
  | { readonly kind: "model-tokens"; readonly tokens: number };

export type BudgetResult = { readonly ok: true; readonly usage: BudgetUsage } | { readonly ok: false; readonly exceeded: keyof ExecutionBudget };

/**
 * Cobra ANTES de executar a ação: se a ação ultrapassaria o teto, ela não acontece
 * (falha fechada). Relógio conferido a cada cobrança; relógio que volta conta como estouro.
 */
export function chargeBudget(budget: ExecutionBudget, usage: BudgetUsage, charge: BudgetCharge, nowMs: number): BudgetResult {
  if (typeof nowMs !== "number" || !finite(nowMs) || nowMs < usage.startedAtMs || nowMs - usage.startedAtMs >= budget.wallClockMs) return { ok: false, exceeded: "wallClockMs" };
  switch (charge.kind) {
    case "step":
      return usage.steps + 1 > budget.steps ? { ok: false, exceeded: "steps" } : { ok: true, usage: { ...usage, steps: usage.steps + 1 } };
    case "tool-call":
      return usage.toolCalls + 1 > budget.toolCalls ? { ok: false, exceeded: "toolCalls" } : { ok: true, usage: { ...usage, toolCalls: usage.toolCalls + 1 } };
    case "sandbox-round":
      return usage.sandboxRounds + 1 > budget.sandboxRounds ? { ok: false, exceeded: "sandboxRounds" } : { ok: true, usage: { ...usage, sandboxRounds: usage.sandboxRounds + 1 } };
    case "model-tokens": {
      if (!Number.isSafeInteger(charge.tokens) || charge.tokens < 0 || budget.modelTokens === null) return { ok: false, exceeded: "modelTokens" };
      const total = usage.modelTokens + charge.tokens;
      return total > budget.modelTokens ? { ok: false, exceeded: "modelTokens" } : { ok: true, usage: { ...usage, modelTokens: total } };
    }
  }
}

export const newBudgetUsage = (startedAtMs: number): BudgetUsage => Object.freeze({ steps: 0, toolCalls: 0, sandboxRounds: 0, modelTokens: 0, startedAtMs });

// ---------------------------------------------------------------------------
// Vínculo da aprovação com a execução exata (Z21, RV-B-M2 a/b)
// ---------------------------------------------------------------------------

/**
 * Campos que o hash da aprovação TEM de cobrir. Hoje o Approval Service cobre os oito
 * primeiros; `imageDigest`, `commands` e `budget` faltam (RV-B-M2 a, 5B-3). Qualquer
 * mudança num destes campos depois da aprovação invalida a aprovação.
 */
export const EXECUTION_BINDING_FIELDS = [
  "taskId",
  "planHash",
  "agentId",
  "baseCommit",
  "tools",
  "network",
  "limits",
  "restrictedGrants",
  "imageDigest",
  "commands",
  "budget",
] as const;

export interface ExecutionBinding {
  readonly taskId: string;
  readonly planHash: string;
  readonly agentId: string;
  readonly baseCommit: string;
  readonly tools: readonly string[];
  readonly network: "none";
  /** Limites do contêiner (mesmas chaves do Sandbox Runner). */
  readonly limits: { readonly cpus: number; readonly memoryMiB: number; readonly pids: number; readonly timeoutSeconds: number; readonly workspaceMiB: number };
  readonly restrictedGrants: readonly string[];
  /** `sha256:<64 hex>` da imagem do sandbox (fixada por digest). */
  readonly imageDigest: string;
  /** Lista EXATA de comandos fixos permitidos (argv). Z15: vazia na v1. */
  readonly commands: readonly (readonly string[])[];
  readonly budget: ExecutionBudget;
}

/**
 * Forma canônica (chaves ordenadas, sem espaços) do vínculo; o hash da aprovação é o
 * SHA-256 desta cadeia. Lança erro em campo ausente, extra ou com tipo errado.
 */
export function canonicalExecutionBinding(binding: ExecutionBinding): string {
  const keys = Object.keys(binding).sort();
  const expected = [...EXECUTION_BINDING_FIELDS].sort();
  if (keys.length !== expected.length || keys.some((key, i) => key !== expected[i])) throw new ExecutionContractError("vínculo de execução: campos diferentes do contrato");
  if (!/^sha256:[0-9a-f]{64}$/.test(binding.imageDigest)) throw new ExecutionContractError("vínculo de execução: imageDigest inválido");
  if (binding.network !== "none") throw new ExecutionContractError("vínculo de execução: rede precisa ser none");
  if (!Array.isArray(binding.commands) || binding.commands.some((argv) => !Array.isArray(argv) || argv.length === 0 || argv.some((arg) => typeof arg !== "string"))) {
    throw new ExecutionContractError("vínculo de execução: commands inválido");
  }
  return canonical(binding);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  if (typeof value === "number" && !finite(value)) throw new ExecutionContractError("vínculo de execução: número não finito");
  return JSON.stringify(value) ?? "null";
}

// ---------------------------------------------------------------------------
// Processo filho do laço (Z19)
// ---------------------------------------------------------------------------

/** Únicas variáveis que o processo filho recebe. Nenhum token, chave ou configuração do runtime. */
export const CHILD_ENV_ALLOWLIST = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG"] as const;

/**
 * Ambiente do filho: só a lista acima, com limite de tamanho por valor. Não inspeciona os
 * valores (o ambiente pai é do operador); com chaves repetidas em caixas diferentes
 * (`Path`/`PATH`), vence a última (revisão de segurança B2: comentário corrigido).
 */
export function childEnvironment(parent: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  const allowed = new Set<string>(CHILD_ENV_ALLOWLIST);
  for (const [key, value] of Object.entries(parent)) {
    // Comparação sem caixa: no Windows `Path` e `PATH` são a mesma variável.
    const upper = key.toUpperCase();
    if (!allowed.has(upper) || typeof value !== "string" || value.length > 32 * 1024) continue;
    env[upper] = value;
  }
  return env;
}

/** Mensagens runtime → filho. */
export type ParentToChild =
  | { readonly type: "start"; readonly executionId: string; readonly bindingHash: string }
  | { readonly type: "tool-result"; readonly callId: string; readonly ok: boolean; readonly data: string }
  | { readonly type: "cancel"; readonly executionId: string };

/** Mensagens filho → runtime: o filho só PEDE; o runtime decide (Permission Engine em toda chamada, SR-2). */
export type ChildToParent =
  | { readonly type: "tool-request"; readonly callId: string; readonly tool: string; readonly args: Readonly<Record<string, string>> }
  | { readonly type: "step"; readonly summary: string }
  | { readonly type: "done"; readonly reason: "finished" | "gave-up" };

export const MAX_CHILD_MESSAGE_BYTES = 64 * 1024;

/** Tamanho em bytes UTF-8 (igual a TextEncoder; substituto U+FFFD = 3 bytes), sem global nem E/S. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < text.length && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}
const CALL_ID = /^call_[0-9a-f]{16}$/;
const TOOL = /^[a-z][a-z_]{1,31}$/;

/**
 * Valida uma mensagem do filho (dado NÃO confiável: o filho executa a lógica do modelo).
 * Esquema estrito: chaves exatas, tamanhos máximos, só strings nos argumentos.
 */
export function parseChildMessage(raw: string): ChildToParent {
  const fail = (): never => {
    throw new ExecutionContractError("mensagem do processo filho fora do contrato");
  };
  // Limite em BYTES UTF-8 (revisão da PR #3): `.length` conta unidades UTF-16 e deixava passar
  // até ~3× o limite com caracteres de 3 bytes. O teste barato por unidades vem antes.
  if (typeof raw !== "string" || raw.length > MAX_CHILD_MESSAGE_BYTES || utf8ByteLength(raw) > MAX_CHILD_MESSAGE_BYTES) fail();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return fail();
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail();
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort().join(",");
  switch (record.type) {
    case "tool-request": {
      if (keys !== "args,callId,tool,type" || typeof record.callId !== "string" || !CALL_ID.test(record.callId) || typeof record.tool !== "string" || !TOOL.test(record.tool)) fail();
      const args = record.args;
      // A entrada vem de JSON.parse: objeto é sempre literal simples (sem protótipo exótico).
      if (args === null || typeof args !== "object" || Array.isArray(args)) fail();
      const entries = Object.entries(args as Record<string, unknown>);
      if (entries.length > 8 || entries.some(([key, item]) => !/^[a-z][a-zA-Z]{0,31}$/.test(key) || typeof item !== "string" || item.length > 16 * 1024)) fail();
      return Object.freeze({ type: "tool-request", callId: record.callId as string, tool: record.tool as string, args: Object.freeze(Object.fromEntries(entries) as Record<string, string>) });
    }
    case "step":
      if (keys !== "summary,type" || typeof record.summary !== "string" || record.summary.length > 500) fail();
      return Object.freeze({ type: "step", summary: record.summary as string });
    case "done":
      if (keys !== "reason,type" || (record.reason !== "finished" && record.reason !== "gave-up")) fail();
      return Object.freeze({ type: "done", reason: record.reason as "finished" | "gave-up" });
    default:
      return fail();
  }
}

// ---------------------------------------------------------------------------
// Imagem, motivos e DTO (5B.2, 5B.7)
// ---------------------------------------------------------------------------

/**
 * Z15: nenhuma imagem própria existe ainda (sem download nem build). O vínculo usa este
 * marcador, e o runtime nunca roda o sandbox com ele: rodadas exigem um digest real e
 * uma lista de comandos não vazia, e as duas coisas dependem de decisão futura.
 */
export const NO_SANDBOX_IMAGE = `sha256:${"0".repeat(64)}`;

/** Ferramentas da lista fechada (Z8). `run_command` só roda argv EXATO do vínculo (vazio na v1, Z15). */
export const EXECUTION_TOOLS = ["list_files", "read_file", "write_file", "run_command"] as const;
export type ExecutionTool = (typeof EXECUTION_TOOLS)[number];

/** Motivos de estado (códigos estáveis; nunca conteúdo). */
export const EXECUTION_REASONS = [
  "runtime-restarted",
  "cancelled-by-user",
  "task-not-planned",
  "approval-window-expired",
  "too-many-code-attempts",
  "budget-steps",
  "budget-toolCalls",
  "budget-sandboxRounds",
  "budget-wallClockMs",
  "budget-modelTokens",
  "workspace-failed",
  "loop-start-failed",
  "loop-exited",
  "loop-protocol",
  "loop-gave-up",
  "sandbox-failed",
  // M1/M3 (2026-12-23): a parada pedida não foi CONFIRMADA (processo do laço ou contêiner).
  // A execução vira `failed` com estes motivos; nunca `cancelled` presumido.
  "stop-unconfirmed",
  "sandbox-stop-unconfirmed",
  // O lançador não garante isolamento completo do filho (no Node 24: rede). Fail-closed.
  "isolation-unavailable",
  "validation-failed",
  "internal-error",
] as const;
export type ExecutionReason = (typeof EXECUTION_REASONS)[number];

export interface ExecutionTransitionDto {
  readonly at: string;
  readonly state: ExecutionState;
  readonly reason: ExecutionReason | null;
}

export interface ExecutionDto {
  readonly schemaVersion: "1.0";
  readonly executionId: string;
  readonly conversationId: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly state: ExecutionState;
  readonly reason: ExecutionReason | null;
  /** SHA-256 (hex) da forma canônica do vínculo: o que a pessoa aprova. */
  readonly bindingHash: string;
  /** Todos os parâmetros cobertos pelo hash (SR-1: a tela mostra todos). */
  readonly binding: ExecutionBinding;
  /** Portão da S20: `closed` = nenhuma execução real sai de `awaiting-approval`. */
  readonly executionGate: "closed" | "open";
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Prazo para aprovar (depois, `expired`). */
  readonly approveBefore: string;
  readonly usage: { readonly steps: number; readonly toolCalls: number; readonly sandboxRounds: number };
  /** Só metadados do changeset validado; nunca conteúdo. */
  readonly result: { readonly changedFiles: number; readonly violations: number; readonly changesetSha256: string | null } | null;
  /** Trilha das transições (metadados). */
  readonly history: readonly ExecutionTransitionDto[];
  /**
   * Parada pedida (cancelamento, orçamento, falha ou fim) e AINDA NÃO confirmada pelo
   * processo do laço ou pelo sandbox. O estado continua o atual até a confirmação.
   */
  readonly stopRequested: boolean;
  /**
   * Revisão MONOTÔNICA da execução (cresce a cada mudança emitida, inclusive uso e pedido
   * de parada, que não mudam `updatedAt`). O cliente compara por ela: empate de horário
   * nunca faz o estado exibido regredir (revisão de frontend 2026-12-23, F2).
   */
  readonly revision: number;
}

const EXECUTION_ID = /^exec_[0-9a-f]{32}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_HISTORY = 32;

export const isExecutionId = (value: unknown): value is string => typeof value === "string" && EXECUTION_ID.test(value);

/**
 * Validação estrita do DTO recebido do runtime (dashboard). Chaves exatas; estados,
 * motivos e números conferidos; o vínculo passa por `canonicalExecutionBinding`.
 */
export function parseExecutionDto(value: unknown): ExecutionDto {
  const fail = (): never => {
    throw new ExecutionContractError("execução fora do contrato");
  };
  const record = (input: unknown, keys: string): Record<string, unknown> => {
    if (input === null || typeof input !== "object" || Array.isArray(input) || Object.keys(input).sort().join(",") !== keys) fail();
    return input as Record<string, unknown>;
  };
  const count = (input: unknown, max: number): number => (typeof input === "number" && Number.isSafeInteger(input) && input >= 0 && input <= max ? input : fail());
  const state = (input: unknown): ExecutionState => ((EXECUTION_STATES as readonly unknown[]).includes(input) ? (input as ExecutionState) : fail());
  const reason = (input: unknown): ExecutionReason | null => (input === null ? null : (EXECUTION_REASONS as readonly unknown[]).includes(input) ? (input as ExecutionReason) : fail());
  const time = (input: unknown): string => (typeof input === "string" && TIMESTAMP.test(input) ? input : fail());
  const dto = record(value, "agentId,approveBefore,binding,bindingHash,conversationId,createdAt,executionGate,executionId,history,reason,result,revision,schemaVersion,state,stopRequested,taskId,updatedAt,usage");
  if (typeof dto.stopRequested !== "boolean") fail();
  if (!Number.isSafeInteger(dto.revision) || (dto.revision as number) < 0) fail();
  // Estado terminal com parada "pendente" é contraditório: recusado.
  if (dto.stopRequested === true && TERMINAL_STATES.has(dto.state as ExecutionState)) fail();
  if (dto.schemaVersion !== "1.0" || !isExecutionId(dto.executionId)) fail();
  for (const key of ["conversationId", "taskId", "agentId"] as const) if (typeof dto[key] !== "string" || !SAFE_ID.test(dto[key] as string)) fail();
  if (typeof dto.bindingHash !== "string" || !/^[0-9a-f]{64}$/.test(dto.bindingHash)) fail();
  if (dto.executionGate !== "closed" && dto.executionGate !== "open") fail();
  let binding: ExecutionBinding;
  try {
    binding = dto.binding as ExecutionBinding;
    canonicalExecutionBinding(binding);
  } catch {
    return fail();
  }
  if (binding.taskId !== dto.taskId || binding.agentId !== dto.agentId) fail();
  const usage = record(dto.usage, "sandboxRounds,steps,toolCalls");
  let result: ExecutionDto["result"] = null;
  if (dto.result !== null) {
    const raw = record(dto.result, "changedFiles,changesetSha256,violations");
    if (raw.changesetSha256 !== null && (typeof raw.changesetSha256 !== "string" || !/^[0-9a-f]{64}$/.test(raw.changesetSha256))) fail();
    result = Object.freeze({ changedFiles: count(raw.changedFiles, 100_000), violations: count(raw.violations, 100_000), changesetSha256: raw.changesetSha256 as string | null });
  }
  if (!Array.isArray(dto.history) || dto.history.length === 0 || dto.history.length > MAX_HISTORY) fail();
  const history = (dto.history as unknown[]).map((item) => {
    const entry = record(item, "at,reason,state");
    return Object.freeze({ at: time(entry.at), state: state(entry.state), reason: reason(entry.reason) });
  });
  const current = state(dto.state);
  if (history[history.length - 1]!.state !== current) fail();
  return Object.freeze({
    schemaVersion: "1.0",
    executionId: dto.executionId as string,
    conversationId: dto.conversationId as string,
    taskId: dto.taskId as string,
    agentId: dto.agentId as string,
    state: current,
    reason: reason(dto.reason),
    bindingHash: dto.bindingHash as string,
    binding,
    executionGate: dto.executionGate as "closed" | "open",
    createdAt: time(dto.createdAt),
    updatedAt: time(dto.updatedAt),
    approveBefore: time(dto.approveBefore),
    usage: Object.freeze({ steps: count(usage.steps, 1000), toolCalls: count(usage.toolCalls, 1000), sandboxRounds: count(usage.sandboxRounds, 1000) }),
    result,
    history: Object.freeze(history),
    stopRequested: dto.stopRequested as boolean,
    revision: dto.revision as number,
  });
}
