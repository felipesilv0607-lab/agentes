/**
 * Approval Service (ADR 0004, S1/S2; testes I25–I26).
 *
 * - Nada executa sem aprovação HUMANA explícita por tarefa.
 * - A aprovação fica vinculada ao hash canônico de TODOS os parâmetros (tarefa,
 *   hash do plano, agente, commit-base, ferramentas, rede, limites, concessões
 *   de caminhos restritos e, desde o aceite da ADR 0004 em 2026-12-23, digest da
 *   imagem, lista exata de comandos e orçamento: Z21, RV-B-M2 a). A forma canônica
 *   é a do contrato (`canonicalExecutionBinding`): qualquer mudança invalida a aprovação.
 * - Uso único (consumida atomicamente), validade curta (15 min por padrão).
 * - Aprovador precisa ser humano: agente do catálogo, orquestrador ou o próprio
 *   runtime nunca aprovam (S2). O registro guarda só metadados (sem conteúdo).
 *
 * Estado em memória: reinício do runtime descarta aprovações pendentes (S18:
 * nada é retomado sem nova aprovação).
 *
 * Limites (revisão de 2026-12-23): no máximo UMA aprovação válida por tarefa (uma
 * nova aprovação revoga a anterior, que vira "usada"); no máximo
 * `MAX_PENDING_APPROVALS` pendentes no total (acima disso, recusa
 * `approval-capacity`, nunca descarte de uma válida); expiradas saem do mapa a
 * cada operação; o registro de aposentadas é limitado (FIFO). Esquecer um id
 * aposentado é seguro: só o mapa de pendentes autoriza, e um id desconhecido
 * também é recusado (`unknown-approval`).
 */

import { createHash, randomUUID } from "node:crypto";

import { canonicalExecutionBinding, DEFAULT_EXECUTION_BUDGET } from "../../../../packages/contracts/src/execution.ts";
import type { ExecutionBudget } from "../../../../packages/contracts/src/execution.ts";
import { RESTRICTED_WRITE_GLOBS } from "../permissions/engine.ts";
import { EXECUTION_LIMIT_KEYS, validExecutionLimits } from "../sandbox/limits.ts";
import type { ExecutionLimits } from "../sandbox/limits.ts";

export const APPROVAL_TTL_MS = 15 * 60 * 1000;
/** Pendentes no total (uma por tarefa; a fila de execução da ADR 0004 tem tamanho 1). */
export const MAX_PENDING_APPROVALS = 64;
/** Ids aposentados lembrados para devolver `approval-used`/`approval-expired` em vez de `unknown-approval`. */
export const MAX_RETIRED_APPROVALS = 4096;
const SHA256 = /^[0-9a-f]{64}$/;
const SHA1 = /^[0-9a-f]{40}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Identidades que nunca aprovam (S2). */
const NON_HUMAN_IDS = new Set(["orchestrator", "runtime", "system", "coordinator"]);

export type { ExecutionLimits };

/**
 * RV-B-M2 (d): uma concessão só pode cobrir caminhos DENTRO de um glob restrito
 * (`RESTRICTED_WRITE_GLOBS`, hoje `.github/**`): o próprio glob restrito ou um
 * glob/caminho abaixo da sua base. `**`, `*`, `docs/**` e similares são recusados,
 * porque concederiam escrita fora da área restrita. Segmentos vazios, `.` e `..`
 * também são recusados.
 */
function grantInsideRestricted(grant: string): boolean {
  if (grant.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) return false;
  return RESTRICTED_WRITE_GLOBS.some((restricted) => {
    if (grant === restricted) return true;
    if (!restricted.endsWith("/**")) return false;
    const base = restricted.slice(0, -2); // ".github/"
    return grant.startsWith(base) && grant.length > base.length;
  });
}

