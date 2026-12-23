/**
 * Escolha do cliente de execução: só `--mode runtime` carrega o cliente LOCAL (import
 * dinâmico, ramo eliminado dos demais builds, como o chat). DEMO não simula execução.
 */

import { useEffect, useSyncExternalStore } from "react";
import { dashboardDataProvider } from "../observability/selectProvider.ts";
import { initialExecutionState, UnavailableExecutionClient } from "./types.ts";
import type { ExecutionClient, ExecutionState } from "./types.ts";

/** Adia o carregamento do cliente LOCAL até o primeiro uso. */
class DeferredExecutionClient implements ExecutionClient {
  #inner: ExecutionClient | null = null;
  #state: ExecutionState = initialExecutionState("unknown");
  readonly #listeners = new Set<() => void>();
  #loading: Promise<void> | null = null;
  readonly #load: () => Promise<ExecutionClient>;

  constructor(load: () => Promise<ExecutionClient>) {
    this.#load = load;
  }

  getState = (): ExecutionState => this.#inner?.getState() ?? this.#state;
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
  #ensure(): Promise<void> {
    this.#loading ??= this.#load().then(
      (inner) => {
        this.#inner = inner;
        inner.subscribe(() => this.#notify());
        inner.start();
        this.#notify();
      },
      () => {
        this.#state = initialExecutionState("unavailable");
        this.#notify();
      },
    );
    return this.#loading;
  }
  start(): void {
    void this.#ensure();
  }
  stop(): void {
    this.#inner?.stop();
  }
  load = async (cid: string, tid: string): Promise<void> => {
    await this.#ensure();
    await this.#inner?.load(cid, tid);
  };
  prepare = async (cid: string, tid: string, agentId: string): Promise<void> => {
    await this.#ensure();
    await this.#inner?.prepare(cid, tid, agentId);
  };
  approve = async (tid: string, code: string): Promise<void> => this.#inner?.approve(tid, code);
  cancel = async (tid: string): Promise<void> => this.#inner?.cancel(tid);
}

function build(): ExecutionClient {
  if (import.meta.env.MODE === "runtime") {
    return new DeferredExecutionClient(async () => {
      const [{ RuntimeExecutionClient }, { RuntimeAgentProvider }] = await Promise.all([import("./RuntimeExecutionClient.ts"), import("../observability/RuntimeAgentProvider.ts")]);
      const source = dashboardDataProvider;
      if (!(source instanceof RuntimeAgentProvider)) throw new Error("fonte LOCAL esperada");
      return new RuntimeExecutionClient({ baseUrl: "/runtime-api", events: { subscribe: source.subscribeChatEvents } });
    });
  }
  return new UnavailableExecutionClient();
}

export const executionClient: ExecutionClient = build();

export function useExecutions(): ExecutionState {
  useEffect(() => {
    executionClient.start();
  }, []);
  return useSyncExternalStore(executionClient.subscribe, executionClient.getState, executionClient.getState);
}
