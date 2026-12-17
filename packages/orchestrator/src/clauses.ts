/**
 * Casamento de termos e marcadores, expressões neutras e segmentação em
 * cláusulas (ADR 0003 rev. 6, seções 7.3 e 7.4). Módulo puro.
 */

import { BREAK } from "./normalize.ts";
import type { Language, StreamToken } from "./normalize.ts";
import {
  ARTICLES,
  CLAUSE_CONJUNCTIONS,
  COORDINATORS,
  DE_VARIANTS,
  GAP_PUBLISH,
  MARKERS,
  NEUTRAL_PHRASES,
  EN_NEGATABLE_AFTER_NO,
  EN_NO_FILE_WORDS,
  NO_NEGATION_TOKEN,
  VOCABULARY,
  WEIGHTS,
} from "./rules.ts";
import type { MarkerKind, VocabEntry } from "./rules.ts";

export interface Item {
  /** Índices em `tokens` da cláusula: [start, end). */
  start: number;
  end: number;
  token: string;
  vocab: VocabEntry | null;
  marker: MarkerKind | null;
  markerTerm: string | null;
}

export interface MatchContext {
  lang: Language;
  /** "teste" é verbo no início da cláusula ou logo após um marcador de negação; senão, substantivo. */
  verbPosition: boolean;
}

/** Casa um padrão a partir de `start`; artigos entre posições são ignorados; `de` casa do/da/dos/das. */
function matchPattern(tokens: readonly string[], start: number, pattern: readonly (readonly string[])[]): number {
  let k = start;
  for (let p = 0; p < pattern.length; p += 1) {
    const allowed = pattern[p]!;
    if (p > 0) while (k < tokens.length && ARTICLES.has(tokens[k]!) && !allowed.includes(tokens[k]!)) k += 1;
    const token = tokens[k];
    if (token === undefined) return -1;
    const ok = allowed.includes(token) || (allowed.includes("de") && DE_VARIANTS.has(token));
    if (!ok) return -1;
    k += 1;
  }
  return k;
}

const PUBLISH_GAP_ENTRY: VocabEntry = Object.freeze({
  pattern: Object.freeze([GAP_PUBLISH.verbs]),
  cls: "action-phrase",
  intent: "publish",
  enOnly: false,
  term: "subir para producao",
  objectRule: false,
});

function matchGapPublish(tokens: readonly string[], start: number): number {
  if (!GAP_PUBLISH.verbs.includes(tokens[start] ?? "")) return -1;
  for (let gap = 0; gap <= GAP_PUBLISH.maxGap; gap += 1) {
    for (const destination of GAP_PUBLISH.destinations) {
      const end = matchPattern(tokens, start + 1 + gap, destination.map((word) => [word]));
      if (end > 0) return end;
    }
  }
  return -1;
}

const MULTI_VOCAB = VOCABULARY.filter((entry) => entry.pattern.length > 1);
const MULTI_MARKERS = MARKERS.filter((entry) => entry.pattern.length > 1);
const SINGLE_VOCAB = new Map<string, VocabEntry[]>();
for (const entry of VOCABULARY) {
  if (entry.pattern.length !== 1) continue;
  for (const token of entry.pattern[0]!) SINGLE_VOCAB.set(token, [...(SINGLE_VOCAB.get(token) ?? []), entry]);
}
const SINGLE_MARKERS = new Map<string, { kind: MarkerKind; term: string }>();
for (const entry of MARKERS) {
  if (entry.pattern.length !== 1) continue;
  for (const token of entry.pattern[0]!) if (!SINGLE_MARKERS.has(token)) SINGLE_MARKERS.set(token, { kind: entry.kind, term: entry.term });
}
SINGLE_MARKERS.set(NO_NEGATION_TOKEN, { kind: "negation", term: "no" });

const valid = (entry: VocabEntry, lang: Language): boolean => !entry.enOnly || lang === "en";

/** Termo com mais peso; "teste" fora da posição de verbo é substantivo (tópico). */
function resolveSingle(token: string, ctx: MatchContext): VocabEntry | null {
  const candidates = (SINGLE_VOCAB.get(token) ?? []).filter((entry) => valid(entry, ctx.lang));
  if (candidates.length === 0) return null;
  if (token === "teste" && !ctx.verbPosition) return candidates.find((entry) => entry.cls === "topic") ?? null;
  return [...candidates].sort((a, b) => WEIGHTS[b.cls] - WEIGHTS[a.cls])[0] ?? null;
}

