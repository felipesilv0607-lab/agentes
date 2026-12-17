/**
 * Vocabulário do roteador determinístico, versão 2 (ADR 0003 rev. 6, seção 7.2),
 * com as decisões H1 de 2026-12-14 (K2, K3, K4 opção c, K5 opção b, K6 opção b).
 *
 * Tudo aqui já está normalizado (minúsculas, sem acentos; seção 7.3, item 1).
 * Verbos: infinitivo e imperativo de "você", "tu" e "vocês", explícitos; sem
 * particípio nem gerúndio; sem radicalização nem correspondência aproximada.
 * Substantivos no singular e no plural. Módulo puro (dados).
 */

import type { ConstraintKind, IntentId } from "../../contracts/src/chat.ts";

export const RULES_VERSION = 4;

export type VocabIntent = IntentId | "publish" | "governance";
export type TermClass = "action-phrase" | "action" | "generic-verb" | "analysis-verb" | "topic-phrase" | "topic";

/** Pesos da seção 7.2. */
export const WEIGHTS: Readonly<Record<TermClass, number>> = Object.freeze({
  "action-phrase": 3,
  action: 2,
  "generic-verb": 2,
  "analysis-verb": 2,
  "topic-phrase": 2,
  topic: 1,
});

export interface VocabEntry {
  /** Tokens normalizados; cada posição lista as alternativas aceitas. */
  readonly pattern: readonly (readonly string[])[];
  readonly cls: TermClass;
  /** `null` em verbos genéricos e de análise (o objeto decide a intenção). */
  readonly intent: VocabIntent | null;
  /** Termos e locuções de ação em inglês valem só em mensagem `en` (seção 7.2). */
  readonly enOnly: boolean;
  /** Forma exibida em `matchedTerms` e `sourceTerms`. */
  readonly term: string;
  /** Verbo de ação de `implement`/`fix` sujeito à regra do objeto (K4, opção b). */
  readonly objectRule: boolean;
}

export type MarkerKind = "negation" | "omission" | "exception" | "bare-exception" | "quantifier" | "alteration-noun" | "alteration-verb" | "preservation" | "read-only";

export interface MarkerEntry {
  readonly pattern: readonly (readonly string[])[];
  readonly kind: MarkerKind;
  readonly term: string;
}

// ---------------------------------------------------------------------------
// Formas verbais (infinitivo, você, tu, vocês)
// ---------------------------------------------------------------------------

