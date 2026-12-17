/**
 * Análise da mensagem: polaridade das cláusulas, negações, exceções e
 * restrições (seção 7.4) e pontuação das intenções (seção 7.3, itens 7 a 9).
 * Módulo puro: o texto do usuário só é comparado ao vocabulário.
 */

import type { ConstraintKind, IntentId, IntentMode, OutcomeReason } from "../../contracts/src/chat.ts";
import { matchClause, prepareStream, splitClauses } from "./clauses.ts";
import type { Item } from "./clauses.ts";
import { detectLanguage, normalizeText, tokenize } from "./normalize.ts";
import type { Language } from "./normalize.ts";
import {
  ARTICLES,
  ARTIFACT_INTENTS,
  CHANGE_INTENTS,
  EXCLUSION_CONSTRAINTS,
  INTENT_ORDER,
  REVIEW_INTENTS,
  WEIGHTS,
  isInterfaceTerm,
  isSensitive,
} from "./rules.ts";

/** Janela do objeto de um verbo e escopo de um marcador: 6 tokens, sem contar artigos. */
const WINDOW = 6;

type ContributionKind = "action" | "analysis" | "topic";

interface Contribution {
  intent: IntentId;
  weight: number;
  kind: ContributionKind;
  term: string;
}

export interface AcceptedIntent {
  intent: IntentId;
  score: number;
  mode: IntentMode;
  matchedTerms: string[];
  /** Pontos de verbo de análise e de ação: o passo de mudança inclui análise prévia. */
  absorbsAnalysis: boolean;
  /** Algum tópico da própria intenção (ex.: `fix` com "bug"). */
  hasTopic: boolean;
}

export interface MessageAnalysis {
  language: Language;
  /** Ação de publicação em cláusula afirmativa (seção 7.4, etapa 3). */
  forbidden: boolean;
  /** Motivos de esclarecimento detectados antes da pontuação, sem ordem. */
  flags: Set<OutcomeReason>;
  accepted: AcceptedIntent[];
  /** K3: alguma contribuição verbal (ação, locução de ação, verbo genérico ou de análise). */
  hasVerbal: boolean;
  exclusions: Map<IntentId | "publish", string[]>;
  constraints: Map<ConstraintKind, string[]>;
  /** Termos sensíveis em qualquer cláusula e polaridade (seção 7.6, item 4). */
  sensitiveTerms: string[];
  /** Termos de interface em cláusula afirmativa. */
  interfaceTerms: string[];
  /** K4 (opção a): termo de `ci-cd` em cláusula afirmativa. */
  ciTerms: string[];
  governance: boolean;
}

function addTerm<K>(map: Map<K, string[]>, key: K, term: string): void {
  const list = map.get(key) ?? [];
  if (!list.includes(term)) list.push(term);
  map.set(key, list);
}

function pushUnique(list: string[], term: string): void {
  if (!list.includes(term)) list.push(term);
}

/** Posição contada (sem artigos) de cada token da cláusula. */
function countedPositions(tokens: readonly string[]): number[] {
  const out: number[] = [];
  let count = 0;
  for (const token of tokens) {
    out.push(count);
    if (!ARTICLES.has(token)) count += 1;
  }
  out.push(count);
  return out;
}

/** Itens que começam nos 6 tokens contados seguintes a `after`. */
function windowAfter(items: readonly Item[], after: Item, counted: readonly number[]): Item[] {
  const origin = counted[after.end]!;
  return items.filter((item) => item.start >= after.end && counted[item.start]! - origin < WINDOW);
}

const isTopic = (item: Item): boolean => item.vocab !== null && (item.vocab.cls === "topic" || item.vocab.cls === "topic-phrase") && item.vocab.intent !== "governance";

const NEGATIVE_CONCORD = new Set(["nem", "nenhum", "nenhuma"]);

