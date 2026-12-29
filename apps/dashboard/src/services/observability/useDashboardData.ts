import { useEffect, useState, useSyncExternalStore } from "react";

import { dashboardDataProvider } from "./selectProvider.ts";
import type { DashboardData } from "./types.ts";

/** Estado atual da fonte de dados; inicia o provedor no primeiro uso. */
export function useDashboardData(): DashboardData {
  useEffect(() => {
    dashboardDataProvider.start();
  }, []);
  return useSyncExternalStore(dashboardDataProvider.subscribe, dashboardDataProvider.getState);
}

/** Relógio da interface (para idades "há X min"), atualizado a cada 30 s. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
