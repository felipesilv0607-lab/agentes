/**
 * Fonte DEMO: envolve o `DemoAgentProvider` existente (dados sintéticos,
 * estáticos e sempre rotulados). Não há saúde, eventos nem histórico reais.
 */

import { DemoAgentProvider } from "../agents/DemoAgentProvider.ts";
import type { DashboardData, DashboardDataProvider } from "./types.ts";

export class DemoDataProvider implements DashboardDataProvider {
  readonly #state: DashboardData;

  constructor(agents = new DemoAgentProvider()) {
    const snapshot = agents.getSnapshot();
    this.#state = {
      source: "demo",
      connection: "static",
      agents: snapshot,
      agentsAreLastKnown: false,
      health: null,
      events: { kind: "demo" },
      lastUpdatedAt: null,
      lastHeartbeatAt: null,
      healthUpdatedAt: null,
      history: null,
      message: null,
    };
  }

  getState = (): DashboardData => this.#state;
  subscribe = (): (() => void) => () => undefined;
  start(): void {}
  stop(): void {}
}