/** Correspondência mais longa em `start` (locução, marcador ou termo isolado), ou `null`. */
export function matchAt(tokens: readonly string[], start: number, ctx: MatchContext): Item | null {
  const token = tokens[start];
  if (token === undefined) return null;
  // Locuções (vocabulário, publicação com intercalação e marcadores): a mais longa vence;
  // em empate, a primeira encontrada (vocabulário antes de marcador).
  const candidates: Item[] = [];
  for (const entry of MULTI_VOCAB) {
    if (!valid(entry, ctx.lang)) continue;
    const end = matchPattern(tokens, start, entry.pattern);
    if (end > start) candidates.push({ start, end, token, vocab: entry, marker: null, markerTerm: null });
  }
  const gapEnd = matchGapPublish(tokens, start);
  if (gapEnd > start) candidates.push({ start, end: gapEnd, token, vocab: PUBLISH_GAP_ENTRY, marker: null, markerTerm: null });
  for (const entry of MULTI_MARKERS) {
    const end = matchPattern(tokens, start, entry.pattern);
    if (end > start) candidates.push({ start, end, token, vocab: null, marker: entry.kind, markerTerm: entry.term });
  }
  let best: Item | undefined;
  for (const candidate of candidates) if (best === undefined || candidate.end > best.end) best = candidate;
  if (best !== undefined) return best;
  const vocab = resolveSingle(token, ctx);
  const marker = SINGLE_MARKERS.get(token) ?? null;
  if (vocab === null && marker === null) return null;
  return { start, end: start + 1, token, vocab, marker: marker?.kind ?? null, markerTerm: marker?.term ?? null };
}

/** Divide os tokens de uma cláusula em itens, da esquerda para a direita; cada item consome seus tokens. */
export function matchClause(tokens: readonly string[], lang: Language): Item[] {
  const items: Item[] = [];
  let i = 0;
  let afterNegation = false;
  while (i < tokens.length) {
    const item: Item = matchAt(tokens, i, { lang, verbPosition: i === 0 || afterNegation }) ?? { start: i, end: i + 1, token: tokens[i]!, vocab: null, marker: null, markerTerm: null };
    items.push(item);
    afterNegation = item.marker === "negation";
    i = item.end;
  }
  return items;
}

/**
 * `no` só é marcador antes de algo que ele possa negar: termo do vocabulário,
 * quantificador universal ou substantivo de alteração ("no changes"). Sem isso,
 * "Fix the bug, no changes." perderia a restrição e geraria um plano de alteração.
 */
function startsNegatable(tokens: readonly string[], index: number, lang: Language): boolean {
  let k = index;
  while (k < tokens.length && ARTICLES.has(tokens[k]!)) k += 1;
  const item = matchAt(tokens, k, { lang, verbPosition: false });
  return item?.vocab != null || item?.marker === "quantifier" || item?.marker === "alteration-noun";
}

export interface PreparedStream {
  words: StreamToken[];
  /** K2: `no` seguido de termo negável (vocabulário, quantificador, substantivo de alteração) em mensagem `mixed`. */
  mixedLanguage: boolean;
}

/** Palavras até a próxima fronteira de cláusula, a partir de `index`. */
function segmentFrom(stream: readonly StreamToken[], index: number): string[] {
  const out: string[] = [];
  for (let k = index; k < stream.length; k += 1) {
    const token = stream[k];
    if (token === BREAK || token === undefined) break;
    out.push(token);
  }
  return out;
}

/**
 * Retira as expressões neutras (seção 7.3, item 4) e trata `no` conforme o idioma
 * (K2): neutro em `pt`; marcador em `en` antes de termo negável (vocabulário,
 * quantificador ou substantivo de alteração); em `mixed`, antes de termo negável,
 * sinaliza `mixed-language`.
 */
