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
 * Confusáveis (revisão da PR #3, M1): letras cirílicas e gregas idênticas a latinas, já em
 * minúsculas. Sem isto, "dеploy" (е cirílico) ou "publіque" (і cirílico) escapavam do
 * vocabulário — inclusive da recusa de publicação. Subconjunto de UTS #39 restrito ao que
 * se confunde com as letras do vocabulário; o restante de outras escritas fica como está.
 */
const CONFUSABLES: ReadonlyMap<string, string> = new Map([
  ["а", "a"], ["в", "b"], ["с", "c"], ["ԁ", "d"], ["е", "e"], ["ё", "e"], ["һ", "h"], ["і", "i"], ["ї", "i"], ["ј", "j"],
  ["к", "k"], ["ӏ", "l"], ["м", "m"], ["н", "h"], ["о", "o"], ["п", "n"], ["р", "p"], ["ԛ", "q"], ["г", "r"], ["ѕ", "s"], ["т", "t"],
  ["ѵ", "v"], ["ԝ", "w"], ["х", "x"], ["у", "y"],
  ["α", "a"], ["β", "b"], ["ε", "e"], ["η", "n"], ["ι", "i"], ["κ", "k"], ["ν", "v"], ["ο", "o"], ["ρ", "p"], ["τ", "t"],
  ["υ", "u"], ["χ", "x"], ["γ", "y"], ["ϲ", "c"], ["ϳ", "j"], ["ı", "i"], ["ɑ", "a"], ["ɡ", "g"], ["ʏ", "y"],
]);
/**
 * Preenchedores invisíveis que não são Cf (Hangul, Khmer, braile vazio, CGJ): contam como letra ou
 * separam a palavra sem aparecer. Removidos como os Cf (revisão cruzada, M-1).
 */
const INVISIBLE_FILLERS = /[\u034F\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]/gu;

/**
 * Símbolos que se leem como letras, mas não são letras Unicode (auditoria de 2026-12-28): sem
 * tratamento, separavam palavras e "🅳🅴🅿🅻🅾🆈" sumia do pedido. Alfanuméricos circulados e
 * quadrados negativos, indicadores regionais (bandeiras), padrões braile, ℮, ∂ e letras APL.
 */
const LETTER_SYMBOLS = /[\u{1F150}-\u{1F169}\u{1F170}-\u{1F189}\u{1F1E6}-\u{1F1FF}\u2801-\u28FF\u212E\u2202\u2373-\u2375\u237A]/u;
/** Letras entre parênteses: NFKC as abriria em "(d)(e)…"; viram um símbolo de `LETTER_SYMBOLS`. */
const PARENTHESIZED_LETTERS = /[\u249C-\u24B5\u{1F110}-\u{1F129}]/gu;

const CONFUSABLE_PATTERN = new RegExp(`[${[...CONFUSABLES.keys()].join("")}]`, "gu");

/**
 * Letras entre parênteses → símbolo suspeito → NFKC (larguras e alfanuméricos matemáticos viram letras comuns) → remoção de caracteres
 * de formato (Cf) → minúsculas → confusáveis → apóstrofo tipográfico → formas canônicas →
 * NFD sem marcas combinantes (acentos). O vocabulário passa pela mesma função (teste em `rules`).
 */
export function normalizeText(text: string): string {
  let out = text.replace(PARENTHESIZED_LETTERS, "\u{1F170}").normalize("NFKC").replace(/\p{Cf}/gu, "").replace(INVISIBLE_FILLERS, "").toLowerCase().replace(CONFUSABLE_PATTERN, (char) => CONFUSABLES.get(char) ?? char).replace(/’/g, "'");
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

/**
 * Texto que o vocabulário não consegue ler. Depois da normalização o vocabulário é só ASCII;
 * qualquer letra ou número não ASCII, ou símbolo que se lê como letra, é suspeito. O roteador pede
 * esclarecimento (nunca monta plano) em vez de descartar a palavra em silêncio.
 *
 * Revisão cruzada (M-1): começou por palavras mistas e latim estendido. Auditoria de 2026-12-28:
 * passou a valer também para a palavra INTEIRA em outra escrita ("corrija o bug e faça 部署",
 * "ꓓꓰꓑꓡꓳꓬ"): antes ela era ignorada e saía um plano sem a parte não lida, possivelmente proibida.
 *
 * Limite: ofuscação só com ASCII ("depl0y", "d-e-p-l-o-y") não é detectada. O chat não executa
 * nada; a barreira de publicação é o Permission Engine, não este vocabulário.
 */
export function hasSuspiciousToken(normalized: string): boolean {
  return /[^\P{L}a-z]|[^\P{N}0-9]/u.test(normalized) || LETTER_SYMBOLS.test(normalized);
}
