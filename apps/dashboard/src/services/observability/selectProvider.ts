/**
 * Instância única do provedor de dados do dashboard, escolhida pelo modo do
 * Vite. `import.meta.env.MODE` é substituído por texto fixo no build; com isso
 * o código da fonte LOCAL (proxy `/runtime-api`) não entra nos builds DEMO e
 * PUBLICADO (verificado por `scripts/check-bundle.mjs`).
 */

import { DemoDataProvider } from "./DemoDataProvider.ts";
import { emptyAgentSnapshot } from "./mapping.ts";
import { PublishedSnapshotProvider } from "./PublishedSnapshotProvider.ts";
import { createProvider, LOCAL_PROXY_PREFIX } from "./providerFactory.ts";
import { RuntimeAgentProvider } from "./RuntimeAgentProvider.ts";
import type { DashboardData, DashboardDataProvider } from "./types.ts";

class MisconfiguredProvider implements DashboardDataProvider {
  readonly #state: DashboardData;
  constructor(message: string) {
    this.#state = {
      source: "published",
      connection: "misconfigured",
      agents: emptyAgentSnapshot("published"),
      agentsAreLastKnown: true,
      health: null,
      events: { kind: "unavailable" },
      lastUpdatedAt: null,
      lastHeartbeatAt: null,
      healthUpdatedAt: null,
      history: null,
      message,
    };
  }
  getState = (): DashboardData => this.#state;
  subscribe = (): (() => void) => () => undefined;
  start(): void {}
  stop(): void {}
}

function build(): DashboardDataProvider {
  const mode = import.meta.env.MODE;
  if (mode === "runtime") {
    // Ramo eliminado do bundle quando MODE !== "runtime".
    return new RuntimeAgentProvider({ baseUrl: LOCAL_PROXY_PREFIX });
  }
  return createProvider(mode, import.meta.env.VITE_AGENTES_PUBLIC_DATA_URL, {
    demo: () => new DemoDataProvider(),
    local: () => new DemoDataProvider(),
    published: (baseUrl) => new PublishedSnapshotProvider({ baseUrl }),
    misconfigured: (message) => new MisconfiguredProvider(message),
  });
}

export const dashboardDataProvider: DashboardDataProvider = build();

// Recarga do módulo em desenvolvimento (HMR): encerra o provedor antigo para
// não deixar streams SSE abertos no runtime (revisão C-02).
if (import.meta.hot) import.meta.hot.dispose(() => dashboardDataProvider.stop());
