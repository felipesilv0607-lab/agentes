/**
 * Configuração do Publisher (variáveis de ambiente), validada antes de qualquer
 * acesso à rede ou ao disco.
 *
 * - AGENTES_RUNTIME_TOKEN        o mesmo token do runtime (somente leitura da API local)
 * - AGENTES_RUNTIME_URL          http em loopback (padrão http://127.0.0.1:8787)
 * - AGENTES_PUBLISHER_OUT_DIR    diretório de saída do ensaio (padrão apps/publisher/out, ignorado pelo Git)
 *
 * O Publisher NÃO tem credencial de publicação: ele nunca executa `git` e
 * nunca envia dados para fora do computador. A publicação é feita por um
 * humano, com o Git, a partir do repositório de dados (ver README).
 *
 * O Publisher também nunca tem o token de escrita do chat (ADR 0003, D3 e K10):
 * se `AGENTES_RUNTIME_WRITE_TOKEN` estiver definido no ambiente dele, mesmo vazio,
 * ele recusa iniciar (falha fechada), antes de ler qualquer outra configuração.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

export const PUBLISHER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(PUBLISHER_ROOT, "..", "..");
export const DEFAULT_RUNTIME_URL = "http://127.0.0.1:8787";
export const DEFAULT_OUT_DIR = path.join(PUBLISHER_ROOT, "out");

export class PublisherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublisherError";
  }
}

export interface PublisherConfig {
  runtimeUrl: string;
  /** Nunca registrar nem gravar. */
  token: string;
  outDir: string;
  timeoutMs: number;
}

export function parseRuntimeUrl(raw: string | undefined): string {
  const value = raw === undefined || raw === "" ? DEFAULT_RUNTIME_URL : raw;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PublisherError("AGENTES_RUNTIME_URL inválida");
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.protocol !== "http:" || !loopback || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new PublisherError("AGENTES_RUNTIME_URL precisa ser http em loopback (127.0.0.1, localhost ou [::1]), sem caminho");
  }
  return url.origin;
}

const isInside = (child: string, parent: string): boolean => {
  const relative = path.relative(parent, child);
  // `..dados` é um nome dentro do diretório, não um caminho para fora (revisão S2-03).
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/**
 * Diretório de ensaio: `apps/publisher/out` (padrão, ignorado pelo Git) ou um
 * diretório FORA do repositório de código. Qualquer outro lugar dentro do
 * repositório é recusado: ex. `apps/dashboard/public` levaria os arquivos ao
 * artefato do Pages sem a confirmação humana (revisão S-08).
 */
export function validateOutDir(outDir: string, repoRoot = REPO_ROOT): string {
  const resolved = path.resolve(outDir);
  if (isInside(resolved, repoRoot) && !isInside(resolved, path.join(repoRoot, "apps", "publisher", "out"))) {
    throw new PublisherError("AGENTES_PUBLISHER_OUT_DIR precisa ser apps/publisher/out ou um diretório fora do repositório de código");
  }
  return resolved;
}

export function loadPublisherConfig(env: Readonly<Record<string, string | undefined>>, overrides: Partial<PublisherConfig> = {}): PublisherConfig {
  if (Object.hasOwn(env, "AGENTES_RUNTIME_WRITE_TOKEN") && env.AGENTES_RUNTIME_WRITE_TOKEN !== undefined) {
    throw new PublisherError("AGENTES_RUNTIME_WRITE_TOKEN está definido no ambiente do Publisher; remova-o (o Publisher nunca recebe o token de escrita do chat)");
  }
  const token = overrides.token ?? env.AGENTES_RUNTIME_TOKEN;
  if (token === undefined || token.length < 32 || token.length > 512 || !/^[\x21-\x7e]+$/.test(token)) {
    throw new PublisherError("AGENTES_RUNTIME_TOKEN ausente ou inválido (mesmo token do runtime)");
  }
  return Object.freeze({
    runtimeUrl: overrides.runtimeUrl ?? parseRuntimeUrl(env.AGENTES_RUNTIME_URL),
    token,
    outDir: validateOutDir(overrides.outDir ?? (env.AGENTES_PUBLISHER_OUT_DIR || DEFAULT_OUT_DIR)),
    timeoutMs: overrides.timeoutMs ?? 10_000,
  });
}