export interface ApprovalRequest {
  readonly taskId: string;
  /** SHA-256 do plano aprovado (prévia da 5A). */
  readonly planHash: string;
  readonly agentId: string;
  /** SHA-1 resolvido do commit-base. */
  readonly baseCommit: string;
  /** Ferramentas da lista fechada do papel (ordenadas, sem repetição). */
  readonly tools: readonly string[];
  /** Rede do contêiner: só `none` nesta versão. */
  readonly network: "none";
  readonly limits: ExecutionLimits;
  /** Globs de caminhos restritos concedidos à tarefa (ex.: `.github/workflows/**`); exige revisão de segurança. */
  readonly restrictedGrants: readonly string[];
  /** `sha256:<64 hex>` da imagem do sandbox (Z21). */
  readonly imageDigest: string;
  /** Lista EXATA de comandos fixos (argv) que a execução pode rodar no sandbox (Z21; Z15: vazia na v1). */
  readonly commands: readonly (readonly string[])[];
  /** Orçamento do laço (Z23); nunca acima da diretriz; sem teto de tokens = nenhum modelo. */
  readonly budget: ExecutionBudget;
}

/** No máximo 16 comandos de até 32 argumentos de até 256 caracteres imprimíveis. */
const MAX_COMMANDS = 16;
const ARG = /^[\x20-\x7e]{1,256}$/;
const BUDGET_KEYS = ["modelTokens", "sandboxRounds", "steps", "toolCalls", "wallClockMs"] as const;

function validCommands(commands: unknown): commands is readonly (readonly string[])[] {
  if (!Array.isArray(commands) || commands.length > MAX_COMMANDS) return false;
  if (!commands.every((argv) => Array.isArray(argv) && argv.length >= 1 && argv.length <= 32 && argv.every((arg) => typeof arg === "string" && ARG.test(arg)))) return false;
  return new Set(commands.map((argv: string[]) => JSON.stringify(argv))).size === commands.length;
}

/**
 * Orçamento dentro da diretriz Z23: cada teto é inteiro positivo e no máximo o da
 * diretriz (um orçamento menor é permitido; maior, nunca). `modelTokens` precisa ser
 * `null` enquanto o teto de tokens estiver pendente (Z9/Z23): nenhum modelo.
 */
