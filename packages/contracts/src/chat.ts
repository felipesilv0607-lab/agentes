/**
 * Contrato do chat do Bloco 5A (ADR 0003, rev. 6, seção 5), versão 1.0.
 *
 * Define corpos de requisição, DTOs de resposta e eventos SSE das rotas de chat.
 * Nenhuma rota usa este módulo nesta etapa: ele só fixa o formato e os parsers.
 * Módulo puro (sem Node, sem DOM).
 *
 * Todo parser é estrito: chave desconhecida ou ausente, `__proto__` próprio,
 * valor fora do enum ou invariante quebrada → `ContractError`. Quem recebe um
 * DTO (dashboard) ou um corpo (runtime) DEVE validá-lo antes de usar: o outro
 * lado é tratado como entrada não confiável. Os parsers devolvem cópias.
 *
 * A prévia de permissões (`PermissionPreviewDto`) nunca é autorização (R14):
 * `previewOnly: true` e `executable: false` são literais obrigatórios na 5A.
 */

import { ensure } from "./events.ts";
import { ensureCount, ensureOneOf, exactKeys, isUtcTimestamp } from "./strict.ts";

export const CHAT_SCHEMA_VERSION = "1.0";

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/** Estados de `task` do contrato de eventos 1.0 (`docs/event-contract.md`, 7.1). */
export const TASK_STATES = ["planned", "queued", "running", "completed", "failed", "blocked", "cancelled"] as const;
export type TaskState = (typeof TASK_STATES)[number];

/** Estados terminais de tarefa: são os que exigem `ended_at` no contrato de eventos. */
export const TERMINAL_TASK_STATES = ["completed", "failed", "cancelled"] as const satisfies readonly TaskState[];

/** Estados de `assignment` do contrato de eventos 1.0 (`docs/event-contract.md`, 7.2). */
export const ASSIGNMENT_STATES = ["proposed", "accepted", "running", "completed", "failed", "blocked", "cancelled", "rejected"] as const;
export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];

export const INTENT_IDS = [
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
] as const;
export type IntentId = (typeof INTENT_IDS)[number];

