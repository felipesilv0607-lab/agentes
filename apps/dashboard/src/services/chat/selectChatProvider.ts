/**
 * Instância única do chat, escolhida pelo modo do Vite (ADR 0003, seção 10; H6):
 * - modo `runtime` (LOCAL, só `npm run dev:local`): `RuntimeChatProvider`;
 * - servidor de desenvolvimento em DEMO (`npm run dev`): `DemoChatProvider`;
 * - qualquer build (DEMO do Pages e PUBLICADO): `UnavailableChatProvider`.
 * `import.meta.env.MODE` e `import.meta.env.DEV` viram constantes no build; os ramos LOCAL e
 * DEMO são carregados por `import()` dinâmico dentro de ramos eliminados no build, então nem
 * as rotas de chat nem o orquestrador entram no bundle publicado (`scripts/check-bundle.mjs`).
 */

import { useEffect, useSyncExternalStore } from "react";

import { CATALOG_IDS } from "../observability/mapping.ts";
import { dashboardDataProvider } from "../observability/selectProvider.ts";
import { ChatStore, initialChatState } from "./types.ts";
import type { ChatProvider, ChatState } from "./types.ts";

/** PUBLICADO e builds: o chat não existe nesta fonte. */
export class UnavailableChatProvider extends ChatStore implements ChatProvider {
  constructor() {
    super(initialChatState("unavailable", "unavailable"));
  }
  start(): void {}
  stop(): void {}
  async createConversation(): Promise<void> {}
  async selectConversation(): Promise<void> {}
  async send(): Promise<boolean> {
    return false;
  }
  async retry(): Promise<boolean> {
    return false;
  }
  async cancel(): Promise<void> {}
  async loadPlan(): Promise<void> {}
}

/**
 * Encaminha para o provedor real quando o módulo dinâmico termina de carregar; até lá,
 * responde como "conectando" (ações desabilitadas). Falha no carregamento → `load-failed`
 * (nunca "indisponível nesta versão publicada", que só vale para builds).
 */
class DeferredChatProvider extends ChatStore implements ChatProvider {
  #inner: ChatProvider | null = null;
  #started = false;
  #off: (() => void) | null = null;

  constructor(initial: ChatState, load: () => Promise<ChatProvider>) {
    super(initial);
    load().then(
      (inner) => {
        this.#inner = inner;
        this.#off = inner.subscribe(() => this.update(inner.getState()));
        if (this.#started) inner.start();
        this.update(inner.getState());
      },
      () => this.update({ availability: "load-failed" }),
    );
  }

  start(): void {
    this.#started = true;
    this.#inner?.start();
  }
  stop(): void {
    this.#started = false;
    this.#inner?.stop();
  }
  dispose(): void {
    this.stop();
    this.#off?.();
  }
  createConversation = async (title?: string): Promise<void> => this.#inner?.createConversation(title);
  selectConversation = async (id: string): Promise<void> => this.#inner?.selectConversation(id);
  send = async (text: string): Promise<boolean> => (this.#inner ? this.#inner.send(text) : false);
  retry = async (): Promise<boolean> => (this.#inner ? this.#inner.retry() : false);
  cancel = async (taskId: string): Promise<void> => this.#inner?.cancel(taskId);
  loadPlan = async (taskId: string): Promise<void> => this.#inner?.loadPlan(taskId);
  override dismissError(): void {
    if (this.#inner) this.#inner.dismissError();
    else super.dismissError();
  }
}

function build(): ChatProvider {
  if (import.meta.env.MODE === "runtime") {
    // Ramo eliminado do bundle quando MODE !== "runtime".
    return new DeferredChatProvider(initialChatState("local", "connecting"), async () => {
      const [{ RuntimeChatProvider }, { RuntimeAgentProvider }] = await Promise.all([import("./RuntimeChatProvider.ts"), import("../observability/RuntimeAgentProvider.ts")]);
      const source = dashboardDataProvider;
      if (!(source instanceof RuntimeAgentProvider)) throw new Error("fonte LOCAL esperada");
      return new RuntimeChatProvider({
        baseUrl: "/runtime-api",
        knownAgentIds: CATALOG_IDS,
        health: {
          get: () => {
            const data = source.getState();
            return {
              startedAt: data.health?.startedAt ?? null,
              chatEnabled: data.health?.chat != null,
              online: data.connection === "online",
              failClosed: data.health?.chat?.mode === "fail-closed",
            };
          },
          subscribe: source.subscribe,
        },
        chatEvents: { subscribe: source.subscribeChatEvents },
      });
    });
  }
  if (import.meta.env.DEV) {
    // Ramo eliminado de todo build (DEV = false): o chat DEMO só existe em `npm run dev` (H6).
    return new DeferredChatProvider(initialChatState("demo", "connecting"), async () => {
      const { DemoChatProvider } = await import("./DemoChatProvider.ts");
      return new DemoChatProvider();
    });
  }
  return new UnavailableChatProvider();
}

export const chatProvider: ChatProvider = build();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    // Desenvolvimento: remove também a inscrição no provedor interno (I3).
    if (chatProvider instanceof DeferredChatProvider) chatProvider.dispose();
    else chatProvider.stop();
  });
}

/** Estado do chat; inicia o provedor no primeiro uso. */
export function useChat(): ChatState {
  useEffect(() => {
    chatProvider.start();
  }, []);
  return useSyncExternalStore(chatProvider.subscribe, chatProvider.getState);
}