function validBudget(budget: unknown): budget is ExecutionBudget {
  if (budget === null || typeof budget !== "object" || Array.isArray(budget)) return false;
  const record = budget as Record<string, unknown>;
  if (canonical(Object.keys(record).sort()) !== canonical([...BUDGET_KEYS])) return false;
  if (record.modelTokens !== null) return false;
  return (["steps", "toolCalls", "sandboxRounds", "wallClockMs"] as const).every((key) => {
    const value = record[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= DEFAULT_EXECUTION_BUDGET[key];
  });
}

export interface Approver {
  readonly kind: "human";
  /** Identificador local da pessoa (nunca um agente). */
  readonly id: string;
}

export interface ApprovalRecord {
  readonly approvalId: string;
  readonly paramsHash: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly approverId: string;
  readonly approvedAt: number;
  readonly expiresAt: number;
}

export type ApprovalErrorCode =
  | "invalid-request"
  | "approver-not-human"
  | "self-approval"
  | "unknown-approval"
  | "approval-expired"
  | "approval-used"
  | "approval-mismatch"
  | "approval-capacity";

export class ApprovalError extends Error {
  readonly code: ApprovalErrorCode;
  constructor(code: ApprovalErrorCode) {
    super(code);
    this.name = "ApprovalError";
    this.code = code;
  }
}

/** JSON canônico (chaves ordenadas) dos parâmetros aprovados. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Valida e normaliza a requisição; lança `invalid-request` em qualquer desvio. */
export function normalizeRequest(input: ApprovalRequest, agentIds: ReadonlySet<string>): ApprovalRequest {
  const fail = (): never => {
    throw new ApprovalError("invalid-request");
  };
  // Cópia única (achado S-C10): getters ou Proxy rodam UMA vez; a validação e o
  // valor gravado vêm da mesma cópia de dados puros.
  let raw: ApprovalRequest;
  try {
    raw = JSON.parse(JSON.stringify(input)) as ApprovalRequest;
  } catch {
    return fail();
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) fail();
  const keys = ["agentId", "baseCommit", "budget", "commands", "imageDigest", "limits", "network", "planHash", "restrictedGrants", "taskId", "tools"];
  if (canonical(Object.keys(raw).sort()) !== canonical(keys)) fail();
  if (typeof raw.taskId !== "string" || !ID.test(raw.taskId)) fail();
  if (typeof raw.planHash !== "string" || !SHA256.test(raw.planHash)) fail();
  if (typeof raw.agentId !== "string" || !agentIds.has(raw.agentId)) fail();
  if (typeof raw.baseCommit !== "string" || !SHA1.test(raw.baseCommit)) fail();
  if (raw.network !== "none") fail();
  const lists = [raw.tools, raw.restrictedGrants];
  for (const list of lists) {
    if (!Array.isArray(list) || list.length > 32 || list.some((item) => typeof item !== "string" || !/^[A-Za-z0-9._*/-]{1,128}$/.test(item))) fail();
    if (new Set(list).size !== list.length) fail();
  }
  if (!raw.restrictedGrants.every(grantInsideRestricted)) fail();
  const limits = raw.limits as unknown as Record<string, unknown>;
  if (limits === null || typeof limits !== "object") fail();
  if (canonical(Object.keys(limits).sort()) !== canonical([...EXECUTION_LIMIT_KEYS].sort())) fail();
  // RV-B-M2 (c): mesmos tetos e regras do Sandbox Runner (fonte única).
  if (!validExecutionLimits(limits as unknown as ExecutionLimits)) fail();
  if (typeof raw.imageDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(raw.imageDigest)) fail();
  if (!validCommands(raw.commands)) fail();
  if (!validBudget(raw.budget)) fail();
  return Object.freeze({
    taskId: raw.taskId,
    planHash: raw.planHash,
    agentId: raw.agentId,
    baseCommit: raw.baseCommit,
    tools: Object.freeze([...raw.tools].sort()),
    network: "none",
    limits: Object.freeze({ cpus: raw.limits.cpus, memoryMiB: raw.limits.memoryMiB, pids: raw.limits.pids, timeoutSeconds: raw.limits.timeoutSeconds, workspaceMiB: raw.limits.workspaceMiB }),
    restrictedGrants: Object.freeze([...raw.restrictedGrants].sort()),
    imageDigest: raw.imageDigest,
    // A ordem dos comandos é preservada (é a sequência aprovada); cada argv é exato.
    commands: Object.freeze(raw.commands.map((argv) => Object.freeze([...argv]))),
    budget: Object.freeze({ steps: raw.budget.steps, toolCalls: raw.budget.toolCalls, sandboxRounds: raw.budget.sandboxRounds, wallClockMs: raw.budget.wallClockMs, modelTokens: null }),
  });
}

/** SHA-256 da forma canônica do CONTRATO (`canonicalExecutionBinding`): a mesma que a tela de aprovação mostra. */
export const paramsHashOf = (request: ApprovalRequest): string => createHash("sha256").update(canonicalExecutionBinding(request), "utf8").digest("hex");

export interface ApprovalService {
  approve(request: ApprovalRequest, approver: Approver): ApprovalRecord;
  /** Consome a aprovação (uso único) se os parâmetros forem exatamente os aprovados. */
  consume(approvalId: string, request: ApprovalRequest): ApprovalRecord;
  /** Revoga aprovações ainda não usadas de uma tarefa (cancelamento). */
  revokeTask(taskId: string): number;
  pendingCount(): number;
}

export function createApprovalService(agentIds: readonly string[], options: { now?: () => number; monotonic?: () => number; ttlMs?: number } = {}): ApprovalService {
  // Revisão cruzada B2: a validade é medida num relógio MONOTÔNICO (`performance.now()`):
  // ajuste do relógio do sistema não revive uma aprovação vencida nem encurta uma válida.
  // O relógio de parede só preenche `approvedAt`/`expiresAt` do registro (exibição/auditoria).
  const now = options.now ?? Date.now;
  const monotonic = options.monotonic ?? options.now ?? ((): number => performance.now());
  /** Prazo de cada aprovação pendente, no relógio monotônico. */
  const deadlines = new Map<string, number>();
  const ttl = options.ttlMs ?? APPROVAL_TTL_MS;
  const agents = new Set(agentIds);
  const agentsFolded = new Set(agentIds.map((id) => id.toLowerCase()));
  const pending = new Map<string, ApprovalRecord>();
  /** Aposentadas: motivo pelo qual não valem mais (ordem de inserção = FIFO). */
  const retired = new Map<string, "used" | "expired">();
  const retire = (id: string, reason: "used" | "expired"): void => {
    pending.delete(id);
    deadlines.delete(id);
    retired.delete(id);
    retired.set(id, reason);
    while (retired.size > MAX_RETIRED_APPROVALS) retired.delete(retired.keys().next().value as string);
  };
  const pruneExpired = (at: number): void => {
    for (const id of pending.keys()) if (at >= (deadlines.get(id) ?? at)) retire(id, "expired"); // sem prazo = vencida (falha fechada)
  };

  return Object.freeze({
    approve(raw: ApprovalRequest, approver: Approver): ApprovalRecord {
      const request = normalizeRequest(raw, agents);
      // Identidade AUTODECLARADA: só vale como registro até existir sessão autenticada (rota não implementada).
      const kind: unknown = approver !== null && typeof approver === "object" ? approver.kind : undefined;
      const approverId: unknown = approver !== null && typeof approver === "object" ? approver.id : undefined;
      if (kind !== "human" || typeof approverId !== "string" || !ID.test(approverId)) throw new ApprovalError("approver-not-human");
      const folded = approverId.toLowerCase();
      if (agentsFolded.has(folded) || NON_HUMAN_IDS.has(folded)) throw new ApprovalError(folded === request.agentId.toLowerCase() ? "self-approval" : "approver-not-human");
      const approvedAt = now();
      const startedAt = monotonic();
      pruneExpired(startedAt);
      // Uma aprovação válida por tarefa: a anterior é revogada (nunca duas execuções da mesma tarefa).
      // Revisão cruzada B3: tarefa comparada sem caixa (`T1` e `t1` não ganham duas aprovações).
      const task = request.taskId.toLowerCase();
      for (const [id, existing] of pending) if (existing.taskId.toLowerCase() === task) retire(id, "used");
      if (pending.size >= MAX_PENDING_APPROVALS) throw new ApprovalError("approval-capacity");
      const record: ApprovalRecord = Object.freeze({
        approvalId: randomUUID(),
        paramsHash: paramsHashOf(request),
        taskId: request.taskId,
        agentId: request.agentId,
        approverId,
        approvedAt,
        expiresAt: approvedAt + ttl,
      });
      pending.set(record.approvalId, record);
      deadlines.set(record.approvalId, startedAt + ttl);
      return record;
    },
    consume(approvalId: string, raw: ApprovalRequest): ApprovalRecord {
      if (typeof approvalId !== "string") throw new ApprovalError("unknown-approval");
      const at = monotonic();
      pruneExpired(at);
      const reason = retired.get(approvalId);
      if (reason !== undefined) {
        // Expirada: informada uma vez; tentativas seguintes contam como reutilização.
        if (reason === "expired") retire(approvalId, "used");
        throw new ApprovalError(reason === "expired" ? "approval-expired" : "approval-used");
      }
      const record = pending.get(approvalId);
      if (record === undefined) throw new ApprovalError("unknown-approval");
      const deadline = deadlines.get(approvalId) ?? at;
      // Uso único: retirada antes de qualquer outra verificação (tentativa inválida também consome).
      retire(approvalId, "used");
      if (at >= deadline) throw new ApprovalError("approval-expired");
      let request: ApprovalRequest;
      try {
        request = normalizeRequest(raw, agents);
      } catch {
        throw new ApprovalError("approval-mismatch");
      }
      if (paramsHashOf(request) !== record.paramsHash || request.taskId !== record.taskId || request.agentId !== record.agentId) {
        throw new ApprovalError("approval-mismatch");
      }
      return record;
    },
    revokeTask(taskId: string): number {
      let count = 0;
      const folded = typeof taskId === "string" ? taskId.toLowerCase() : "";
      for (const [id, record] of pending) {
        if (record.taskId.toLowerCase() === folded) {
          retire(id, "used");
          count += 1;
        }
      }
      return count;
    },
    pendingCount: () => {
      pruneExpired(monotonic());
      return pending.size;
    },
  });
}
