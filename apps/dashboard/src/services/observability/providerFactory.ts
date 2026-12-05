/**
 * Escolha da fonte de dados a partir do modo do Vite (sem ler `import.meta.env`
 * aqui, para que a regra seja testável pelo Node).
 *
 * - modo `runtime`   → LOCAL (somente `vite` em desenvolvimento; o build recusa este modo)
 * - modo `published` → PUBLICADO (exige URL https dos dados)
 * - qualquer outro   → DEMO
 */

import type { DashboardDataProvider, DataSourceKind } from "./types.ts";

export const LOCAL_PROXY_PREFIX = "/runtime-api";

export function sourceForMode(mode: string): DataSourceKind {
  if (mode === "runtime") return "local";
  if (mode === "published") return "published";
  return "demo";
}

/** URL pública dos dados: https, sem credenciais, consulta ou fragmento. */
export function validatePublicDataUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export interface ProviderFactories {
  demo: () => DashboardDataProvider;
  local: () => DashboardDataProvider;
  published: (baseUrl: string) => DashboardDataProvider;
  misconfigured: (message: string) => DashboardDataProvider;
}

export function createProvider(mode: string, publicDataUrl: string | undefined, factories: ProviderFactories): DashboardDataProvider {
  const source = sourceForMode(mode);
  if (source === "local") return factories.local();
  if (source === "published") {
    const url = validatePublicDataUrl(publicDataUrl);
    return url ? factories.published(url) : factories.misconfigured("URL dos dados publicados ausente ou inválida (VITE_AGENTES_PUBLIC_DATA_URL, https).");
  }
  return factories.demo();
}
