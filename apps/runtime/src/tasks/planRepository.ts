/**
 * PlanRepository em memória (ADR 0003 rev. 6, seções 4.2, 6.1 e 9.2): planos
 * e a projeção das tarefas de planejamento (raiz, filhas e atribuições, com
 * estado e versão), indexados por conversa. É publicado na mesma Unit of Work
 * que os eventos correspondentes; o Event Store continua sendo o registro.
 * Cópia na escrita.
 */

import { CHAT_SCHEMA_VERSION } from "../../../../packages/contracts/src/chat.ts";
import type { PlanDto, TaskDto } from "../../../../packages/contracts/src/chat.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { StagedChange } from "../storage/unitOfWork.ts";

export interface ChildRecord {
  readonly taskId: string;
  readonly state: "planned" | "cancelled";
  readonly version: number;
}

export interface AssignmentRecord {
  readonly id: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly role: string;
  readonly assignedAt: string;
  readonly state: "proposed" | "cancelled";
  readonly version: number;
}

export interface TaskRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly state: "planned" | "cancelled";
  readonly version: number;
  readonly createdAt: string;
  readonly endedAt: string | null;
  readonly titleRef: string;
  readonly children: readonly ChildRecord[];
  readonly assignments: readonly AssignmentRecord[];
  readonly plan: PlanDto;
}

export interface StagedPlans extends StagedChange {
  readonly store: "plans";
}

interface State {
  readonly tasks: ReadonlyMap<string, TaskRecord>;
  readonly byConversation: ReadonlyMap<string, readonly string[]>;
}

export interface PlanRepository {
  stagePut(record: TaskRecord): StagedPlans;
  stageReplace(record: TaskRecord): StagedPlans;
  /** Tarefa raiz pelo par (conversa, id): de outra conversa responde como inexistente. */
  get(conversationId: string, taskId: string): TaskRecord | null;
  /** Mais recentes primeiro. */
  list(conversationId: string): TaskRecord[];
  rev(): number;
}

/** Invariante da projeção (seção 9.2): raiz cancelada ⇔ filhas canceladas ⇔ atribuições canceladas. */
export function projectionIsConsistent(record: TaskRecord): boolean {
  const cancelled = record.state === "cancelled";
  if (cancelled !== (record.endedAt !== null)) return false;
  if (record.children.length !== record.plan.steps.length || record.assignments.length !== record.children.length) return false;
  return record.children.every((child) => (child.state === "cancelled") === cancelled) && record.assignments.every((assignment) => (assignment.state === "cancelled") === cancelled);
}

export function taskDto(record: TaskRecord): TaskDto {
  return {
    schemaVersion: CHAT_SCHEMA_VERSION,
    id: record.id,
    conversationId: record.conversationId,
    state: record.state,
    version: record.version,
    createdAt: record.createdAt,
    endedAt: record.endedAt,
    stepCount: record.plan.steps.length,
    agentIds: record.plan.steps.map((step) => step.agentId),
  };
}

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

/**
 * Estado reidratado do journal (Bloco 7): última versão de cada tarefa. Confere a
 * invariante da projeção (seção 9.2) e a coerência da conversa; divergência → a
 * inicialização falha.
 */
function seedState(records: readonly TaskRecord[]): State {
  const tasks = new Map<string, TaskRecord>();
  const byConversation = new Map<string, string[]>();
  for (const record of records) {
    if (typeof record.id !== "string" || typeof record.conversationId !== "string" || tasks.has(record.id) || !projectionIsConsistent(record)) {
      throw new RangeError("journal: tarefas persistidas inconsistentes");
    }
    tasks.set(record.id, deepFreeze(structuredClone(record)));
    byConversation.set(record.conversationId, [record.id, ...(byConversation.get(record.conversationId) ?? [])]);
  }
  return Object.freeze({ tasks, byConversation: new Map([...byConversation].map(([id, list]) => [id, Object.freeze(list)])) });
}

export function createPlanRepository(seed?: readonly TaskRecord[]): PlanRepository {
  let state: State = seed ? seedState(seed) : Object.freeze({ tasks: new Map(), byConversation: new Map() });
  let rev = 0;

  function stage(next: State, record: TaskRecord): StagedPlans {
    const previous = state;
    const stagedRev = rev;
    return Object.freeze({
      store: "plans" as const,
      rev: stagedRev,
      journal: Object.freeze([{ op: "task" as const, record }]),
      currentRev: () => rev,
      publish(): void {
        if (rev !== stagedRev || state !== previous) throw new Error("PlanRepository mudou desde o estágio");
        state = next;
        rev = stagedRev + 1;
      },
      restore(): void {
        state = previous;
        rev = stagedRev;
      },
    });
  }

  return Object.freeze<PlanRepository>({
    stagePut(record) {
      if (state.tasks.has(record.id)) throw new ChatError("storage-inconsistent", 503);
      const tasks = new Map(state.tasks);
      const frozen = deepFreeze(structuredClone(record));
      tasks.set(record.id, frozen);
      const byConversation = new Map(state.byConversation);
      byConversation.set(record.conversationId, Object.freeze([record.id, ...(state.byConversation.get(record.conversationId) ?? [])]));
      return stage(Object.freeze({ tasks, byConversation }), frozen);
    },

    stageReplace(record) {
      const current = state.tasks.get(record.id);
      if (!current || current.conversationId !== record.conversationId) throw new ChatError("storage-inconsistent", 503);
      const tasks = new Map(state.tasks);
      const frozen = deepFreeze(structuredClone(record));
      tasks.set(record.id, frozen);
      return stage(Object.freeze({ tasks, byConversation: state.byConversation }), frozen);
    },

    get(conversationId, taskId) {
      const record = state.tasks.get(taskId);
      return record && record.conversationId === conversationId ? record : null;
    },

    // Ordem do contrato (seção 5.4): `createdAt` decrescente, desempate por `id` decrescente.
    list: (conversationId) =>
      (state.byConversation.get(conversationId) ?? [])
        .map((id) => state.tasks.get(id)!)
        .sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.createdAt < b.createdAt ? 1 : -1)),
    rev: () => rev,
  });
}