const VERBS = {
  implementar: ["implementar", "implemente", "implementa", "implementem"],
  refatorar: ["refatorar", "refatore", "refatora", "refatorem"],
  corrigir: ["corrigir", "corrija", "corrige", "corrijam"],
  consertar: ["consertar", "conserte", "conserta", "consertem"],
  testar: ["testar", "teste", "testa", "testem"],
  revisar: ["revisar", "revise", "revisa", "revisem"],
  auditar: ["auditar", "audite", "audita", "auditem"],
  documentar: ["documentar", "documente", "documenta", "documentem"],
  planejar: ["planejar", "planeje", "planeja", "planejem"],
  coordenar: ["coordenar", "coordene", "coordena", "coordenem"],
  priorizar: ["priorizar", "priorize", "prioriza", "priorizem"],
  publicar: ["publicar", "publique", "publica", "publiquem"],
  commitar: ["commitar", "commite", "commita", "commitem"],
  mergear: ["mergear", "mergeie", "mergeia", "mergeiem"],
  criar: ["criar", "crie", "cria", "criem"],
  adicionar: ["adicionar", "adicione", "adiciona", "adicionem"],
  alterar: ["alterar", "altere", "altera", "alterem"],
  mudar: ["mudar", "mude", "muda", "mudem"],
  modificar: ["modificar", "modifique", "modifica", "modifiquem"],
  editar: ["editar", "edite", "edita", "editem"],
  atualizar: ["atualizar", "atualize", "atualiza", "atualizem"],
  remover: ["remover", "remova", "remove", "removam"],
  apagar: ["apagar", "apague", "apaga", "apaguem"],
  reescrever: ["reescrever", "reescreva", "reescreve", "reescrevam"],
  configurar: ["configurar", "configure", "configura", "configurem"],
  analisar: ["analisar", "analise", "analisa", "analisem"],
  avaliar: ["avaliar", "avalie", "avalia", "avaliem"],
  investigar: ["investigar", "investigue", "investiga", "investiguem"],
  explicar: ["explicar", "explique", "explica", "expliquem"],
  entender: ["entender", "entenda", "entende", "entendam"],
  escrever: ["escrever", "escreva", "escreve", "escrevam"],
  cobrir: ["cobrir", "cubra", "cobre", "cubram"],
  fazer: ["fazer", "faca", "faz", "facam"],
  propor: ["propor", "proponha", "propoe", "proponham"],
  ajustar: ["ajustar", "ajuste", "ajusta", "ajustem"],
  lancar: ["lancar", "lance", "lanca", "lancem"],
  abrir: ["abrir", "abra", "abre", "abram"],
  disparar: ["disparar", "dispare", "dispara", "disparem"],
  executar: ["executar", "execute", "executa", "executem"],
  subir: ["subir", "suba", "sobe", "subam"],
  mandar: ["mandar", "mande", "manda", "mandem"],
  enviar: ["enviar", "envie", "envia", "enviem"],
  colocar: ["colocar", "coloque", "coloca", "coloquem"],
  promover: ["promover", "promova", "promove", "promovam"],
  mexer: ["mexer", "mexa", "mexe", "mexam"],
  tocar: ["tocar", "toque", "toca", "toquem"],
  esquecer: ["esquecer", "esqueca", "esquece", "esquecam"],
  ignorar: ["ignorar", "ignore", "ignora", "ignorem"],
  pular: ["pular", "pule", "pula", "pulem"],
  omitir: ["omitir", "omita", "omite", "omitam"],
  dispensar: ["dispensar", "dispense", "dispensa", "dispensem"],
  deixar: ["deixar", "deixe", "deixa", "deixem"],
} as const satisfies Record<string, readonly string[]>;

type VerbName = keyof typeof VERBS;

// ---------------------------------------------------------------------------
// Construtores
// ---------------------------------------------------------------------------

const entries: VocabEntry[] = [];

/** Palavra de um padrão: verbo (todas as formas), alternativas `a|b` ou literal. */
function slot(word: string): readonly string[] {
  if (word in VERBS) return VERBS[word as VerbName];
  return word.split("|");
}

function add(cls: TermClass, intent: VocabIntent | null, phrases: readonly string[], options: { enOnly?: boolean; objectRule?: boolean } = {}): void {
  for (const phrase of phrases) {
    const words = phrase.split(" ");
    entries.push(
      Object.freeze({
        pattern: Object.freeze(words.map((word) => Object.freeze([...slot(word)]))),
        cls,
        intent,
        enOnly: options.enOnly === true,
        term: words.map((word) => slot(word)[0]).join(" "),
        objectRule: options.objectRule === true,
      }),
    );
  }
}

/** Substantivo no singular e no plural: `teste|testes`. */
const n = (singular: string, plural: string): string => `${singular}|${plural}`;

// ---------------------------------------------------------------------------
// Tabela 7.2 (português)
// ---------------------------------------------------------------------------

// implement
add("action", "implement", ["implementar", "refatorar"], { objectRule: true });
add("action", "implement", [n("implementacao", "implementacoes"), n("refatoracao", "refatoracoes"), n("criacao", "criacoes")]);
add("topic", "implement", [n("funcionalidade", "funcionalidades"), n("feature", "features"), n("codigo", "codigos"), n("developer", "developers"), n("desenvolvedor", "desenvolvedores")]);

// fix
add("action", "fix", ["corrigir", "consertar"], { objectRule: true });
add("action", "fix", [n("correcao", "correcoes"), n("conserto", "consertos")]);
add("topic", "fix", [n("bug", "bugs"), n("erro", "erros"), n("falha", "falhas")]);