export function analyzeMessage(text: string): MessageAnalysis {
  const stream = tokenize(normalizeText(text));
  const language = detectLanguage(stream);
  const prepared = prepareStream(stream, language);
  const clauses = splitClauses(prepared.words, language);

  const flags = new Set<OutcomeReason>();
  if (prepared.mixedLanguage) flags.add("mixed-language");
  const contributions = new Map<string, Contribution>();
  const exclusions = new Map<IntentId | "publish", string[]>();
  const constraints = new Map<ConstraintKind, string[]>();
  const sensitiveTerms: string[] = [];
  const interfaceTerms: string[] = [];
  const ciTerms: string[] = [];
  let forbidden = false;
  let governance = false;

  const contribute = (key: string, contribution: Contribution): void => {
    if (!contributions.has(key)) contributions.set(key, contribution);
  };
  const exclude = (intent: IntentId | "publish", term: string): void => {
    addTerm(exclusions, intent, term);
    const constraint = EXCLUSION_CONSTRAINTS[intent];
    if (constraint) addTerm(constraints, constraint, term);
  };

  for (const tokens of clauses) {
    const items = matchClause(tokens, language);
    const counted = countedPositions(tokens);

    // Marcadores sensíveis e de governança valem em qualquer polaridade.
    for (const item of items) {
      if (item.vocab && isSensitive(item.vocab)) pushUnique(sensitiveTerms, item.vocab.term);
      if (item.vocab?.intent === "governance") governance = true;
    }

    // `salvo`/`menos` sem complemento: ambíguos se um termo do vocabulário vier nos 3 tokens seguintes.
    for (const item of items) {
      if (item.marker !== "bare-exception") continue;
      if (items.some((other) => other.vocab !== null && other.start >= item.end && other.start < item.end + 3)) flags.add("ambiguous-exception");
    }

    const markerIndex = items.findIndex((item) => item.marker === "negation" || item.marker === "omission" || item.marker === "exception");
    // L-7 (regras v4): locução de somente leitura ("somente leitura", "zero alterações", "read only",
    // "change nothing") e "nenhum arquivo" fora do escopo do marcador impõem `read-only` à mensagem.
    // Dentro do escopo, a locução é dupla negação ou reforço (`applyScope`); registrar a restrição
    // aqui é seguro em qualquer posição (esclarecimento descarta as restrições).
    const scopeItems = markerIndex < 0 ? [] : windowAfter(items, items[markerIndex]!, counted);
    for (const item of items) {
      const readOnly = item.marker === "read-only" || (item.marker === "quantifier" && item.markerTerm === "nenhum arquivo" && !scopeItems.includes(item));
      if (readOnly) addTerm(constraints, "read-only", item.markerTerm ?? item.token);
    }
    if (markerIndex < 0) {
      scoreAffirmative(items, counted);
      continue;
    }
    const reason = applyScope(items, markerIndex, counted, exclude, constraints);
    if (reason) flags.add(reason);
  }

  function scoreAffirmative(items: readonly Item[], counted: readonly number[]): void {
    for (const item of items) {
      const vocab = item.vocab;
      if (vocab === null) continue;
      if (vocab.intent === "governance") continue;
      if (isInterfaceTerm(vocab)) pushUnique(interfaceTerms, vocab.term);
      if (vocab.intent === "ci-cd") pushUnique(ciTerms, vocab.term);
      switch (vocab.cls) {
        case "topic":
        case "topic-phrase":
          if (vocab.intent !== null && vocab.intent !== "publish") contribute(`t:${vocab.term}`, { intent: vocab.intent, weight: WEIGHTS[vocab.cls], kind: "topic", term: vocab.term });
          break;
        case "action-phrase":
        case "action":
          if (vocab.intent === "publish") {
            forbidden = true;
          } else if (vocab.intent !== null && vocab.objectRule) {
            objectRule(items, item, counted, vocab.intent, vocab.term);
          } else if (vocab.intent !== null) {
            contribute(`a:${vocab.term}`, { intent: vocab.intent, weight: WEIGHTS[vocab.cls], kind: "action", term: vocab.term });
          }
          break;
        case "generic-verb":
          objectRule(items, item, counted, "implement", vocab.term);
          break;
        case "analysis-verb":
          for (const topic of windowAfter(items, item, counted).filter(isTopic)) {
            const intent = topic.vocab!.intent;
            if (intent === null || intent === "publish" || intent === "governance") continue;
            contribute(`an:${vocab.term}:${intent}`, { intent, weight: WEIGHTS["analysis-verb"], kind: "analysis", term: vocab.term });
          }
          break;
      }
    }
  }

  /**
   * Verbo genérico (seção 7.2) e, por K4 (opção b), verbo de ação de `implement`/`fix`:
   * cada tópico de intenção de artefato no objeto dá 2 pontos a essa intenção; com
   * tópico de outra intenção, ou sem tópico, a intenção própria do verbo recebe 2.
   */
  function objectRule(items: readonly Item[], verb: Item, counted: readonly number[], own: IntentId, term: string): void {
    const topics = windowAfter(items, verb, counted).filter(isTopic);
    let otherTopic = topics.length === 0;
    for (const topic of topics) {
      const intent = topic.vocab!.intent;
      if (intent !== null && intent !== "publish" && intent !== "governance" && ARTIFACT_INTENTS.has(intent)) {
        contribute(`o:${term}:${intent}`, { intent, weight: 2, kind: "action", term });
      } else {
        otherTopic = true;
      }
    }
    if (otherTopic) contribute(`o:${term}:${own}`, { intent: own, weight: 2, kind: "action", term });
  }

  // Pontuação: soma dos termos distintos; limiar 2 (seção 7.3, itens 8 e 9).
  const byIntent = new Map<IntentId, Contribution[]>();
  for (const contribution of contributions.values()) byIntent.set(contribution.intent, [...(byIntent.get(contribution.intent) ?? []), contribution]);
  const accepted: AcceptedIntent[] = [];
  for (const intent of INTENT_ORDER) {
    const list = byIntent.get(intent) ?? [];
    const score = list.reduce((sum, c) => sum + c.weight, 0);
    if (score < 2) continue;
    const hasAction = list.some((c) => c.kind === "action");
    const hasAnalysis = list.some((c) => c.kind === "analysis");
    accepted.push({
      intent,
      score,
      mode: modeFor(intent, hasAction, hasAnalysis),
      matchedTerms: [...new Set(list.map((c) => c.term))],
      absorbsAnalysis: hasAction && hasAnalysis && CHANGE_INTENTS.has(intent),
      hasTopic: list.some((c) => c.kind === "topic"),
    });
  }

  return {
    language,
    forbidden,
    flags,
    accepted,
    hasVerbal: [...contributions.values()].some((c) => c.kind !== "topic"),
    exclusions,
    constraints,
    sensitiveTerms,
    interfaceTerms,
    ciTerms,
    governance,
  };
}

