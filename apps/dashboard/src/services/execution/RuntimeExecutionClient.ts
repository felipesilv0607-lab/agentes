/**
 * Cliente das rotas de execução do runtime (5B.7), pela fonte LOCAL e pelo proxy do Vite.
 *
 * - Toda resposta e todo evento `execution.updated` passam por `parseExecutionDto` (chaves
 *   exatas) e pela conferência de identidade com o pedido (conversa, tarefa, execução).
 * - SR-1: o hash do vínculo é RECALCULADO no navegador (SHA-256 da forma canônica do
 *   contrato, WebCrypto). DTO cujo hash não corresponde aos parâmetros é descartado: a
 *   pessoa só aprova o que está vendo.
 * - O código de aprovação (Z22) é digitado pela pessoa a partir do terminal do runtime;
 *   o navegador nunca o recebe do runtime e não o guarda depois do envio.
 * - Um DTO nunca regride: estado terminal não volta a ativo e uma atualização mais antiga
 *   (por `updatedAt` e tamanho da trilha) não substitui a atual.
 * - Erros viram textos fixos (`executionErrorMessage`).
 */

import { canonicalExecutionBinding, parseExecutionDto, TERMINAL_STATES } from "../../../../../packages/contracts/src/execution.ts";
import { STREAM_OPENED_EVENT } from "../observability/types.ts";
import type { ExecutionDto } from "../../../../../packages/contracts/src/execution.ts";
import { LOCAL_REQUEST_TIMEOUT_MS, readTextLimited } from "../observability/http.ts";
import { initialExecutionState } from "./types.ts";
import type { ExecutionClient, ExecutionState } from "./types.ts";

/** O maior DTO possível (32 transições, 16 comandos) cabe com folga. */
export const MAX_EXECUTION_JSON_BYTES = 256 * 1024;
const DASHBOARD_HEADERS = { "x-agentes-dashboard": "1" } as const;
const CODE_PATTERN = /^[A-Za-z0-9]{8}$/;
const seg = encodeURIComponent;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type Digest = (text: string) => Promise<string>;

