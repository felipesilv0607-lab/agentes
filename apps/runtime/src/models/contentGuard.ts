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
  [/-{4,5} ?BEGIN (?:[A-Z0-9]+ ){0,5}PRIVATE KEY(?: BLOCK)? ?-{4,5}|\bPuTTY-User-Key-File-\d|\bAGE-SECRET-KEY-1[A-Z0-9]{20,}/, "chave privada"],
  [/\bsk-ant-[A-Za-z0-9_-]{16,}/, "chave de API (Anthropic)"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/, "chave de API (OpenAI)"],
  [/\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{30,}/, "token do GitHub"],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/, "token do GitHub"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, "chave de acesso AWS"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, "token do Slack"],
  // Mesmos formatos de `scripts/secret-scan.mjs`; a paridade é conferida em `scripts/secret-scan.test.mjs`.
  [/\bglpat-[A-Za-z0-9_-]{20,}/, "token do GitLab"],
  [/\bhf_[A-Za-z0-9]{30,}\b/, "token do Hugging Face"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "chave de API (Google)"],
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/, "webhook do Slack"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/, "chave de API (SendGrid)"],
  [/\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/, "chave da Stripe"],
  [/\bnpm_[A-Za-z0-9]{36}\b/, "token do npm"],
  [/AccountKey=[A-Za-z0-9+/]{80,}={0,2}/, "chave do Azure Storage"],
  [/\beyJ[A-Za-z0-9_-]{10,1024}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10}/, "token JWT"],
  [/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s:/@]{1,256}:[^\s/@]{6,512}@[^\s/]/i, "URL com senha"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i, "cabeçalho Authorization"],
  [/\b[A-Za-z]:[\\/]+Users[\\/]/i, "caminho local do Windows"],
  // RV-A-L6: caminho de rede/UNC com barra invertida (\\host\c$\Users\...) e prefixo \\?\.
  [/\\\\[^\\/\s]+[\\/]+(?:[^\\/\s]+[\\/]+)?Users[\\/]/i, "caminho de rede (UNC)"],
  // Forma com barras normais (//host/share/Users/...) só no início do texto ou depois de
  // espaço/aspas/parêntese/igual: nunca depois de `:` (URL como https://x/users/...).
  [/(?:^|[\s"'(=])\/\/[^/\s]+\/+(?:[^/\s]+\/+)?Users\//i, "caminho de rede (UNC)"],
  [/(?:^|[\s"'(=])\/(?:home|Users|root)\/[^\s/]+/, "caminho local de usuário"],
];

/**
 * RV-A-L6: além do texto cru, confere visões normalizadas para que escapes
 * simples não contornem os padrões: escapes JSON (`\uXXXX`, `\"`, `\\`, `\/`)
 * desfeitos e trechos base64/base64url (>= 24 caracteres) decodificados a partir
 * dos deslocamentos 0 a 3 (um caractere colado à frente não desalinha a
 * decodificação). Sem teto de trechos: o custo é linear no tamanho do texto, e
 * um teto deixaria de conferir o resto em silêncio (revisão de 2026-12-21).
 * Continua heurística (defesa em profundidade); o controle real é não enviar
 * conteúdo do repositório ao gateway.
 */
function views(text: string): string[] {
  const out = [text];
  const unescaped = text
    .replace(/\\u[0-9a-fA-F]{4}/g, (escape: string) => JSON.parse(`"${escape}"`) as string)
    .replace(/\\(["\\/])/g, "$1");
  if (unescaped !== text) out.push(unescaped);
  for (const source of out.slice()) {
    for (const match of source.matchAll(/[A-Za-z0-9+/_-]{24,}={0,2}/g)) {
      const normalized = match[0].replace(/-/g, "+").replace(/_/g, "/");
      for (let offset = 0; offset < 4; offset++) {
        out.push(Buffer.from(normalized.slice(offset), "base64").toString("latin1"));
      }
    }
  }
  return out;
}

export interface ContentGuard {
  /** Motivo da recusa (sem repetir o conteúdo), ou `null` se o texto pode sair. */
  check(text: string): string | null;
}

/** `secrets`: valores exatos que nunca podem sair (token do runtime, chaves configuradas, raiz do repositório). */
export function createContentGuard(secrets: readonly string[] = []): ContentGuard {
  const exact = secrets.filter((value) => value.length >= 8);
  return Object.freeze({
    check(text: string): string | null {
      for (const view of views(text)) {
        for (const value of exact) if (view.includes(value)) return "valor secreto configurado ou caminho do repositório";
        for (const [pattern, label] of PATTERNS) if (pattern.test(view)) return label;
      }
      return null;
    },
  });
}