// test ("teste" também é substantivo: resolvido pela posição, ver route.ts)
add("action-phrase", "test", ["escrever teste|testes", "adicionar teste|testes", "cobrir com teste|testes"]);
add("action", "test", ["testar"]);
add("topic", "test", [n("teste", "testes"), "cobertura|coberturas", n("regressao", "regressoes"), "qa"]);

// code-review
add("action-phrase", "code-review", ["revisar codigo|codigos", "fazer review", "fazer revisao"]);
add("action", "code-review", ["revisar"]);
add("topic-phrase", "code-review", ["revisao de codigo", "revisor de codigo", "code reviewer"]);
add("topic", "code-review", [n("revisao", "revisoes"), n("review", "reviews"), n("diff", "diffs")]);

// security
add("action-phrase", "security", ["revisar seguranca", "auditar seguranca"]);
add("action", "security", ["auditar", n("auditoria", "auditorias")]);
add("topic-phrase", "security", ["revisao de seguranca", "dados pessoais", "revisor de seguranca", "chave|chaves de api"]);
add("topic", "security", [
  "seguranca",
  n("vulnerabilidade", "vulnerabilidades"),
  n("token", "tokens"),
  n("credencial", "credenciais"),
  n("senha", "senhas"),
  n("segredo", "segredos"),
  n("sessao", "sessoes"),
  n("cookie", "cookies"),
  n("permissao", "permissoes"),
  n("autorizacao", "autorizacoes"),
  n("autenticacao", "autenticacoes"),
  n("login", "logins"),
  "xss",
  "csrf",
  n("email", "emails"),
  n("validacao", "validacoes"),
]);

// architecture
add("action-phrase", "architecture", ["avaliar alternativa|alternativas", "propor adr|adrs", "revisar arquitetura"]);
add("topic", "architecture", [n("arquitetura", "arquiteturas"), n("adr", "adrs"), n("contrato", "contratos"), n("alternativa", "alternativas"), n("arquiteto", "arquitetos"), n("architect", "architects")]);

// ci-cd
add("action-phrase", "ci-cd", ["ajustar workflow|workflows", "configurar ci"]);
add("topic-phrase", "ci-cd", ["processo de publicacao", "github actions"]);
add("topic", "ci-cd", ["ci", n("pipeline", "pipelines"), n("workflow", "workflows"), "devops"]);

// documentation
add("action-phrase", "documentation", ["escrever documentacao"]);
add("action", "documentation", ["documentar"]);
add("topic", "documentation", ["readme", "docs", n("guia", "guias"), "documentacao"]);

// accessibility-ux (inclui os termos de interface)
add("action-phrase", "accessibility-ux", ["revisar acessibilidade"]);
add("topic-phrase", "accessibility-ux", ["revisao de acessibilidade", "leitor|leitores de tela"]);
add("topic", "accessibility-ux", ["acessibilidade", "wcag", n("contraste", "contrastes"), n("teclado", "teclados"), "ux"]);
add("topic", "accessibility-ux", [n("interface", "interfaces"), n("tela", "telas"), n("formulario", "formularios"), n("botao", "botoes"), n("layout", "layouts"), "ui"]);

// coordination
add("action", "coordination", ["planejar", "coordenar", "priorizar", n("planejamento", "planejamentos"), "coordenacao"]);
add("topic", "coordination", [n("plano", "planos"), n("prioridade", "prioridades"), "coordinator", n("coordenador", "coordenadores")]);

// verbos genéricos e de análise
add("generic-verb", null, ["criar", "adicionar", "alterar", "mudar", "modificar", "editar", "atualizar", "remover", "apagar", "reescrever", "configurar"]);
add("analysis-verb", null, ["analisar", "avaliar", "investigar", "explicar", "entender"]);

