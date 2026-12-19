/**
 * Normalização canônica, tokenização e idioma (ADR 0003 rev. 6, seção 7.3,
 * itens 1 a 3, com K2: o idioma é calculado sobre a mensagem inteira logo após
 * a normalização). Módulo puro.
 */

import { EN_INDICATORS, PT_INDICATORS } from "./rules.ts";

export type Language = "pt" | "en" | "mixed";

/** Fronteira de cláusula vinda da pontuação (seção 7.3, item 2). */
export const BREAK = null;
export type StreamToken = string | typeof BREAK;

const CANONICAL: ReadonlyArray<readonly [string, string]> = [
  ["e-mails", "emails"],
  ["e-mail", "email"],
  ["don't", "dont"],
  ["doesn't", "doesnt"],
  ["isn't", "isnt"],
  ["aren't", "arent"],
  ["won't", "wont"],
  ["shouldn't", "shouldnt"],
  ["can't", "cant"],
];

const CANONICAL_PATTERNS = CANONICAL.map(([from, to]) => [new RegExp(`(?<![\\p{L}\\p{N}])${from}(?![\\p{L}\\p{N}])`, "gu"), to] as const);

/**
 * NFC → remoção de caracteres de formato (Cf) → minúsculas → apóstrofo
 * tipográfico → formas canônicas → NFD sem marcas combinantes (acentos).
 * O vocabulário passa pela mesma função (teste em `rules`).
 */
export function normalizeText(text: string): string {
  let out = text.normalize("NFC").replace(/\p{Cf}/gu, "").toLowerCase().replace(/’/g, "'");
  for (const [pattern, to] of CANONICAL_PATTERNS) out = out.replace(pattern, to);
  return out.normalize("NFD").replace(/\p{M}/gu, "");
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const BREAK_CHARS = new Set([".", ";", ",", ":", "!", "?", "\n", "\r"]);

/**
 * Tokens alfanuméricos e fronteiras de cláusula. O ponto entre letras ou dígitos
 * sem espaço ("README.md", "v1.2") não é fronteira; todo o resto separa tokens.
 */
export function tokenize(normalized: string): StreamToken[] {
  const out: StreamToken[] = [];
  const chars = [...normalized];
  let word = "";
  const flush = (): void => {
    if (word.length > 0) out.push(word);
    word = "";
  };
  chars.forEach((char, index) => {
    if (WORD_CHAR.test(char)) {
      word += char;
      return;
    }
    flush();
    if (!BREAK_CHARS.has(char)) return;
    const between = char === "." && index > 0 && WORD_CHAR.test(chars[index - 1] ?? "") && WORD_CHAR.test(chars[index + 1] ?? "");
    if (!between && out[out.length - 1] !== BREAK) out.push(BREAK);
  });
  flush();
  return out;
}

/** `pt` só com indicadores de português; `en` só com de inglês; `mixed` com os dois; sem indicador, `pt`. */
export function detectLanguage(stream: readonly StreamToken[]): Language {
  let pt = false;
  let en = false;
  for (const token of stream) {
    if (token === BREAK) continue;
    if (PT_INDICATORS.has(token)) pt = true;
    if (EN_INDICATORS.has(token)) en = true;
  }
  if (pt && en) return "mixed";
  return en ? "en" : "pt";
}
