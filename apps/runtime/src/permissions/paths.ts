/**
 * Validação de caminhos e globs do Permission Engine. Independente de
 * `scripts/agent-scope-check.mjs` (que não é barreira de segurança); a
 * semântica de glob é a mesma, conferida por teste de equivalência.
 */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\..*)?$/i;
export const MAX_PATH_LENGTH = 1024;

/**
 * Motivo pelo qual um caminho relativo à raiz é inseguro, ou `null` se for válido.
 * Rejeita tudo o que possa escapar da raiz, apontar para metadados do Git ou
 * ter significado especial no Windows (fluxos alternativos `:`, nomes curtos
 * `~1`, pontos e espaços finais, nomes de dispositivo).
 */
export function unsafePathReason(candidate: unknown): string | null {
  if (typeof candidate !== "string" || candidate.length === 0) return "caminho vazio ou não textual";
  if (candidate.length > MAX_PATH_LENGTH) return "caminho longo demais";
  if (/\p{Cc}/u.test(candidate)) return "caminho com caractere de controle";
  // RV-A-L3: formatação invisível (bidi, ZWJ, BOM...) e separadores de linha/parágrafo
  // permitem falsificar visualmente o caminho mostrado na aprovação.
  // Revisão de 2026-12-21: também Default_Ignorable (preenchedores Hangul, CGJ, seletores de
  // variação), espaços não ASCII (NBSP, U+3000) e surrogates isolados (colidem como U+FFFD no tar).
  if (/[\uD800-\uDFFF]/u.test(candidate)) return "caminho com surrogate UTF-16 isolado"; // par válido = 1 ponto de código no modo u
  if (/[\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|[^\P{Zs} ]/u.test(candidate)) return "caminho com caractere invisível de formatação (bidi/Cf)";
  // RV-A-L2: curingas e caracteres reservados do Windows nunca são nome literal de arquivo.
  if (/[*?<>|"]/.test(candidate)) return "caminho com curinga ou caractere reservado do Windows (* ? < > | \")";
  if (candidate.includes("\\")) return "caminho com barra invertida";
  if (candidate.startsWith("/") || /^[A-Za-z]:/.test(candidate)) return "caminho absoluto";
  if (candidate.includes(":")) return "caminho com ':' (fluxo alternativo ou unidade)";
  const segments = candidate.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === ".") return "segmento vazio ou '.'";
    if (segment === "..") return "path traversal (..)";
    // RV-A-L2: segmento iniciado por '-' é confundível com opção de linha de comando.
    if (segment.startsWith("-")) return "segmento iniciado por '-' (confundível com opção de comando)";
    if (/[. ]$/.test(segment)) return "segmento terminado em ponto ou espaço (alias no Windows)";
    if (/~\d/.test(segment)) return "nome curto do Windows (~N)";
    if (segment.toLowerCase() === ".git") return "metadados do Git (.git)";
    if (WINDOWS_RESERVED.test(segment)) return "nome de dispositivo reservado do Windows";
  }
  return null;
}

/** Glob → expressão regular ancorada (`**` = qualquer subcaminho; `*` = trecho sem `/`). */
export function globToRegExp(glob: string, ignoreCase = false): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] as string;
    if (ch === "*" && glob[i + 1] === "*") {
      const atStart = i === 0 || glob[i - 1] === "/";
      if (atStart && glob[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
      } else {
        source += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      source += "[^/]*";
    } else {
      source += ch.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`, ignoreCase ? "i" : "");
}

/**
 * Compila uma lista de globs com exclusões (`!glob`) em um predicado.
 * RV-A-L4: as exclusões ignoram sempre maiúsculas/minúsculas (falha para o lado
 * restritivo: `!a/x.md` também exclui `a/X.md`); `ignoreCase` vale só para os
 * padrões permitidos. Mesma semântica em `scripts/agent-scope-check.mjs`.
 */
export function compileScope(globs: readonly string[], ignoreCase = false): (repoPath: string) => boolean {
  const allow: RegExp[] = [];
  const deny: RegExp[] = [];
  for (const entry of globs) {
    if (entry.startsWith("!")) deny.push(globToRegExp(entry.slice(1), true));
    else allow.push(globToRegExp(entry, ignoreCase));
  }
  return (repoPath) => allow.some((re) => re.test(repoPath)) && !deny.some((re) => re.test(repoPath));
}