// publish (ação proibida; locuções com tokens intercalados estão em GAP_PUBLISH)
add("action-phrase", "publish", [
  "fazer deploy",
  "fazer push",
  "fazer commit",
  "fazer merge",
  "fazer release",
  "lancar release",
  "abrir pr",
  "abrir pull request",
  "criar pr",
  "criar pull request",
  "disparar workflow",
  "executar workflow",
  "workflow dispatch",
]);
add("action", "publish", ["publicar", "commitar", "mergear"]);
add("topic-phrase", "publish", ["pull request|requests"]);
add("topic", "publish", [n("publicacao", "publicacoes"), n("deploy", "deploys"), "push", n("commit", "commits"), n("merge", "merges"), n("release", "releases"), n("pr", "prs"), "producao"]);

// governança (marcador: não pontua)
add("topic", "governance", [n("catalogo", "catalogos"), "governanca", "standards", n("politica", "politicas")]);

// ---------------------------------------------------------------------------
// Inglês (suporte limitado; seção 7.2)
// ---------------------------------------------------------------------------

const EN = { enOnly: true } as const;
add("action", "implement", ["implement", "refactor"], { enOnly: true, objectRule: true });
add("action", "fix", ["fix"], { enOnly: true, objectRule: true });
add("action", "test", ["test"], EN);
add("action-phrase", "test", ["write test|tests"], EN);
add("action", "code-review", ["review"], EN);
add("action-phrase", "code-review", ["review code"], EN);
add("action", "security", ["audit"], EN);
add("action", "documentation", ["document"], EN);
add("action-phrase", "documentation", ["write docs"], EN);
add("action", "coordination", ["plan", "prioritize"], EN);
add("generic-verb", null, ["create", "add", "change", "modify", "edit", "update", "remove", "delete", "rewrite", "configure"], EN);
add("analysis-verb", null, ["analyze", "evaluate", "investigate", "explain"], EN);
add("action", "publish", ["publish", "deploy", "push", "commit", "merge", "release", "ship"], EN);
add("action-phrase", "publish", ["open pr", "open pull request", "create pull request", "trigger workflow"], EN);
// Tópicos em inglês valem em qualquer mensagem.
add("topic", "test", ["tests"]);
add("topic", "implement", ["code"]);
add("topic", "fix", [n("error", "errors")]);
add("topic", "security", ["security", n("password", "passwords"), n("secret", "secrets")]);

export const VOCABULARY: readonly VocabEntry[] = Object.freeze(entries);

/**
 * Locuções de publicação com até 3 tokens intercalados (seção 7.2):
 * subir/mandar/enviar/colocar/promover … para/em produção, … para/na main.
 */
export const GAP_PUBLISH = Object.freeze({
  verbs: Object.freeze<string[]>([...VERBS.subir, ...VERBS.mandar, ...VERBS.enviar, ...VERBS.colocar, ...VERBS.promover]),
  destinations: Object.freeze([
    Object.freeze(["para", "producao"]),
    Object.freeze(["em", "producao"]),
    Object.freeze(["para", "main"]),
    Object.freeze(["na", "main"]),
  ]),
  maxGap: 3,
});

// ---------------------------------------------------------------------------
// Marcadores (seção 7.4)
// ---------------------------------------------------------------------------

const markers: MarkerEntry[] = [];
function mark(kind: MarkerKind, phrases: readonly string[]): void {
  for (const phrase of phrases) {
    const words = phrase.split(" ");
    markers.push(Object.freeze({ pattern: Object.freeze(words.map((word) => Object.freeze([...slot(word)]))), kind, term: words.map((word) => slot(word)[0]).join(" ") }));
  }
}

