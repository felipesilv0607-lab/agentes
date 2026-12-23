/**
 * Contrato de execução do Bloco 5B — PREPARAÇÃO (2026-12-23).
 *
 * ESTE MÓDULO NÃO EXECUTA NADA E NÃO TEM CONSUMIDOR. A ADR 0004 (rev. 2) continua
 * PROPOSTA; a implementação do Execution Coordinator, do Tool Registry e das rotas de
 * aprovação exige o aceite dela (Z1) e autorização por etapa (Z20). Aqui ficam só os
 * contratos puros que essa implementação terá de cumprir, para que sejam revisados e
 * testados antes:
 *   - máquina de estados da execução (SR-4, SR-5, R7 passo 4);
 *   - orçamentos do laço com falha fechada (Z23);
 *   - campos e forma canônica do vínculo de aprovação (Z21, RV-B-M2 a/b);
 *   - ambiente do processo filho do laço, sem tokens (Z19);
 *   - mensagens entre o runtime e o processo filho, com esquema estrito (SR-13).
 *
 * `scripts/execution-contract.test.mjs` garante que nenhum código do runtime importa
 * este arquivo antes da autorização.
 */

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
 * SR-5: na inicialização, toda execução não terminal vira `failed` com motivo
 * `runtime-restarted`; nada é retomado sem nova aprovação.
 */
export function stateAfterRestart(state: ExecutionState): { readonly state: ExecutionState; readonly reason: "runtime-restarted" | null } {
  return TERMINAL_STATES.has(state) ? { state, reason: null } : { state: "failed", reason: "runtime-restarted" };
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
  if (!Number.isFinite(nowMs) || nowMs < usage.startedAtMs || nowMs - usage.startedAtMs >= budget.wallClockMs) return { ok: false, exceeded: "wallClockMs" };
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
  readonly limits: Readonly<Record<string, number>>;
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
  if (keys.length !== expected.length || keys.some((key, i) => key !== expected[i])) throw new TypeError("vínculo de execução: campos diferentes do contrato");
  if (!/^sha256:[0-9a-f]{64}$/.test(binding.imageDigest)) throw new TypeError("vínculo de execução: imageDigest inválido");
  if (binding.network !== "none") throw new TypeError("vínculo de execução: rede precisa ser none");
  if (!Array.isArray(binding.commands) || binding.commands.some((argv) => !Array.isArray(argv) || argv.length === 0 || argv.some((arg) => typeof arg !== "string"))) {
    throw new TypeError("vínculo de execução: commands inválido");
  }
  return canonical(binding);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("vínculo de execução: número não finito");
  return JSON.stringify(value) ?? "null";
}

// ---------------------------------------------------------------------------
// Processo filho do laço (Z19)
// ---------------------------------------------------------------------------

/** Únicas variáveis que o processo filho recebe. Nenhum token, chave ou configuração do runtime. */
export const CHILD_ENV_ALLOWLIST = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "LANG"] as const;

/**
 * Ambiente do filho: só as variáveis da lista acima (nome sem caixa), com valor de até 32 KiB.
 * Não há filtro de conteúdo: a proteção é a lista fechada de NOMES (revisão da PR #3: o
 * comentário anterior prometia recusar "valores que pareçam credenciais", o que nunca existiu).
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
    throw new TypeError("mensagem do processo filho fora do contrato");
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
      if (args === null || typeof args !== "object" || Array.isArray(args) || Object.getPrototypeOf(args) !== Object.prototype) fail();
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
