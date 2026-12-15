/**
 * Guarda do proxy local `/runtime-api` (somente `npm run dev:local`).
 *
 * O proxy injeta o token do runtime; por isso ele não pode aceitar pedidos de
 * outras páginas abertas no navegador (revisão S-01/S-02):
 * - somente GET;
 * - cabeçalho próprio `x-agentes-dashboard: 1` obrigatório: um site de outra
 *   origem só consegue enviá-lo após preflight (que é recusado), e pedidos
 *   `no-cors` não podem enviá-lo;
 * - `Origin`, se presente, precisa ser a própria origem do servidor de desenvolvimento;
 * - `Sec-Fetch-Site`, se presente, precisa ser `same-origin`.
 * Processos locais (ex.: curl) continuam podendo forjar os cabeçalhos: risco
 * aceito no modelo de máquina de um único usuário (ADR 0002).
 */

export const DASHBOARD_REQUEST_HEADER = "x-agentes-dashboard";

export interface ProxyRequestLike {
  method?: string | undefined;
  headers: Record<string, string | string[] | undefined>;
}

const single = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? undefined : value);

export function isAllowedProxyRequest(req: ProxyRequestLike): boolean {
  const headers = req.headers;
  const host = single(headers.host);
  const origin = headers.origin;
  const site = headers["sec-fetch-site"];
  if (req.method !== "GET" || !host) return false;
  if (single(headers[DASHBOARD_REQUEST_HEADER]) !== "1") return false;
  if (origin !== undefined && single(origin) !== `http://${host}`) return false;
  if (site !== undefined && single(site) !== "same-origin") return false;
  return true;
}