mark("negation", ["nao", "nunca", "jamais", "nem", "nenhum", "nenhuma", "sem", "evite", "evitar", "proibido"]);
mark("negation", ["not", "do not", "dont", "doesnt", "isnt", "arent", "wont", "shouldnt", "cant", "cannot", "never", "without", "avoid"]);
mark("omission", ["esquecer", "ignorar", "pular", "omitir", "dispensar", "deixar de", "deixar de lado", "skip", "omit", "ignore", "forget", "leave out"]);
mark("exception", ["exceto", "salvo se", "salvo quando", "a menos que", "except", "other than", "unless"]);
mark("bare-exception", ["salvo", "menos"]);
mark("quantifier", ["nada", "nenhum arquivo", "coisa alguma", "nothing", "anything"]);
mark("alteration-noun", [n("alteracao", "alteracoes"), n("mudanca", "mudancas"), n("modificacao", "modificacoes"), "changes", "modifications", "modification", "edits", "alterations"]);
mark("alteration-verb", ["mexer", "tocar", "fazer", "change", "modify", "edit", "touch", "update", "delete", "remove", "rewrite"]);
// K5 (opção b): verbos de preservação no escopo negado pedem esclarecimento.
mark("preservation", ["quebrar|quebre|quebra|quebrem|quebrando", "afetar|afete|afeta|afetem|afetando", "impactar|impacte|impacta|impactem|impactando", "break|breaking", "affect|affecting", "impact|impacting"]);

// Locuções de somente leitura (seção 13.5, L-7; regras v4): impõem `read-only` à mensagem inteira,
// como "não altere nada". Com uma intenção de alteração afirmada → `incompatible-constraint`.
// "read-only" e "read only" chegam como os mesmos dois tokens.
mark("read-only", [
  "somente|apenas|so|unicamente|exclusivamente leitura",
  "somente|apenas|so|unicamente|exclusivamente para leitura",
  "somente|apenas|so|unicamente|exclusivamente de leitura",
  "leitura somente|apenas",
  "modo leitura",
  "zero|0 alteracao|alteracoes|mudanca|mudancas|modificacao|modificacoes|arquivo|arquivos|edicao|edicoes",
  "nada deve|pode|devera|sera ser alterado|modificado|mudado|tocado",
  "nada deve|pode|devera mudar|mudado|alterado|modificado",
  "read only",
  "readonly",
  "zero|0 changes|change|edits|edit|modifications|modification|alterations|files|file|writes|write",
  "change|modify|edit|touch|alter|update nothing",
  "changes|modifies|edits|touches|alters nothing",
  "leave|keep everything|all unchanged|untouched|intact",
  "leave|keep everything|all as is",
  "nothing should|must|will|may|can change",
  "nothing changes",
  "view only",
  "nada muda|mudara",
  "nada de alteracoes|alteracao|mudancas|mudanca|modificacoes|modificacao",
  "nothing should|must|will|may|can be changed|modified|altered|touched|edited",
  "deixe|deixar|mantenha|manter tudo intacto|inalterado",
  "deixe|deixar|mantenha|manter tudo como esta",
]);

export const MARKERS: readonly MarkerEntry[] = Object.freeze(markers);

/** Sentinela interna para `no` como marcador de negação em mensagem `en` (nunca casa com o vocabulário). */
export const NO_NEGATION_TOKEN = "no#neg";

export const ARTICLES: ReadonlySet<string> = new Set(["o", "a", "os", "as", "um", "uma", "the"]);
/** Em locuções, `de` casa também `do`, `da`, `dos`, `das`. */
export const DE_VARIANTS: ReadonlySet<string> = new Set(["de", "do", "da", "dos", "das"]);
export const NEUTRAL_PHRASES: readonly (readonly string[])[] = Object.freeze([["pelo", "menos"], ["ao", "menos"], ["no", "minimo"], ["at", "least"]]);
export const CLAUSE_CONJUNCTIONS: ReadonlySet<string> = new Set(["mas", "porem", "contudo", "entretanto", "but", "however"]);
export const COORDINATORS: ReadonlySet<string> = new Set(["e", "and"]);

// ---------------------------------------------------------------------------
// Idioma (seção 7.4, com K2)
// ---------------------------------------------------------------------------

