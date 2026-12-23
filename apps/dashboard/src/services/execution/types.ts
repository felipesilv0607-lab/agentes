/**
 * Execuções do Bloco 5B no dashboard (ADR 0004 rev. 2, aceita em 2026-12-23; 5B.7).
 *
 * Só a fonte LOCAL tem cliente (`RuntimeExecutionClient`, carregado sob demanda e
 * eliminado de todo build que não seja `--mode runtime`). DEMO, PUBLICADO e builds usam
 * `UnavailableExecutionClient`: nenhuma rota de execução existe nesses bundles.
 *
 * O que a tela mostra vem SEMPRE do DTO do runtime validado pelo contrato e com o hash do
 * vínculo recalculado no navegador (SR-1). Nenhum estado é inferido: "concluída" só aparece
 * quando o runtime informa `completed`.
 */

import type { ExecutionDto } from "../../../../../packages/contracts/src/execution.ts";

export type ExecutionAvailability =
  /** Rotas de execução ligadas no runtime e no proxy. */
  | "available"
  /** Ainda não consultado. */
  | "unknown"
  /** Rotas desligadas (padrão: `AGENTES_RUNTIME_EXECUTION_ENABLED` ausente). */
  | "disabled"
  /** Fonte sem execução (DEMO, PUBLICADO, build). */
  | "unavailable";

export interface ExecutionState {
  availability: ExecutionAvailability;
  /** Execução mais recente conhecida, por `taskId`. */
  byTask: Record<string, ExecutionDto>;
  /** Ação em andamento (`taskId`). */
  busy: string | null;
  /** Erro da última ação, por `taskId` (texto fixo, nunca conteúdo). */
  errors: Record<string, string>;
}

export interface ExecutionClient {
  getState(): ExecutionState;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  /** Lê a execução mais recente da tarefa (se houver). */
  load(conversationId: string, taskId: string): Promise<void>;
  prepare(conversationId: string, taskId: string, agentId: string): Promise<void>;
  /** `code`: o código de uso único mostrado SÓ no terminal do runtime (Z22). */
  approve(taskId: string, code: string): Promise<void>;
  cancel(taskId: string): Promise<void>;
}

export const initialExecutionState = (availability: ExecutionAvailability): ExecutionState => ({ availability, byTask: {}, busy: null, errors: {} });

export class UnavailableExecutionClient implements ExecutionClient {
  readonly #state = initialExecutionState("unavailable");
  getState = (): ExecutionState => this.#state;
  subscribe = (): (() => void) => () => undefined;
  start(): void {}
  stop(): void {}
  load = async (): Promise<void> => undefined;
  prepare = async (): Promise<void> => undefined;
  approve = async (): Promise<void> => undefined;
  cancel = async (): Promise<void> => undefined;
}
