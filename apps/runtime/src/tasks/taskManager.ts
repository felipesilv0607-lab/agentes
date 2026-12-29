/**
 * Task Manager restrito da 5A (ADR 0003 rev. 6, seções 6.1 e 9): só criação
 * → `planned` e `planned → cancelled`. A tabela é mais restrita que a do
 * contrato; aprovar, enfileirar e executar não existem (`invalid-transition`).
 *
 * Monta os lotes de eventos (contrato 1.0) com `source =
 * agentes://runtime/planning`, sem `actor_agent_id` e sem texto: a tarefa raiz
 * aponta para a mensagem por `title_ref`. Funções puras; IDs e relógio vêm de
 * quem chama.
 */

import type { EventEnvelope } from "../../../../packages/contracts/src/index.ts";
import type { PlanDto } from "../../../../packages/contracts/src/chat.ts";
import { ChatError } from "../storage/unitOfWork.ts";
import type { AssignmentRecord, TaskRecord } from "./planRepository.ts";

export const PLANNING_SOURCE = "agentes://runtime/planning";
export const REQUESTED_BY_REF = "agentes://local-user";

/** Transições habilitadas na 5A: liberar outra exige mudar esta tabela, com teste e revisão de segurança. */
export const TASK_TRANSITIONS_5A: Readonly<Record<string, readonly string[]>> = Object.freeze({
  planned: Object.freeze(["cancelled"]),
  cancelled: Object.freeze([]),
});

export function assertTransition(from: string, to: string): void {
  if (!(TASK_TRANSITIONS_5A[from] ?? []).includes(to)) throw new ChatError("invalid-transition", 409);
}

export const titleRef = (conversationId: string, messageId: string): string => `agentes://conversations/${conversationId}/messages/${messageId}`;

export interface PlannedBatch {
  events: EventEnvelope[];
  record: TaskRecord;
}

/** Lote de criação: raiz v1 `planned`; por passo, filha v1 `planned` + atribuição v1 `proposed` (1 + 2 × passos eventos). */
export function buildPlannedBatch(input: { plan: PlanDto; conversationId: string; messageId: string; at: string; eventId: () => string; assignmentId: () => string }): PlannedBatch {
  const { plan, conversationId, at } = input;
  const root = plan.taskId;
  const ref = titleRef(conversationId, input.messageId);
  const events: EventEnvelope[] = [
    {
      event_id: input.eventId(),
      source: PLANNING_SOURCE,
      event_type: "task",
      schema_version: "1.0",
      occurred_at: at,
      task_id: root,
      root_task_id: root,
      aggregate: { type: "task", id: root, version: 1 },
      payload: { state: "planned", created_at: at, title_ref: ref, requested_by_ref: REQUESTED_BY_REF },
    },
  ];
  const assignments: AssignmentRecord[] = [];
  for (const step of plan.steps) {
    const id = input.assignmentId();
    events.push({
      event_id: input.eventId(),
      source: PLANNING_SOURCE,
      event_type: "task",
      schema_version: "1.0",
      occurred_at: at,
      task_id: step.taskId,
      root_task_id: root,
      aggregate: { type: "task", id: step.taskId, version: 1 },
      payload: { state: "planned", created_at: at, parent_task_id: root, requested_by_ref: REQUESTED_BY_REF },
    });
    events.push({
      event_id: input.eventId(),
      source: PLANNING_SOURCE,
      event_type: "assignment",
      schema_version: "1.0",
      occurred_at: at,
      task_id: step.taskId,
      root_task_id: root,
      aggregate: { type: "assignment", id, version: 1 },
      payload: { assignment_id: id, agent_id: step.agentId, role: step.role, state: "proposed", assigned_at: at },
    });
    assignments.push({ id, taskId: step.taskId, agentId: step.agentId, role: step.role, assignedAt: at, state: "proposed", version: 1 });
  }
  const record: TaskRecord = {
    id: root,
    conversationId,
    state: "planned",
    version: 1,
    createdAt: at,
    endedAt: null,
    titleRef: ref,
    children: plan.steps.map((step) => ({ taskId: step.taskId, state: "planned", version: 1 })),
    assignments,
    plan,
  };
  return { events, record };
}

/** Lote de cancelamento (seção 9.2): raiz, filhas e atribuições → `cancelled` com o mesmo `ended_at`. */
export function buildCancelBatch(record: TaskRecord, at: string, eventId: () => string): PlannedBatch {
  assertTransition(record.state, "cancelled");
  const root = record.id;
  const events: EventEnvelope[] = [
    {
      event_id: eventId(),
      source: PLANNING_SOURCE,
      event_type: "task",
      schema_version: "1.0",
      occurred_at: at,
      task_id: root,
      root_task_id: root,
      aggregate: { type: "task", id: root, version: record.version + 1 },
      payload: { state: "cancelled", created_at: record.createdAt, ended_at: at, title_ref: record.titleRef, requested_by_ref: REQUESTED_BY_REF },
    },
  ];
  for (const child of record.children) {
    events.push({
      event_id: eventId(),
      source: PLANNING_SOURCE,
      event_type: "task",
      schema_version: "1.0",
      occurred_at: at,
      task_id: child.taskId,
      root_task_id: root,
      aggregate: { type: "task", id: child.taskId, version: child.version + 1 },
      payload: { state: "cancelled", created_at: record.createdAt, ended_at: at, parent_task_id: root, requested_by_ref: REQUESTED_BY_REF },
    });
  }
  for (const assignment of record.assignments) {
    events.push({
      event_id: eventId(),
      source: PLANNING_SOURCE,
      event_type: "assignment",
      schema_version: "1.0",
      occurred_at: at,
      task_id: assignment.taskId,
      root_task_id: root,
      aggregate: { type: "assignment", id: assignment.id, version: assignment.version + 1 },
      payload: { assignment_id: assignment.id, agent_id: assignment.agentId, role: assignment.role, state: "cancelled", assigned_at: assignment.assignedAt, ended_at: at },
    });
  }
  return {
    events,
    record: {
      ...record,
      state: "cancelled",
      version: record.version + 1,
      endedAt: at,
      children: record.children.map((child) => ({ ...child, state: "cancelled", version: child.version + 1 })),
      assignments: record.assignments.map((assignment) => ({ ...assignment, state: "cancelled", version: assignment.version + 1 })),
    },
  };
}