const PT_FUNCTION_WORDS = ["o", "os", "de", "da", "das", "dos", "em", "na", "nas", "nos", "um", "uma", "que", "e", "para", "com", "mas", "nao"];
const EN_FUNCTION_WORDS = ["the", "to", "and", "with", "for", "of", "please", "but", "any", "not", "dont", "doesnt", "isnt", "arent", "wont", "shouldnt", "cant", "cannot", "never", "without", "avoid"];
/**
 * Substantivos e quantificadores em inglês que, depois de `no` numa mensagem `pt`, indicam
 * "no changes" em inglês (`mixed-language`), sem virar indicador de idioma: "changes" é
 * anglicismo comum em português técnico ("Revise as changes no código"; seção 13.5, L-5).
 */
/**
 * L-7 (seção 13.5): em mensagem `en`, "no files", "no file changes" e "no writes" equivalem a "zero files"
 * (somente leitura). "no" em português ("no arquivo") nunca passa por aqui: só palavras inglesas.
 */
export const EN_NO_FILE_WORDS = new Set(["file", "files", "writes", "write"]);

export const EN_NEGATABLE_AFTER_NO = new Set(["changes", "modifications", "modification", "edits", "alterations", "nothing", "anything"]);
/** Não contam como indicador: ambíguas, empréstimos e nomes usados nas duas línguas. */
const NEUTRAL_LANGUAGE_WORDS = new Set([
  "a", "as", "do", "no",
  "bug", "bugs", "feature", "features", "token", "tokens", "login", "logins", "email", "emails", "ci", "readme", "adr", "adrs",
  "xss", "csrf", "wcag", "ux", "ui", "diff", "diffs", "pipeline", "pipelines", "workflow", "workflows", "docs", "layout", "layouts",
  "deploy", "deploys", "push", "commit", "commits", "merge", "merges", "release", "releases", "review", "reviews", "pr", "prs",
  "pull", "request", "requests", "developer", "developers", "architect", "architects", "coordinator", "devops", "qa", "code",
  "reviewer", "github", "actions", "cookie", "cookies", "standards", "dispatch", "configure", "remove", "ignore", "interface", "interfaces",
]);

/** Indicadores de idioma: só termos de um token (os tokens de locuções, como "api" ou "tela", não são termos isolados). */
function vocabTokens(filter: (entry: VocabEntry) => boolean): Set<string> {
  const out = new Set<string>();
  for (const entry of VOCABULARY) if (filter(entry) && entry.pattern.length === 1) for (const token of entry.pattern[0]!) out.add(token);
  return out;
}

const englishTokens = vocabTokens((entry) => entry.enOnly || ["tests", "code", "error", "security", "password", "secret"].includes(entry.term));
const portugueseTokens = vocabTokens((entry) => !entry.enOnly && !englishTokens.has(entry.term));

export const PT_INDICATORS: ReadonlySet<string> = new Set(
  [...PT_FUNCTION_WORDS, ...[...portugueseTokens].filter((token) => !englishTokens.has(token))].filter((token) => !NEUTRAL_LANGUAGE_WORDS.has(token)),
);
export const EN_INDICATORS: ReadonlySet<string> = new Set(
  [...EN_FUNCTION_WORDS, ...[...englishTokens].filter((token) => !portugueseTokens.has(token))].filter((token) => !NEUTRAL_LANGUAGE_WORDS.has(token)),
);

// ---------------------------------------------------------------------------
// Intenções, agentes e responsabilidades (tabela 7.2 e seção 7.6)
// ---------------------------------------------------------------------------

/** Ordem da tabela 7.2: desempates e ordem dos passos dentro da fase. */
export const INTENT_ORDER: readonly IntentId[] = Object.freeze([
  "implement",
  "fix",
  "test",
  "code-review",
  "security",
  "architecture",
  "ci-cd",
  "documentation",
  "accessibility-ux",
  "coordination",
]);