export class ExecutionHttpError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, code: string | null) {
    super(`HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
}

/** DTO válido pelo contrato, mas de outra tarefa/execução ou com hash que não confere. */
export class ExecutionIntegrityError extends Error {}

/** Falha ao cancelar: o texto diz que nada foi confirmado (revisão de frontend, F5). */
export class CancelNotConfirmedError extends Error {}

/** Textos fixos por código do runtime (nunca conteúdo). */
export function executionErrorMessage(error: unknown): string {
  if (error instanceof CancelNotConfirmedError) return `O cancelamento NÃO foi confirmado pelo runtime; o estado exibido é o último confirmado. ${error.message}`;
  if (error instanceof ExecutionIntegrityError) return "A resposta do runtime não confere com os parâmetros exibidos (hash ou identidade). Nada foi mostrado nem aprovado.";
  if (!(error instanceof ExecutionHttpError)) return "Falha ao falar com o runtime local. Verifique a conexão.";
  switch (error.code) {
    case "execution-gate-closed":
      // O runtime recusa ANTES de conferir código e vínculo (revisão de frontend, F1): não afirmar que conferiu.
      return "Portão da S20 FECHADO: o pedido foi recusado antes de conferir o código e o vínculo. Nada foi executado nem consumido.";
    case "invalid-approval-code":
      return "Código de aprovação incorreto. Confira o código mostrado no terminal do runtime (após 5 erros a execução expira).";
    case "binding-changed":
      return "Os parâmetros mudaram desde que você os viu. A execução foi atualizada; confira de novo antes de aprovar.";
    case "execution-busy":
      return "Já existe uma execução ativa: o runtime executa uma por vez.";
    case "execution-not-awaiting":
      return "Esta execução não está mais aguardando aprovação.";
    case "task-not-planned":
      return "O plano não está mais ativo (cancelado ou alterado): não pode ser executado.";
    case "capacity":
      return "Capacidade de execuções pendentes atingida. Cancele uma pendente ou aguarde expirar.";
    case "approval-refused":
      return "O serviço de aprovação recusou o pedido. Nada foi executado.";
    case "isolation-unavailable":
      return "O isolamento do processo do agente não está garantido neste ambiente (rede não restringida). Nada foi executado.";
    case "intervention-required":
      return "Uma parada anterior não foi confirmada (processo ou contêiner podem continuar vivos). Verifique o computador e reinicie o runtime; nenhuma aprovação é aceita até lá.";
    case "runtime-closing":
      return "O runtime está encerrando. Nada foi executado.";
    case "recovery-pending":
      return "O runtime ainda não concluiu a recuperação da inicialização (ou ela falhou). Nenhuma aprovação é aceita até lá.";
    case "invalid-request":
      return "Pedido de execução recusado (agente fora do plano ou corpo inválido).";
    case "not-found":
      return "Execução não encontrada (o runtime pode ter sido reiniciado).";
    case "rate-limited":
      return "Muitas ações em pouco tempo. Tente de novo em alguns segundos.";
    default:
      return error.status === 403 || error.status === 401
        ? "O proxy local ou o runtime recusou o pedido. As rotas de execução exigem o chat e AGENTES_RUNTIME_EXECUTION_ENABLED=true no runtime E no dashboard."
        : "O runtime local recusou o pedido.";
  }
}

/**
 * Atualização aceita só se não regride (revisão de frontend, F2/F3):
 * - mesma execução: só revisão MAIOR (monotônica no runtime); igual ou menor = já visto;
 *   terminal nunca volta a ativo;
 * - outra execução: só a criada DEPOIS; no empate de segundo, só uma ativa substitui uma
 *   terminal (evento atrasado de execução antiga não esconde a nova).
 */
export function supersedes(current: ExecutionDto | undefined, incoming: ExecutionDto): boolean {
  if (current === undefined) return true;
  if (current.executionId !== incoming.executionId) {
    if (incoming.createdAt !== current.createdAt) return incoming.createdAt > current.createdAt;
    return TERMINAL_STATES.has(current.state) && !TERMINAL_STATES.has(incoming.state);
  }
  if (TERMINAL_STATES.has(current.state) && !TERMINAL_STATES.has(incoming.state)) return false;
  return incoming.revision > current.revision;
}

async function webDigest(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface RuntimeExecutionOptions {
  baseUrl: string;
  events: { subscribe(listener: (event: { name: string; data: unknown }) => void): () => void };
  fetch?: FetchLike;
  digest?: Digest;
  /** Prazo de cada pedido (só testes o mudam): um pedido preso não pode impedir o cancelamento. */
  requestTimeoutMs?: number;
}

export class RuntimeExecutionClient implements ExecutionClient {
  #state: ExecutionState = initialExecutionState("unknown");
  readonly #listeners = new Set<() => void>();
  readonly #baseUrl: string;
  readonly #fetch: FetchLike;
  readonly #digest: Digest;
  readonly #timeoutMs: number;
  readonly #events: RuntimeExecutionOptions["events"];
  #off: (() => void) | null = null;

  constructor(options: RuntimeExecutionOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#digest = options.digest ?? webDigest;
    this.#events = options.events;
    this.#timeoutMs = options.requestTimeoutMs ?? LOCAL_REQUEST_TIMEOUT_MS;
  }

  getState = (): ExecutionState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  start(): void {
    if (this.#off !== null) return;
    this.#off = this.#events.subscribe((event) => {
      if (event.name === "execution.updated") void this.#onEvent(event.data);
      // F4: stream (re)aberto — o que mudou enquanto esteve fechado é relido do runtime.
      else if (event.name === STREAM_OPENED_EVENT) for (const dto of Object.values(this.#state.byTask)) void this.#refresh(dto);
    });
  }

  stop(): void {
    this.#off?.();
    this.#off = null;
  }

  #update(change: Partial<ExecutionState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  #setError(taskId: string, message: string | null): void {
    const errors = { ...this.#state.errors };
    if (message === null) delete errors[taskId];
    else errors[taskId] = message;
    this.#update({ errors });
  }

  async #request(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { accept: "application/json", ...DASHBOARD_HEADERS };
    let text: string | undefined;
    if (method === "POST") {
      text = JSON.stringify(body ?? {});
      headers["content-type"] = "application/json";
    }
    const response = await this.#fetch(`${this.#baseUrl}${path}`, { method, headers, body: text, cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(this.#timeoutMs) });
    const raw = await readTextLimited(response, MAX_EXECUTION_JSON_BYTES);
    if (!response.ok) {
      let code: string | null = null;
      try {
        const parsed = JSON.parse(raw) as { error?: unknown };
        if (typeof parsed.error === "string" && /^[a-z-]{1,64}$/.test(parsed.error)) code = parsed.error;
      } catch {
        // sem JSON: só o status
      }
      throw new ExecutionHttpError(response.status, code);
    }
    return JSON.parse(raw) as unknown;
  }

  /** Contrato + identidade + hash recalculado (SR-1). */
  async #verified(value: unknown, expect: { taskId?: string; conversationId?: string; executionId?: string }): Promise<ExecutionDto> {
    const dto = parseExecutionDto(value);
    if (expect.taskId !== undefined && dto.taskId !== expect.taskId) throw new ExecutionIntegrityError("tarefa");
    if (expect.conversationId !== undefined && dto.conversationId !== expect.conversationId) throw new ExecutionIntegrityError("conversa");
    if (expect.executionId !== undefined && dto.executionId !== expect.executionId) throw new ExecutionIntegrityError("execução");
    if ((await this.#digest(canonicalExecutionBinding(dto.binding))) !== dto.bindingHash) throw new ExecutionIntegrityError("hash");
    return dto;
  }

  #store(dto: ExecutionDto): void {
    const previous = this.#state.byTask[dto.taskId];
    if (!supersedes(previous, dto)) return;
    this.#update({ byTask: { ...this.#state.byTask, [dto.taskId]: dto }, availability: "available" });
    // Erro antigo não sobrevive à mudança de execução ou de estado (revisão de frontend, F8).
    if (previous !== undefined && (previous.executionId !== dto.executionId || previous.state !== dto.state) && this.#state.errors[dto.taskId] !== undefined) this.#setError(dto.taskId, null);
  }

  async #onEvent(data: unknown): Promise<void> {
    try {
      this.#store(await this.#verified(data, {}));
    } catch {
      // evento fora do contrato ou com hash divergente: ignorado (a próxima leitura corrige)
    }
  }

  async #act(taskId: string, action: () => Promise<void>): Promise<void> {
    if (this.#state.busy !== null) return;
    this.#update({ busy: taskId });
    try {
      await action();
      this.#setError(taskId, null);
    } catch (error) {
      if (error instanceof ExecutionHttpError && (error.status === 403 || error.status === 404 || error.status === 405) && error.code === null) this.#update({ availability: "disabled" });
      this.#setError(taskId, executionErrorMessage(error));
    } finally {
      this.#update({ busy: null });
    }
  }

  async load(conversationId: string, taskId: string): Promise<void> {
    try {
      const dto = await this.#verified(await this.#request("GET", `/api/conversations/${seg(conversationId)}/tasks/${seg(taskId)}/executions`), { conversationId, taskId });
      this.#store(dto);
    } catch (error) {
      if (error instanceof ExecutionHttpError && error.code === "not-found") {
        if (this.#state.availability === "unknown") this.#update({ availability: "available" });
        return;
      }
      // Proxy sem a rota (403 sem código do runtime) ou runtime sem as rotas (404/405 sem código).
      if (error instanceof ExecutionHttpError && error.code === null) return void this.#update({ availability: "disabled" });
      this.#setError(taskId, executionErrorMessage(error));
    }
  }

  prepare(conversationId: string, taskId: string, agentId: string): Promise<void> {
    return this.#act(taskId, async () => {
      this.#store(await this.#verified(await this.#request("POST", `/api/conversations/${seg(conversationId)}/tasks/${seg(taskId)}/executions`, { agentId }), { conversationId, taskId }));
    });
  }