/** Modo de cada intenção aceita (seção 7.3, item 8; K3: mudança só por tópicos → `analysis`). */
function modeFor(intent: IntentId, hasAction: boolean, hasAnalysis: boolean): IntentMode {
  if (CHANGE_INTENTS.has(intent)) return hasAction ? "change" : "analysis";
  if (REVIEW_INTENTS.has(intent)) return !hasAction && hasAnalysis ? "analysis" : "review";
  return "analysis";
}

/**
 * Cláusula negada ou restritiva: precedência dentro do escopo (seção 7.4, regras
 * 1 a 7, com K5 opção b). Devolve o motivo de esclarecimento, se houver.
 */
function applyScope(
  items: readonly Item[],
  markerIndex: number,
  counted: readonly number[],
  exclude: (intent: IntentId | "publish", term: string) => void,
  constraints: Map<ConstraintKind, string[]>,
): OutcomeReason | null {
  const marker = items[markerIndex]!;
  const scope = windowAfter(items, marker, counted);

  // 1. Dupla negação ("nem" depois de outro marcador só coordena; "nenhum(a)" depois de
  //    outro marcador é concordância negativa do português: "sem nenhuma alteração").
  // L-7: locução de somente leitura no escopo é dupla negação ("não é somente leitura", "don't change
  // nothing"), salvo quando a negação já tem objeto de alteração antes dela: aí é reforço
  // ("sem alterações (somente leitura)", "without changes, read only").
  const readOnlyDoubled = scope.some((item, index) => item.marker === "read-only" && !scope.slice(0, index).some((before) => before.marker === "quantifier" || before.marker === "alteration-noun" || before.marker === "alteration-verb" || before.vocab?.cls === "generic-verb"));
  const doubled = readOnlyDoubled || scope.some((item) => item.marker === "omission" || (item.marker === "negation" && !NEGATIVE_CONCORD.has(item.markerTerm ?? "")));
  if (doubled) return "double-negation";
  // K5 (opção b): verbo de preservação ("sem quebrar os testes") pede esclarecimento.
  if (scope.some((item) => item.marker === "preservation")) return "ambiguous-negation";

  const topics = scope.filter((item) => item.vocab !== null && item.vocab.intent !== null && item.vocab.intent !== "governance" && (item.vocab.cls === "topic" || item.vocab.cls === "topic-phrase" || item.vocab.cls === "action-phrase"));
  const actions = scope.filter((item) => item.vocab !== null && item.vocab.cls === "action" && item.vocab.intent !== null && item.vocab.intent !== "governance");
  const quantifiers = scope.filter((item) => item.marker === "quantifier" || item.marker === "alteration-noun");
  const alteration = scope.filter((item) => item.vocab?.cls === "generic-verb" || item.marker === "alteration-verb");

  const excludeItem = (item: Item): void => {
    const vocab = item.vocab!;
    exclude(vocab.intent as IntentId | "publish", vocab.term);
  };

  // 2. Sem tópico, com quantificador universal ou substantivo de alteração.
  if (topics.length === 0 && quantifiers.length > 0) {
    if (actions.length > 0) {
      actions.forEach(excludeItem);
    } else {
      for (const item of [...quantifiers, ...alteration]) addTerm(constraints, "read-only", item.markerTerm ?? item.vocab?.term ?? item.token);
    }
    return null;
  }
  // 3. Tópico, locução de tópico ou locução de ação (inclusive de publicação).
  if (topics.length > 0) {
    topics.forEach(excludeItem);
    actions.forEach(excludeItem);
    return null;
  }
  // 4. Só termo de ação.
  if (actions.length > 0) {
    actions.forEach(excludeItem);
    return null;
  }
  // 5 a 7. Só verbo de análise, só verbo de alteração sem objeto ou nada reconhecível.
  return "ambiguous-negation";
}