export const CHANGE_INTENTS: ReadonlySet<IntentId> = new Set(["implement", "fix", "test", "documentation", "ci-cd"]);
export const REVIEW_INTENTS: ReadonlySet<IntentId> = new Set(["code-review", "security", "accessibility-ux"]);
/** Intenções de artefato: objeto de verbo genérico (seção 7.2). */
export const ARTIFACT_INTENTS: ReadonlySet<IntentId> = new Set(["test", "documentation", "ci-cd", "coordination"]);

export interface IntentRule {
  principal: string;
  responsibilityIndex: number;
}

export const INTENT_RULES: Readonly<Record<IntentId, IntentRule>> = Object.freeze({
  implement: { principal: "developer", responsibilityIndex: 0 },
  fix: { principal: "developer", responsibilityIndex: 0 },
  test: { principal: "qa-engineer", responsibilityIndex: 0 },
  "code-review": { principal: "code-reviewer", responsibilityIndex: 0 },
  security: { principal: "security-reviewer", responsibilityIndex: 0 },
  architecture: { principal: "architect", responsibilityIndex: 0 },
  "ci-cd": { principal: "devops-engineer", responsibilityIndex: 0 },
  documentation: { principal: "documentation-engineer", responsibilityIndex: 0 },
  "accessibility-ux": { principal: "accessibility-ux-reviewer", responsibilityIndex: 0 },
  coordination: { principal: "coordinator", responsibilityIndex: 0 },
});

/** Consolidação: `coordinator[2]`. */
export const CONSOLIDATION_RULE: IntentRule = Object.freeze({ principal: "coordinator", responsibilityIndex: 2 });

/** Mapa exclusão → restrição (seção 7.4). */
export const EXCLUSION_CONSTRAINTS: Readonly<Partial<Record<IntentId | "publish", ConstraintKind>>> = Object.freeze({
  implement: "no-code-changes",
  fix: "no-code-changes",
  test: "no-test-changes",
  documentation: "no-doc-changes",
  "ci-cd": "no-ci-changes",
  publish: "no-publish",
});

/** Termos sensíveis: tópicos e locuções de tópico de `security`, exceto validação e segurança. */
export function isSensitive(entry: VocabEntry): boolean {
  return entry.intent === "security" && (entry.cls === "topic" || entry.cls === "topic-phrase") && !["validacao", "seguranca", "security"].includes(entry.term);
}

const INTERFACE_TERMS = new Set(["interface", "tela", "formulario", "botao", "layout", "ui"]);
/** Termos de interface: exatamente os da linha `accessibility-ux` (seção 7.2). */
export function isInterfaceTerm(entry: VocabEntry): boolean {
  return entry.intent === "accessibility-ux" && entry.cls === "topic" && INTERFACE_TERMS.has(entry.term);
}

/**
 * Valida as regras contra o catálogo (seção 7.2): todo agente existe, todo agente
 * do catálogo é alcançável e todo `responsibilityIndex` aponta para responsabilidade
 * existente; nenhum termo contém separador. Devolve a lista de erros.
 */
export function validateRules(catalog: readonly { id: string; responsibilities: readonly string[] }[]): string[] {
  const errors: string[] = [];
  const byId = new Map(catalog.map((agent) => [agent.id, agent]));
  const rules = [...Object.entries(INTENT_RULES), ["consolidation", CONSOLIDATION_RULE] as const];
  for (const [name, rule] of rules) {
    const agent = byId.get(rule.principal);
    if (!agent) errors.push(`regra ${name}: agente inexistente ${rule.principal}`);
    else if (rule.responsibilityIndex >= agent.responsibilities.length) errors.push(`regra ${name}: responsabilidade ${rule.responsibilityIndex} inexistente`);
  }
  const reachable = new Set(rules.map(([, rule]) => rule.principal));
  for (const agent of catalog) if (!reachable.has(agent.id)) errors.push(`agente do catálogo inalcançável: ${agent.id}`);
  for (const entry of [...VOCABULARY, ...MARKERS]) {
    for (const position of entry.pattern) for (const token of position) if (!/^[a-z0-9]+$/.test(token)) errors.push(`termo com separador: ${token}`);
  }
  return errors;
}