  approve(taskId: string, code: string): Promise<void> {
    const current = this.#state.byTask[taskId];
    if (current === undefined) return Promise.resolve();
    const normalized = code.trim();
    if (!CODE_PATTERN.test(normalized)) {
      this.#setError(taskId, "O código tem 8 letras ou números, como mostrado no terminal do runtime.");
      return Promise.resolve();
    }
    return this.#act(taskId, async () => {
      try {
        // O hash enviado é o que está na tela (já recalculado): se o runtime tiver outro, recusa (409).
        this.#store(await this.#verified(await this.#request("POST", `/api/executions/${seg(current.executionId)}/approve`, { bindingHash: current.bindingHash, code: normalized }), { executionId: current.executionId, taskId }));
      } finally {
        // Recusa ou não, o estado real é relido do runtime (o portão fechado mantém a espera).
        await this.#refresh(current);
      }
    });
  }

  cancel(taskId: string): Promise<void> {
    const current = this.#state.byTask[taskId];
    if (current === undefined) return Promise.resolve();
    return this.#act(taskId, async () => {
      try {
        this.#store(await this.#verified(await this.#request("POST", `/api/executions/${seg(current.executionId)}/cancel`, {}), { executionId: current.executionId, taskId }));
      } catch (error) {
        // F5: o estado real é relido; a mensagem deixa claro que o cancelamento NÃO foi confirmado.
        await this.#refresh(current);
        throw new CancelNotConfirmedError(executionErrorMessage(error));
      }
    });
  }

  async #refresh(current: ExecutionDto): Promise<void> {
    try {
      this.#store(await this.#verified(await this.#request("GET", `/api/executions/${seg(current.executionId)}`), { executionId: current.executionId, taskId: current.taskId }));
    } catch {
      // mantém o último estado confirmado
    }
  }
}