export function prepareStream(stream: readonly StreamToken[], lang: Language): PreparedStream {
  const words: StreamToken[] = [];
  let mixedLanguage = false;
  for (let i = 0; i < stream.length; i += 1) {
    const token = stream[i];
    if (token === undefined) continue;
    if (token === BREAK) {
      words.push(BREAK);
      continue;
    }
    const neutral = NEUTRAL_PHRASES.find((phrase) => phrase.every((word, offset) => stream[i + offset] === word));
    if (neutral) {
      i += neutral.length - 1;
      continue;
    }
    if (token === "no" && EN_NO_FILE_WORDS.has(segmentFrom(stream, i + 1)[0] ?? "")) {
      // L-7: "no files" → "zero files" (locução de somente leitura) em `en`; em `pt` e `mixed`,
      // esclarecimento (`mixed-language`, como "no changes" em pt; L-5).
      if (lang === "en") words.push("zero");
      else mixedLanguage = true;
      continue;
    }
    if (token === "no") {
      const followedByTerm = startsNegatable(segmentFrom(stream, i + 1), 0, lang);
      if (lang === "en" && followedByTerm) words.push(NO_NEGATION_TOKEN);
      if (lang === "mixed" && followedByTerm) mixedLanguage = true;
      if (lang === "pt" && EN_NEGATABLE_AFTER_NO.has(segmentFrom(stream, i + 1)[0] ?? "")) mixedLanguage = true;
      continue;
    }
    // `nenhum`/`nenhuma` só negam antes de substantivo de alteração ("nenhuma alteração") ou na
    // locução quantificadora ("nenhum arquivo"); fora disso são neutros, para que frases
    // descritivas ("nenhum teste passa") não virem exclusão (seção 13.5, L-4).
    if (token === "nenhum" || token === "nenhuma") {
      const segment = segmentFrom(stream, i);
      const here = matchAt(segment, 0, { lang, verbPosition: false });
      const next = matchAt(segment, 1, { lang, verbPosition: false });
      if (here?.marker !== "quantifier" && next?.marker !== "alteration-noun") continue;
    }
    words.push(token);
  }
  return { words, mixedLanguage };
}

// `no` marcador também abre cláusula, como `without`: "Review the code with no changes." (13.5, L-3).
const SPLIT_BEFORE = new Set(["sem", "without", NO_NEGATION_TOKEN]);

/** `e`/`and` dividem só antes de ação (exceto publicação), verbo genérico ou de análise, negação ou omissão. */
function startsSplitTarget(tokens: readonly string[], index: number, lang: Language): boolean {
  let k = index;
  while (k < tokens.length && ARTICLES.has(tokens[k]!)) k += 1;
  const item = matchAt(tokens, k, { lang, verbPosition: true });
  if (item === null) return false;
  if (item.marker === "negation" || item.marker === "omission") return true;
  const vocab = item.vocab;
  if (vocab === null) return false;
  if (vocab.cls === "generic-verb" || vocab.cls === "analysis-verb") return true;
  return (vocab.cls === "action" || vocab.cls === "action-phrase") && vocab.intent !== "publish";
}

/**
 * Segmentação (seção 7.3, item 2): pontuação; `mas`, `porém`, `contudo`,
 * `entretanto`, `but`, `however`; marcadores de exceção; `sem`/`without`; e
 * `e`/`and` diante de ação. Devolve as cláusulas como listas de tokens.
 */
export function splitClauses(words: readonly StreamToken[], lang: Language): string[][] {
  const clauses: string[][] = [];
  let current: string[] = [];
  const push = (): void => {
    if (current.length > 0) clauses.push(current);
    current = [];
  };
  for (let i = 0; i < words.length; i += 1) {
    const token = words[i];
    if (token === undefined) continue;
    if (token === BREAK) {
      push();
      continue;
    }
    if (CLAUSE_CONJUNCTIONS.has(token)) {
      push();
      continue;
    }
    const rest = segmentFrom(words, i);
    if (SPLIT_BEFORE.has(token) || matchAt(rest, 0, { lang, verbPosition: false })?.marker === "exception") {
      push();
      current.push(token);
      continue;
    }
    if (COORDINATORS.has(token) && current.length > 0 && startsSplitTarget(rest, 1, lang)) {
      push();
      continue;
    }
    current.push(token);
  }
  push();
  return clauses;
}