export const OUTCOMES = ["plan", "clarification", "forbidden"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** `publish-forbidden` é o único motivo de `forbidden`; os demais são de `clarification`. */
export const OUTCOME_REASONS = [
  "publish-forbidden",
  "mixed-language",
  "ambiguous-exception",
  "double-negation",
  "ambiguous-negation",
  "no-intent",
  "conflicting-intents",
  "incompatible-constraint",
  "plan-too-large",
] as const;
export type OutcomeReason = (typeof OUTCOME_REASONS)[number];

export const PLAN_MODES = ["change", "analysis"] as const;
export type PlanMode = (typeof PLAN_MODES)[number];

export const INTENT_MODES = ["change", "analysis", "review"] as const;
export type IntentMode = (typeof INTENT_MODES)[number];

export const CONSTRAINT_KINDS = ["no-publish", "no-test-changes", "no-code-changes", "no-doc-changes", "no-ci-changes", "read-only"] as const;
export type ConstraintKind = (typeof CONSTRAINT_KINDS)[number];

export const STEP_ROLES = ["primary", "support", "review", "consolidation"] as const;
export type StepRole = (typeof STEP_ROLES)[number];

export const STEP_KINDS = ["analysis", "implementation", "test", "review", "documentation", "ci", "consolidation"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** Passos cuja execução futura exigiria escrita (ADR 0003, seção 8). */
export const WRITE_STEP_KINDS = ["implementation", "test", "documentation", "ci"] as const satisfies readonly StepKind[];

export const PREVIEW_ACTIONS = ["read", "write/isolated-workspace"] as const;
export type PreviewAction = (typeof PREVIEW_ACTIONS)[number];

/**
 * Bloqueios exibidos em toda prévia da 5A (ADR 0003, seção 8). Lista fixa: mudar
 * exige nova versão do contrato, para que nenhuma prévia pareça menos bloqueada.
 */
export const PREVIEW_BLOCKED_BY = ["A-M3", "R-01", "R-02", "R-03", "executor-not-implemented", "isolation-disabled"] as const;

export const TASK_CHANGES = ["created", "cancelled"] as const;
export type TaskChange = (typeof TASK_CHANGES)[number];

export const MESSAGE_AUTHORS = ["user", "orchestrator"] as const;
export type MessageAuthor = (typeof MESSAGE_AUTHORS)[number];

// ---------------------------------------------------------------------------
// Limites (ADR 0003, seção 5.4 e 7.7)
// ---------------------------------------------------------------------------

export const MAX_TEXT_CODE_POINTS = 4000;
export const MAX_TEXT_UTF8_BYTES = 16 * 1024;
export const MAX_TEXT_LINES = 200;
export const MAX_TITLE_CODE_POINTS = 120;
/** Até 5 agentes distintos por plano e, como cada agente tem um passo, até 5 passos. */
export const MAX_PLAN_STEPS = 5;
export const MAX_CONVERSATIONS = 50;
export const MAX_MESSAGES_PER_CONVERSATION = 500;
export const CONVERSATION_PAGE_LIMIT = { min: 1, max: 50, default: 20 } as const;
export const MESSAGE_PAGE_LIMIT = { min: 1, max: 100, default: 50 } as const;
export const TASK_PAGE_LIMIT = { min: 1, max: 50, default: 20 } as const;
export const MAX_CURSOR_LENGTH = 256;

const MAX_TERMS = 32;
const MAX_TERM_CODE_POINTS = 64;
const MAX_NOTICES = 16;
const MAX_NOTICE_CODE_POINTS = 300;

// ---------------------------------------------------------------------------
// Identificadores
// ---------------------------------------------------------------------------

/** UUID v4 em minúsculas, como `crypto.randomUUID()` produz. */
const UUID_V4 = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const ID_PATTERNS = {
  conversation: new RegExp(`^conv_${UUID_V4}$`),
  message: new RegExp(`^msg_${UUID_V4}$`),
  task: new RegExp(`^task_${UUID_V4}$`),
  assignment: new RegExp(`^asg_${UUID_V4}$`),
  step: new RegExp(`^step_${UUID_V4}$`),
} as const;
const IDEMPOTENCY_KEY = new RegExp(`^${UUID_V4}$`);
const CURSOR = /^[A-Za-z0-9_-]+$/;
const ENGINE_RULE = /^[a-z][a-z0-9-]{0,63}$/;
/** Ator do orquestrador nos logs e no selo do dashboard; nunca é `agentId` (ADR 0003, seção 5.2). */
export const ORCHESTRATOR_ACTOR = "system:orchestrator";

export type ChatIdKind = keyof typeof ID_PATTERNS;

export function isChatId(kind: ChatIdKind, value: unknown): value is string {
  return typeof value === "string" && ID_PATTERNS[kind].test(value);
}

export function isConversationId(value: unknown): value is string {
  return isChatId("conversation", value);
}

export function isTaskId(value: unknown): value is string {
  return isChatId("task", value);
}

/** `Idempotency-Key`: UUID v4 em minúsculas. */
export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === "string" && IDEMPOTENCY_KEY.test(value);
}

/** Cursor opaco (base64url, até 256 caracteres). A autenticidade é verificada só pelo runtime. */
export function isCursor(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= MAX_CURSOR_LENGTH && CURSOR.test(value);
}

function ensureId(kind: ChatIdKind, value: unknown, where: string): string {
  ensure(isChatId(kind, value), `${where}: identificador inválido`);
  return value;
}

// ---------------------------------------------------------------------------
// Texto
// ---------------------------------------------------------------------------

/** Controles C0 (exceto `\t` e `\n`), DEL e C1. */
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/;
/** Controles bidirecionais de incorporação e isolamento (ataques do tipo "Trojan Source"). */
const BIDI_CONTROL = /[‪-‮⁦-⁩]/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/*
 * Caracteres invisíveis (A7; ADR 0003, seção 5.4, decisões de 2026-12-16). Objetivo: o texto
 * que uma pessoa vê é o texto gravado e interpretado; nada fica escondido nele.
 * Caracteres de formato (Unicode Cf) são recusados, exceto os de uso linguístico legítimo:
 * - U+00AD (hífen condicional); U+200B (ZWSP: tailandês, khmer, laosiano);
 * - U+200C/U+200D (ZWNJ/ZWJ: persa, escritas índicas, emojis compostos);
 * - U+200E/U+200F/U+061C (marcas LRM/RLM/ALM; os controles de incorporação e isolamento
 *   continuam recusados);
 * - marcas de concatenação árabes, siríaca e kaithi (U+0600–U+0605, U+06DD, U+070F, U+0890,
 *   U+0891, U+08E2, U+110BD, U+110CD), que têm glifo visível;
 * - controles de formato de hieróglifos egípcios (U+13430–U+1343F);
 * - U+180E (separador vocálico mongol) só entre letras mongóis;
 * - tags somente nas três bandeiras RGI de subdivisão (Inglaterra, Escócia, País de Gales):
 *   qualquer outra sequência de tags pode carregar texto ASCII escondido ("ASCII smuggling").
 * Limites contra contrabando de bytes: SHY, ALM, ZWSP, ZWNJ, ZWJ, LRM e RLM nunca depois de
 * espaço ou de outro deles; controles egípcios só junto de hieróglifos (até 4 seguidos);
 * seletores de variação U+FE00–U+FE0F só depois de emoji, símbolo (exceto U+2800), ideograma,
 * letra birmanesa ou dígito/#/*
 * (keycap), U+E0100–U+E01EF só depois de ideograma, nunca dois seguidos; seletores mongóis
 * (U+180B–U+180D, U+180F) só depois de letra mongol. Também recusados: todo outro ponto
 * ignorável por padrão, atribuído ou não (U+034F, U+115F, U+1160, U+17B4, U+17B5, U+3164,
 * U+FFA0, U+2065, U+FFF0–U+FFF8, U+E0080–U+E0FFF…),
 * U+2028/U+2029, não caracteres, mais de 16 marcas (Mn, Mc, Me) seguidas e texto sem nenhum
 * caractere visível (U+2800, a cela braile vazia, não conta como visível). Risco residual
 * documentado: ainda cabem poucos bits por caractere visível (um seletor por emoji ou
 * ideograma; ZWSP ou ZWNJ isolados entre letras).
 */
const LEADING_BOM = /^\uFEFF/;
const ALLOWED_FORMAT = /[\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u200B-\u200F\u{110BD}\u{110CD}\u{13430}-\u{1343F}]/u;
const RGI_TAG_FLAG = /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/gu;
const MONGOLIAN_VOWEL_SEPARATOR = /(?<=[\u1820-\u18AA])\u180E(?=[\u1820-\u18AA])/gu;
const FORMAT_CHAR = /\p{Cf}/gu;
/**
 * Todo ponto de código "ignorável por padrão" (exibido invisível, inclusive os ainda não
 * atribuídos, como U+2065, U+FFF0–U+FFF8 e U+E0080–U+E0FFF) é recusado, exceto estes,
 * que ainda passam pelas regras de posição abaixo (bandeiras RGI são retiradas antes).
 */
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/gu;
const ALLOWED_IGNORABLE = /[\u00AD\u061C\u180B-\u180F\u200B-\u200F\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
/**
 * SHY, ALM, ZWSP, ZWNJ, ZWJ, LRM e RLM: nunca no início colados a espaço nem a outro deles
 * (um por caractere visível; impede trens invisíveis como "\u200B\u200C " repetidos).
 */
const FORMAT_AFTER_SPACE_OR_FORMAT = /(?<=[\s\u00AD\u061C\u200B-\u200F])[\u00AD\u061C\u200B-\u200F]/u;
/** Controles de hieróglifos egípcios só depois de hieróglifo ou de outro controle, até 4 seguidos. */
const EGYPTIAN_CONTROL_MISPLACED = /(?<![\u{13000}-\u{1345F}])[\u{13430}-\u{1345F}]|[\u{13430}-\u{1345F}]{5}/u;
const MISPLACED_VARIATION_SELECTOR = /(?<![\p{Extended_Pictographic}\p{S}\p{Ideographic}0-9#*\u1000-\u109F])[\uFE00-\uFE0F]|\u2800[\uFE00-\uFE0F]|(?<!\p{Ideographic})[\u{E0100}-\u{E01EF}]|(?<![\u1820-\u18AA])[\u180B-\u180D\u180F]/u;
const CONSECUTIVE_VARIATION_SELECTORS = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}\u180B-\u180D\u180F]{2}/u;
const LINE_PARAGRAPH_SEPARATOR = /[\u2028\u2029]/;
const NONCHARACTER = /[\uFDD0-\uFDEF\uFFFE\uFFFF\u{1FFFE}\u{1FFFF}\u{2FFFE}\u{2FFFF}\u{3FFFE}\u{3FFFF}\u{4FFFE}\u{4FFFF}\u{5FFFE}\u{5FFFF}\u{6FFFE}\u{6FFFF}\u{7FFFE}\u{7FFFF}\u{8FFFE}\u{8FFFF}\u{9FFFE}\u{9FFFF}\u{AFFFE}\u{AFFFF}\u{BFFFE}\u{BFFFF}\u{CFFFE}\u{CFFFF}\u{DFFFE}\u{DFFFF}\u{EFFFE}\u{EFFFF}\u{FFFFE}\u{FFFFF}\u{10FFFE}\u{10FFFF}]/u;
const COMBINING_RUN = /\p{M}{17}/u;
const VISIBLE = /[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\u2800]/u;

/** Caractere de formato fora da lista permitida (bandeiras RGI e separador mongol válido desconsiderados). */
function hasForbiddenFormat(text: string): boolean {
  const rest = text.replace(RGI_TAG_FLAG, "").replace(MONGOLIAN_VOWEL_SEPARATOR, "");
  for (const match of rest.matchAll(FORMAT_CHAR)) {
    if (!ALLOWED_FORMAT.test(match[0])) return true;
  }
  for (const match of rest.matchAll(DEFAULT_IGNORABLE)) {
    if (!ALLOWED_IGNORABLE.test(match[0])) return true;
  }
  return false;
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const cp = char.codePointAt(0) ?? 0;
    bytes += cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function codePointLength(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

interface TextRules {
  maxCodePoints: number;
  maxLines: number;
}

const MESSAGE_TEXT_RULES: TextRules = { maxCodePoints: MAX_TEXT_CODE_POINTS, maxLines: MAX_TEXT_LINES };
const TITLE_RULES: TextRules = { maxCodePoints: MAX_TITLE_CODE_POINTS, maxLines: 1 };

/**
 * Verifica um texto já em NFC. Não ecoa o valor em mensagens de erro: o texto
 * do usuário nunca vai para erros nem logs.
 */
function checkText(text: unknown, rules: TextRules, where: string): string {
  ensure(typeof text === "string", `${where}: precisa ser texto`);
  ensure(!LONE_SURROGATE.test(text), `${where}: texto com surrogate isolado`);
  ensure(text.normalize("NFC") === text, `${where}: texto precisa estar em NFC`);
  const length = codePointLength(text);
  ensure(length >= 1 && length <= rules.maxCodePoints, `${where}: tamanho fora do limite`);
  ensure(utf8Length(text) <= MAX_TEXT_UTF8_BYTES, `${where}: texto acima de 16 KiB`);
  ensure(text.split("\n").length <= rules.maxLines, `${where}: linhas acima do limite`);
  ensure(!FORBIDDEN_CONTROL.test(text), `${where}: caractere de controle não permitido`);
  ensure(!BIDI_CONTROL.test(text), `${where}: controle bidirecional não permitido`);
  ensure(!hasForbiddenFormat(text), `${where}: caractere invisível não permitido`);
  ensure(!LINE_PARAGRAPH_SEPARATOR.test(text) && !NONCHARACTER.test(text), `${where}: caractere não permitido`);
  ensure(!FORMAT_AFTER_SPACE_OR_FORMAT.test(text) && !EGYPTIAN_CONTROL_MISPLACED.test(text), `${where}: caractere invisível não permitido`);
  ensure(!MISPLACED_VARIATION_SELECTOR.test(text) && !CONSECUTIVE_VARIATION_SELECTORS.test(text) && !COMBINING_RUN.test(text), `${where}: sequência de marcas não permitida`);
  ensure(VISIBLE.test(text), `${where}: texto sem caractere visível`);
  ensure(rules.maxLines > 1 || !/[\n\t]/.test(text), `${where}: quebra de linha não permitida`);
  return text;
}

/**
 * Normaliza (NFC) e valida o texto de uma mensagem recebida. Lança
 * `ContractError` (o runtime responde `400 invalid-body`).
 */
export function normalizeMessageText(value: unknown): string {
  ensure(typeof value === "string", "text: precisa ser texto");
  ensure(!LONE_SURROGATE.test(value), "text: texto com surrogate isolado");
  // Um BOM no início (texto colado de arquivo) é removido; em qualquer outra posição, recusado.
  return checkText(value.replace(LEADING_BOM, "").normalize("NFC"), MESSAGE_TEXT_RULES, "text");
}

/** Normaliza (NFC) e valida o título opcional de uma conversa. */
export function normalizeConversationTitle(value: unknown): string {
  ensure(typeof value === "string", "title: precisa ser texto");
  ensure(!LONE_SURROGATE.test(value), "title: texto com surrogate isolado");
  return checkText(value.replace(LEADING_BOM, "").normalize("NFC"), TITLE_RULES, "title");
}

// ---------------------------------------------------------------------------
// Corpos de requisição
// ---------------------------------------------------------------------------

export interface CreateConversationBody {
  title: string | null;
}

export interface SendMessageBody {
  text: string;
}

/** `POST /api/conversations`: `{}` ou `{ "title": string }`. */
export function parseCreateConversationBody(value: unknown): CreateConversationBody {
  const keys = typeof value === "object" && value !== null && Object.hasOwn(value, "title") ? ["title"] : [];
  const raw = exactKeys(value, keys, "body");
  return { title: keys.length === 0 ? null : normalizeConversationTitle(raw.title) };
}

/** `POST /api/conversations/{cid}/messages`: `{ "text": string }`. */
export function parseSendMessageBody(value: unknown): SendMessageBody {
  const raw = exactKeys(value, ["text"], "body");
  return { text: normalizeMessageText(raw.text) };
}

/** `POST /api/conversations/{cid}/tasks/{tid}/cancel`: exatamente `{}`. */
export function parseCancelTaskBody(value: unknown): Record<string, never> {
  exactKeys(value, [], "body");
  return {};
}

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export interface ConversationDto {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  id: string;
  title: string | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  lastTaskId: string | null;
}

export interface MessageDto {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  id: string;
  conversationId: string;
  seq: number;
  author: MessageAuthor;
  text: string;
  createdAt: string;
  taskId: string | null;
}

export interface SendMessageResultDto {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  userMessage: MessageDto;
  reply: MessageDto;
  taskId: string | null;
  outcome: Outcome;
  reason: OutcomeReason | null;
}

export interface TaskDto {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  id: string;
  conversationId: string;
  state: TaskState;
  version: number;
  createdAt: string;
  endedAt: string | null;
  stepCount: number;
  agentIds: string[];
}

export interface IntentMatchDto {
  intent: IntentId;
  mode: IntentMode;
  score: number;
  primary: boolean;
  matchedTerms: string[];
}

export interface ConstraintDto {
  kind: ConstraintKind;
  sourceTerms: string[];
}

export interface ExclusionDto {
  intent: IntentId | "publish";
  agentId: string | null;
  sourceTerms: string[];
  overriddenBy: "mandatory-review" | null;
}

export interface PermissionPreviewDto {
  previewOnly: true;
  executable: false;
  action: PreviewAction;
  engineRule: string | null;
  blockedBy: string[];
}

export interface PlanStepDto {
  id: string;
  taskId: string;
  order: number;
  phase: 1 | 2 | 3 | 4 | 5 | 6;
  agentId: string;
  role: StepRole;
  kind: StepKind;
  dependsOn: string[];
  justification: { intents: IntentId[]; matchedTerms: string[]; responsibilityIndex: number };
  permissionPreview: PermissionPreviewDto;
  assignmentState: AssignmentState;
}

export interface PlanDto {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  taskId: string;
  conversationId: string;
  rulesVersion: number;
  mode: PlanMode;
  intents: IntentMatchDto[];
  constraints: ConstraintDto[];
  excluded: ExclusionDto[];
  steps: PlanStepDto[];
  notices: string[];
}

export interface PageDto<T> {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  items: T[];
  nextCursor: string | null;
}

export type ConversationPageDto = PageDto<ConversationDto>;
export type MessagePageDto = PageDto<MessageDto>;
export type TaskPageDto = PageDto<TaskDto>;

export interface ChatMessageEventDto {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  conversationId: string;
  message: MessageDto;
}

export interface TaskUpdatedEventDto {
  schemaVersion: typeof CHAT_SCHEMA_VERSION;
  conversationId: string;
  change: TaskChange;
  task: TaskDto;
}

// ---------------------------------------------------------------------------
// Auxiliares de validação
// ---------------------------------------------------------------------------

function ensureSchema(value: unknown, where: string): void {
  ensure(value === CHAT_SCHEMA_VERSION, `${where}.schemaVersion não suportada`);
}

function ensureTimestamp(value: unknown, where: string): string {
  ensure(isUtcTimestamp(value), `${where}: timestamp inválido`);
  return value;
}

function ensurePositive(value: unknown, where: string): number {
  ensure(typeof value === "number" && Number.isSafeInteger(value) && value >= 1, `${where}: precisa ser inteiro positivo`);
  return value;
}

function ensureNullable<T>(value: unknown, parse: (inner: unknown) => T): T | null {
  return value === null ? null : parse(value);
}

function ensureArray(value: unknown, max: number, where: string): unknown[] {
  ensure(Array.isArray(value), `${where}: precisa ser lista`);
  ensure(value.length <= max, `${where}: itens acima do limite`);
  return value;
}

/** Termos normalizados exibidos ao usuário: texto curto, sem controles, sem repetição. */
function ensureTerms(value: unknown, where: string, options: { min?: number } = {}): string[] {
  const items = ensureArray(value, MAX_TERMS, where);
  ensure(items.length >= (options.min ?? 0), `${where}: itens abaixo do mínimo`);
  const terms = items.map((item, index) => checkText(item, { maxCodePoints: MAX_TERM_CODE_POINTS, maxLines: 1 }, `${where}[${index}]`));
  ensure(new Set(terms).size === terms.length, `${where}: termo repetido`);
  return terms;
}

function ensureKnownAgent(value: unknown, knownAgentIds: readonly string[], where: string): string {
  ensure(typeof value === "string" && value !== ORCHESTRATOR_ACTOR && knownAgentIds.includes(value), `${where}: agente desconhecido`);
  return value;
}


// ---------------------------------------------------------------------------
// Parsers de DTO
// ---------------------------------------------------------------------------

export function parseConversationDto(value: unknown, where = "conversation"): ConversationDto {
  const raw = exactKeys(value, ["schemaVersion", "id", "title", "createdAt", "updatedAt", "messageCount", "lastTaskId"], where);
  ensureSchema(raw.schemaVersion, where);
  const createdAt = ensureTimestamp(raw.createdAt, `${where}.createdAt`);
  const updatedAt = ensureTimestamp(raw.updatedAt, `${where}.updatedAt`);
  ensure(createdAt <= updatedAt, `${where}: updatedAt anterior a createdAt`);
  const messageCount = ensureCount(raw.messageCount, `${where}.messageCount`);
  ensure(messageCount <= MAX_MESSAGES_PER_CONVERSATION, `${where}.messageCount acima do limite`);
  return {
    schemaVersion: CHAT_SCHEMA_VERSION,
    id: ensureId("conversation", raw.id, `${where}.id`),
    title: ensureNullable(raw.title, (title) => checkText(title, TITLE_RULES, `${where}.title`)),
    createdAt,
    updatedAt,
    messageCount,
    lastTaskId: ensureNullable(raw.lastTaskId, (id) => ensureId("task", id, `${where}.lastTaskId`)),
  };
}

export function parseMessageDto(value: unknown, where = "message"): MessageDto {
  const raw = exactKeys(value, ["schemaVersion", "id", "conversationId", "seq", "author", "text", "createdAt", "taskId"], where);
  ensureSchema(raw.schemaVersion, where);
  const seq = ensurePositive(raw.seq, `${where}.seq`);
  ensure(seq <= MAX_MESSAGES_PER_CONVERSATION, `${where}.seq acima do limite`);
  return {
    schemaVersion: CHAT_SCHEMA_VERSION,
    id: ensureId("message", raw.id, `${where}.id`),
    conversationId: ensureId("conversation", raw.conversationId, `${where}.conversationId`),
    seq,
    author: ensureOneOf(raw.author, MESSAGE_AUTHORS, `${where}.author`),
    text: checkText(raw.text, MESSAGE_TEXT_RULES, `${where}.text`),
    createdAt: ensureTimestamp(raw.createdAt, `${where}.createdAt`),
    taskId: ensureNullable(raw.taskId, (id) => ensureId("task", id, `${where}.taskId`)),
  };
}

/**
 * Regras (ADR 0003, seção 5.2): `reason` é `null` se e somente se `outcome = "plan"`;
 * `taskId` é não nulo se e somente se `outcome = "plan"`, e então igual ao das duas
 * mensagens; nos demais casos os três são `null`. `forbidden` só com `publish-forbidden`.
 */
export function parseSendMessageResult(value: unknown): SendMessageResultDto {
  const raw = exactKeys(value, ["schemaVersion", "userMessage", "reply", "taskId", "outcome", "reason"], "result");
  ensureSchema(raw.schemaVersion, "result");
  const userMessage = parseMessageDto(raw.userMessage, "result.userMessage");
  const reply = parseMessageDto(raw.reply, "result.reply");
  const outcome = ensureOneOf(raw.outcome, OUTCOMES, "result.outcome");
  const reason = ensureNullable(raw.reason, (r) => ensureOneOf(r, OUTCOME_REASONS, "result.reason"));
  const taskId = ensureNullable(raw.taskId, (id) => ensureId("task", id, "result.taskId"));

  ensure(userMessage.author === "user", "result.userMessage: autor precisa ser user");
  ensure(reply.author === "orchestrator", "result.reply: autor precisa ser orchestrator");
  ensure(userMessage.conversationId === reply.conversationId, "result: mensagens de conversas diferentes");
  ensure(reply.seq === userMessage.seq + 1, "result: resposta fora de sequência");
  if (outcome === "plan") {
    ensure(reason === null, "result: plano não tem motivo");
    ensure(taskId !== null && userMessage.taskId === taskId && reply.taskId === taskId, "result: taskId divergente");
  } else {
    ensure(reason !== null, "result: motivo obrigatório");
    ensure((outcome === "forbidden") === (reason === "publish-forbidden"), "result: motivo incompatível com o resultado");
    ensure(taskId === null && userMessage.taskId === null && reply.taskId === null, "result: tarefa sem plano");
  }
  return { schemaVersion: CHAT_SCHEMA_VERSION, userMessage, reply, taskId, outcome, reason };
}

export function parseTaskDto(value: unknown, knownAgentIds: readonly string[], where = "task"): TaskDto {
  const raw = exactKeys(value, ["schemaVersion", "id", "conversationId", "state", "version", "createdAt", "endedAt", "stepCount", "agentIds"], where);
  ensureSchema(raw.schemaVersion, where);
  const state = ensureOneOf(raw.state, TASK_STATES, `${where}.state`);
  const createdAt = ensureTimestamp(raw.createdAt, `${where}.createdAt`);
  const endedAt = ensureNullable(raw.endedAt, (at) => ensureTimestamp(at, `${where}.endedAt`));
  const terminal = (TERMINAL_TASK_STATES as readonly string[]).includes(state);
  ensure(terminal === (endedAt !== null), `${where}: endedAt só em estado terminal`);
  ensure(endedAt === null || createdAt <= endedAt, `${where}: endedAt anterior a createdAt`);
  const stepCount = ensurePositive(raw.stepCount, `${where}.stepCount`);
  ensure(stepCount <= MAX_PLAN_STEPS, `${where}.stepCount acima do limite`);
  const agentIds = ensureArray(raw.agentIds, MAX_PLAN_STEPS, `${where}.agentIds`).map((id, index) =>
    ensureKnownAgent(id, knownAgentIds, `${where}.agentIds[${index}]`),
  );
  ensure(new Set(agentIds).size === agentIds.length, `${where}.agentIds: agente repetido`);
  ensure(agentIds.length === stepCount, `${where}: um passo por agente`);
  return {
    schemaVersion: CHAT_SCHEMA_VERSION,
    id: ensureId("task", raw.id, `${where}.id`),
    conversationId: ensureId("conversation", raw.conversationId, `${where}.conversationId`),
    state,
    version: ensurePositive(raw.version, `${where}.version`),
    createdAt,
    endedAt,
    stepCount,
    agentIds,
  };
}

function parseIntentMatch(value: unknown, where: string): IntentMatchDto {
  const raw = exactKeys(value, ["intent", "mode", "score", "primary", "matchedTerms"], where);
  const score = ensureCount(raw.score, `${where}.score`);
  ensure(score >= 2 && score <= 1000, `${where}.score: só intenções aceitas (pontuação ≥ 2)`);
  ensure(typeof raw.primary === "boolean", `${where}.primary precisa ser booleano`);
  return {
    intent: ensureOneOf(raw.intent, INTENT_IDS, `${where}.intent`),
    mode: ensureOneOf(raw.mode, INTENT_MODES, `${where}.mode`),
    score,
    primary: raw.primary,
    matchedTerms: ensureTerms(raw.matchedTerms, `${where}.matchedTerms`, { min: 1 }),
  };
}

function parseConstraint(value: unknown, where: string): ConstraintDto {
  const raw = exactKeys(value, ["kind", "sourceTerms"], where);
  return {
    kind: ensureOneOf(raw.kind, CONSTRAINT_KINDS, `${where}.kind`),
    sourceTerms: ensureTerms(raw.sourceTerms, `${where}.sourceTerms`),
  };
}

function parseExclusion(value: unknown, knownAgentIds: readonly string[], where: string): ExclusionDto {
  const raw = exactKeys(value, ["intent", "agentId", "sourceTerms", "overriddenBy"], where);
  return {
    intent: ensureOneOf(raw.intent, [...INTENT_IDS, "publish"] as const, `${where}.intent`),
    agentId: ensureNullable(raw.agentId, (id) => ensureKnownAgent(id, knownAgentIds, `${where}.agentId`)),
    sourceTerms: ensureTerms(raw.sourceTerms, `${where}.sourceTerms`, { min: 1 }),
    overriddenBy: ensureNullable(raw.overriddenBy, (o) => ensureOneOf(o, ["mandatory-review"] as const, `${where}.overriddenBy`)),
  };
}

function parsePermissionPreview(value: unknown, kind: StepKind, where: string): PermissionPreviewDto {
  const raw = exactKeys(value, ["previewOnly", "executable", "action", "engineRule", "blockedBy"], where);
  ensure(raw.previewOnly === true, `${where}.previewOnly precisa ser true`);
  ensure(raw.executable === false, `${where}.executable precisa ser false`);
  const action = ensureOneOf(raw.action, PREVIEW_ACTIONS, `${where}.action`);
  const writes = (WRITE_STEP_KINDS as readonly string[]).includes(kind);
  ensure(writes === (action === "write/isolated-workspace"), `${where}.action incompatível com o tipo do passo`);
  // Leitura: o Permission Engine não é consultado (engineRule null). Escrita: regra real do motor.
  const engineRule = ensureNullable(raw.engineRule, (rule) => {
    ensure(typeof rule === "string" && ENGINE_RULE.test(rule), `${where}.engineRule inválida`);
    return rule;
  });
  ensure(writes === (engineRule !== null), `${where}.engineRule: obrigatória só na escrita`);
  const blockedBy = ensureArray(raw.blockedBy, PREVIEW_BLOCKED_BY.length, `${where}.blockedBy`);
  ensure(
    blockedBy.length === PREVIEW_BLOCKED_BY.length && blockedBy.every((item, index) => item === PREVIEW_BLOCKED_BY[index]),
    `${where}.blockedBy diferente da lista fixa da 5A`,
  );
  return { previewOnly: true, executable: false, action, engineRule, blockedBy: [...PREVIEW_BLOCKED_BY] };
}

const PHASES = [1, 2, 3, 4, 5, 6] as const;

function parsePlanStep(value: unknown, knownAgentIds: readonly string[], where: string): PlanStepDto {
  const raw = exactKeys(
    value,
    ["id", "taskId", "order", "phase", "agentId", "role", "kind", "dependsOn", "justification", "permissionPreview", "assignmentState"],
    where,
  );
  ensure(typeof raw.phase === "number" && (PHASES as readonly number[]).includes(raw.phase), `${where}.phase inválida`);
  const kind = ensureOneOf(raw.kind, STEP_KINDS, `${where}.kind`);
  const role = ensureOneOf(raw.role, STEP_ROLES, `${where}.role`);
  ensure(role !== "consolidation" || kind === "consolidation", `${where}: consolidação precisa ser do tipo consolidation`);
  const dependsOn = ensureArray(raw.dependsOn, MAX_PLAN_STEPS, `${where}.dependsOn`).map((id, index) => ensureId("step", id, `${where}.dependsOn[${index}]`));
  ensure(new Set(dependsOn).size === dependsOn.length, `${where}.dependsOn: dependência repetida`);
  const justification = exactKeys(raw.justification, ["intents", "matchedTerms", "responsibilityIndex"], `${where}.justification`);
  const intents = ensureArray(justification.intents, INTENT_IDS.length, `${where}.justification.intents`).map((intent, index) =>
    ensureOneOf(intent, INTENT_IDS, `${where}.justification.intents[${index}]`),
  );
  ensure(intents.length >= 1 && new Set(intents).size === intents.length, `${where}.justification.intents inválidas`);
  const responsibilityIndex = ensureCount(justification.responsibilityIndex, `${where}.justification.responsibilityIndex`);
  ensure(responsibilityIndex < 32, `${where}.justification.responsibilityIndex acima do limite`);
  return {
    id: ensureId("step", raw.id, `${where}.id`),
    taskId: ensureId("task", raw.taskId, `${where}.taskId`),
    order: ensurePositive(raw.order, `${where}.order`),
    phase: raw.phase as PlanStepDto["phase"],
    agentId: ensureKnownAgent(raw.agentId, knownAgentIds, `${where}.agentId`),
    role,
    kind,
    dependsOn,
    justification: { intents, matchedTerms: ensureTerms(justification.matchedTerms, `${where}.justification.matchedTerms`), responsibilityIndex },
    permissionPreview: parsePermissionPreview(raw.permissionPreview, kind, `${where}.permissionPreview`),
    assignmentState: ensureOneOf(raw.assignmentState, ASSIGNMENT_STATES, `${where}.assignmentState`),
  };
}

/**
 * Invariantes do plano (ADR 0003, seções 5.2, 7.6 e 7.7): 1 a 5 passos, um por
 * agente; `order` 1..N na ordem da lista; fases não decrescentes; dependências só
 * para passos de fase anterior (DAG); IDs de passo e de subtarefa únicos e
 * diferentes da tarefa raiz; exatamente uma intenção principal e um passo
 * `primary`; plano `analysis` com a restrição `read-only` e sem passo de escrita.
 */
export function parsePlanDto(value: unknown, knownAgentIds: readonly string[]): PlanDto {
  const raw = exactKeys(value, ["schemaVersion", "taskId", "conversationId", "rulesVersion", "mode", "intents", "constraints", "excluded", "steps", "notices"], "plan");
  ensureSchema(raw.schemaVersion, "plan");
  const taskId = ensureId("task", raw.taskId, "plan.taskId");
  const mode = ensureOneOf(raw.mode, PLAN_MODES, "plan.mode");

  const intents = ensureArray(raw.intents, INTENT_IDS.length, "plan.intents").map((item, index) => parseIntentMatch(item, `plan.intents[${index}]`));
  ensure(intents.length >= 1, "plan.intents: ao menos uma intenção");
  ensure(new Set(intents.map((i) => i.intent)).size === intents.length, "plan.intents: intenção repetida");
  ensure(intents.filter((i) => i.primary).length === 1, "plan.intents: exatamente uma principal");
  ensure((mode === "change") === intents.some((i) => i.mode === "change"), "plan.mode incompatível com as intenções");

  const constraints = ensureArray(raw.constraints, CONSTRAINT_KINDS.length, "plan.constraints").map((item, index) => parseConstraint(item, `plan.constraints[${index}]`));
  ensure(new Set(constraints.map((c) => c.kind)).size === constraints.length, "plan.constraints: restrição repetida");
  ensure(mode === "change" || constraints.some((c) => c.kind === "read-only"), "plan: modo analysis exige read-only");

  const excluded = ensureArray(raw.excluded, INTENT_IDS.length + 1, "plan.excluded").map((item, index) => parseExclusion(item, knownAgentIds, `plan.excluded[${index}]`));

  const steps = ensureArray(raw.steps, MAX_PLAN_STEPS, "plan.steps").map((item, index) => parsePlanStep(item, knownAgentIds, `plan.steps[${index}]`));
  ensure(steps.length >= 1, "plan.steps: ao menos um passo");
  const phaseById = new Map<string, number>();
  const ids = new Set<string>([taskId]);
  steps.forEach((step, index) => {
    ensure(step.order === index + 1, `plan.steps[${index}].order fora de sequência`);
    ensure(index === 0 || steps[index - 1]!.phase <= step.phase, `plan.steps[${index}].phase fora de ordem`);
    for (const dep of step.dependsOn) {
      const depPhase = phaseById.get(dep);
      ensure(depPhase !== undefined && depPhase < step.phase, `plan.steps[${index}].dependsOn precisa apontar para fase anterior`);
    }
    ensure(!ids.has(step.id) && !ids.has(step.taskId) && step.id !== step.taskId, `plan.steps[${index}]: identificador repetido`);
    ids.add(step.id);
    ids.add(step.taskId);
    phaseById.set(step.id, step.phase);
    ensure(mode === "change" || !(WRITE_STEP_KINDS as readonly string[]).includes(step.kind), `plan.steps[${index}]: passo de escrita em plano analysis`);
  });
  ensure(new Set(steps.map((s) => s.agentId)).size === steps.length, "plan.steps: um passo por agente");
  ensure(steps.filter((s) => s.role === "primary").length === 1, "plan.steps: exatamente um passo principal");

  const notices = ensureArray(raw.notices, MAX_NOTICES, "plan.notices").map((notice, index) =>
    checkText(notice, { maxCodePoints: MAX_NOTICE_CODE_POINTS, maxLines: 1 }, `plan.notices[${index}]`),
  );

  return {
    schemaVersion: CHAT_SCHEMA_VERSION,
    taskId,
    conversationId: ensureId("conversation", raw.conversationId, "plan.conversationId"),
    rulesVersion: ensurePositive(raw.rulesVersion, "plan.rulesVersion"),
    mode,
    intents,
    constraints,
    excluded,
    steps,
    notices,
  };
}

function parsePage<T>(value: unknown, max: number, parseItem: (item: unknown, where: string) => T, where: string): PageDto<T> {
  const raw = exactKeys(value, ["schemaVersion", "items", "nextCursor"], where);
  ensureSchema(raw.schemaVersion, where);
  const items = ensureArray(raw.items, max, `${where}.items`).map((item, index) => parseItem(item, `${where}.items[${index}]`));
  const nextCursor = ensureNullable(raw.nextCursor, (cursor) => {
    ensure(isCursor(cursor), `${where}.nextCursor inválido`);
    return cursor;
  });
  return { schemaVersion: CHAT_SCHEMA_VERSION, items, nextCursor };
}

/** Mais recente primeiro (`createdAt` decrescente, desempate por `id`), IDs únicos. */
function ensureNewestFirst(items: readonly { id: string; createdAt: string }[], where: string): void {
  for (let i = 1; i < items.length; i += 1) {
    const prev = items[i - 1]!;
    const cur = items[i]!;
    ensure(prev.createdAt > cur.createdAt || (prev.createdAt === cur.createdAt && prev.id > cur.id), `${where}: ordem inválida`);
  }
}

export function parseConversationPage(value: unknown): ConversationPageDto {
  const page = parsePage(value, CONVERSATION_PAGE_LIMIT.max, parseConversationDto, "conversations");
  ensureNewestFirst(page.items, "conversations");
  return page;
}

/** Crescente por `seq`, todas da mesma conversa. */
export function parseMessagePage(value: unknown): MessagePageDto {
  const page = parsePage(value, MESSAGE_PAGE_LIMIT.max, parseMessageDto, "messages");
  page.items.forEach((item, index) => {
    if (index === 0) return;
    const prev = page.items[index - 1]!;
    ensure(item.conversationId === prev.conversationId, "messages: mensagens de conversas diferentes");
    ensure(item.seq > prev.seq, "messages: ordem inválida");
  });
  return page;
}

export function parseTaskPage(value: unknown, knownAgentIds: readonly string[]): TaskPageDto {
  const page = parsePage(value, TASK_PAGE_LIMIT.max, (item, where) => parseTaskDto(item, knownAgentIds, where), "tasks");
  ensureNewestFirst(page.items, "tasks");
  return page;
}

// ---------------------------------------------------------------------------
// Eventos SSE (`chat.message`, `task.updated`)
// ---------------------------------------------------------------------------

export function parseChatMessageEvent(value: unknown): ChatMessageEventDto {
  const raw = exactKeys(value, ["schemaVersion", "conversationId", "message"], "chat.message");
  ensureSchema(raw.schemaVersion, "chat.message");
  const conversationId = ensureId("conversation", raw.conversationId, "chat.message.conversationId");
  const message = parseMessageDto(raw.message, "chat.message.message");
  ensure(message.conversationId === conversationId, "chat.message: conversationId divergente");
  return { schemaVersion: CHAT_SCHEMA_VERSION, conversationId, message };
}

/** `created` só com tarefa `planned`; `cancelled` só com tarefa `cancelled`. */
export function parseTaskUpdatedEvent(value: unknown, knownAgentIds: readonly string[]): TaskUpdatedEventDto {
  const raw = exactKeys(value, ["schemaVersion", "conversationId", "change", "task"], "task.updated");
  ensureSchema(raw.schemaVersion, "task.updated");
  const conversationId = ensureId("conversation", raw.conversationId, "task.updated.conversationId");
  const change = ensureOneOf(raw.change, TASK_CHANGES, "task.updated.change");
  const task = parseTaskDto(raw.task, knownAgentIds, "task.updated.task");
  ensure(task.conversationId === conversationId, "task.updated: conversationId divergente");
  ensure(task.state === (change === "created" ? "planned" : "cancelled"), "task.updated: estado incompatível com a mudança");
  return { schemaVersion: CHAT_SCHEMA_VERSION, conversationId, change, task };
}
