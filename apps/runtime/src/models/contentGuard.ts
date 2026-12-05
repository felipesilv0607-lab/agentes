/**
 * Guarda de conteúdo de SAÍDA do Model Gateway: recusa pedidos que contenham
 * padrões típicos de segredo ou de caminho local antes de enviá-los a um
 * provedor.
 *
 * DEFESA EM PROFUNDIDADE, NÃO BARREIRA: é heurística por padrões e não substitui
 * a regra principal desta etapa — o gateway não lê arquivos e não é acionado
 * por agentes nem por rota HTTP. Enquanto R-01, R-02 e R-03 (auditoria humana)
 * estiverem abertos, nenhum conteúdo do repositório pode chegar ao gateway.
 */

const PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, "chave privada"],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/, "chave de API (Anthropic)"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/, "chave de API (OpenAI)"],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{30,}/, "token do GitHub"],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/, "token do GitHub"],
  [/\bAKIA[0-9A-Z]{16}\b/, "chave de acesso AWS"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "token do Slack"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i, "cabeçalho Authorization"],
  [/\b[A-Za-z]:[\\/]Users[\\/]/i, "caminho local do Windows"],
  [/(?:^|[\s"'(=])\/(?:home|Users|root)\/[^\s/]+/, "caminho local de usuário"],
];

export interface ContentGuard {
  /** Motivo da recusa (sem repetir o conteúdo), ou `null` se o texto pode sair. */
  check(text: string): string | null;
}

/** `secrets`: valores exatos que nunca podem sair (token do runtime, chaves configuradas, raiz do repositório). */
export function createContentGuard(secrets: readonly string[] = []): ContentGuard {
  const exact = secrets.filter((value) => value.length >= 8);
  return Object.freeze({
    check(text: string): string | null {
      for (const value of exact) if (text.includes(value)) return "valor secreto configurado ou caminho do repositório";
      for (const [pattern, label] of PATTERNS) if (pattern.test(text)) return label;
      return null;
    },
  });
}
