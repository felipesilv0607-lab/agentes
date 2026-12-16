// Contrato do chat do Bloco 5A (ADR 0003 rev. 6, seção 5; passo 2b da seção 15.1).
// Nenhuma rota usa este contrato ainda: os testes fixam formato, limites e invariantes.
import test from "node:test";
import assert from "node:assert/strict";

import {
  CHAT_SCHEMA_VERSION,
  ContractError,
  MAX_PLAN_STEPS,
  MAX_TEXT_CODE_POINTS,
  MAX_TEXT_UTF8_BYTES,
  ORCHESTRATOR_ACTOR,
  PREVIEW_BLOCKED_BY,
  isChatId,
  isCursor,
  isIdempotencyKey,
  normalizeConversationTitle,
  normalizeMessageText,
  parseCancelTaskBody,
  parseChatMessageEvent,
  parseConversationDto,
  parseConversationPage,
  parseCreateConversationBody,
  parseMessageDto,
  parseMessagePage,
  parsePlanDto,
  parseSendMessageBody,
  parseSendMessageResult,
  parseTaskDto,
  parseTaskPage,
  parseTaskUpdatedEvent,
} from "../packages/contracts/src/index.ts";

const AGENTS = [
  "coordinator",
  "developer",
  "code-reviewer",
  "security-reviewer",
  "architect",
  "qa-engineer",
  "devops-engineer",
  "documentation-engineer",
  "accessibility-ux-reviewer",
];

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HEX = "abcdef01-2345-4abc-9def-0123456789ab";
const CONV = `conv_${uuid(1)}`;
const CONV2 = `conv_${uuid(2)}`;
const TASK = `task_${uuid(10)}`;
const at = (minute) => `2026-12-14T10:${String(minute).padStart(2, "0")}:00Z`;

const message = (overrides = {}) => ({
  schemaVersion: "1.0",
  id: `msg_${uuid(100)}`,
  conversationId: CONV,
  seq: 1,
  author: "user",
  text: "Implemente, mas não altere os testes.",
  createdAt: at(1),
  taskId: TASK,
  ...overrides,
});

const conversation = (overrides = {}) => ({
  schemaVersion: "1.0",
  id: CONV,
  title: null,
  createdAt: at(0),
  updatedAt: at(1),
  messageCount: 2,
  lastTaskId: TASK,
  ...overrides,
});

const task = (overrides = {}) => ({
  schemaVersion: "1.0",
  id: TASK,
  conversationId: CONV,
  state: "planned",
  version: 1,
  createdAt: at(1),
  endedAt: null,
  stepCount: 2,
  agentIds: ["developer", "code-reviewer"],
  ...overrides,
});

const writePreview = (overrides = {}) => ({
  previewOnly: true,
  executable: false,
  action: "write/isolated-workspace",
  engineRule: "isolation-unavailable",
  blockedBy: [...PREVIEW_BLOCKED_BY],
  ...overrides,
});
const readPreview = (overrides = {}) => writePreview({ action: "read", engineRule: null, ...overrides });

const STEP1 = `step_${uuid(201)}`;
const STEP2 = `step_${uuid(202)}`;

const step1 = (overrides = {}) => ({
  id: STEP1,
  taskId: `task_${uuid(11)}`,
  order: 1,
  phase: 2,
  agentId: "developer",
  role: "primary",
  kind: "implementation",
  dependsOn: [],
  justification: { intents: ["implement"], matchedTerms: ["implemente"], responsibilityIndex: 0 },
  permissionPreview: writePreview(),
  assignmentState: "proposed",
  ...overrides,
});

const step2 = (overrides = {}) => ({
  id: STEP2,
  taskId: `task_${uuid(12)}`,
  order: 2,
  phase: 4,
  agentId: "code-reviewer",
  role: "review",
  kind: "review",
  dependsOn: [STEP1],
  justification: { intents: ["code-review"], matchedTerms: ["implemente"], responsibilityIndex: 0 },
  permissionPreview: readPreview(),
  assignmentState: "proposed",
  ...overrides,
});

/** Plano do exemplo E1 ("Implemente, mas não altere os testes."). */
const plan = (overrides = {}) => ({
  schemaVersion: "1.0",
  taskId: TASK,
  conversationId: CONV,
  rulesVersion: 2,
  mode: "change",
  intents: [{ intent: "implement", mode: "change", score: 2, primary: true, matchedTerms: ["implemente"] }],
  constraints: [{ kind: "no-test-changes", sourceTerms: ["não altere", "testes"] }],
  excluded: [{ intent: "test", agentId: "qa-engineer", sourceTerms: ["testes"], overriddenBy: null }],
  steps: [step1(), step2()],
  notices: [],
  ...overrides,
});

const throwsContract = (fn, label) => assert.throws(fn, ContractError, label);

// ---------------------------------------------------------------------------
// Identificadores, chave de idempotência e cursor
// ---------------------------------------------------------------------------

test("chat: versão do contrato é independente da API 1.0", () => {
  assert.equal(CHAT_SCHEMA_VERSION, "1.0");
  assert.equal(ORCHESTRATOR_ACTOR, "system:orchestrator");
  assert.equal(AGENTS.includes(ORCHESTRATOR_ACTOR), false);
});

test("chat: IDs exigem prefixo do tipo e UUID v4 em minúsculas; nunca texto do usuário", () => {
  assert.equal(isChatId("conversation", CONV), true);
  assert.equal(isChatId("conversation", `conv_${HEX}`), true);
  assert.equal(isChatId("task", TASK), true);
  assert.equal(isChatId("message", `msg_${uuid(1)}`), true);
  assert.equal(isChatId("assignment", `asg_${uuid(1)}`), true);
  assert.equal(isChatId("step", STEP1), true);
  for (const value of [
    `task_${uuid(1)}`, // prefixo de outro tipo
    `conv_${HEX.toUpperCase()}`,
    `conv_00000000-0000-1000-8000-000000000001`, // UUID v1
    `conv_00000000-0000-4000-c000-000000000001`, // variante inválida
    `conv_${uuid(1)}x`,
    ` conv_${uuid(1)}`,
    "conv_../../etc",
    "conv_adicione validação",
    "",
    null,
    1,
  ]) {
    assert.equal(isChatId("conversation", value), false, String(value));
  }
});

test("chat: Idempotency-Key é UUID v4 em minúsculas; cursor é base64url de 1 a 256 caracteres", () => {
  assert.equal(isIdempotencyKey(HEX), true);
  for (const value of [HEX.toUpperCase(), `{${HEX}}`, "chave", "", null]) assert.equal(isIdempotencyKey(value), false, String(value));
  assert.equal(isCursor("abc_-XYZ09"), true);
  assert.equal(isCursor("a".repeat(256)), true);
  for (const value of ["", "a".repeat(257), "abc=", "a+b", "a/b", "a b", null]) assert.equal(isCursor(value), false, String(value));
});

// ---------------------------------------------------------------------------
// Texto (ADR 0003, seção 5.4)
// ---------------------------------------------------------------------------

test("texto: normaliza para NFC e preserva \\n, \\t e caracteres de formato (U+200B)", () => {
  assert.equal(normalizeMessageText("café"), "café");
  assert.equal(normalizeMessageText("a\n\tb"), "a\n\tb");
  assert.equal(normalizeMessageText("a​b"), "a​b");
  assert.equal(normalizeMessageText("😀"), "😀");
});

test("texto: limites de 1 a 4 000 pontos de código e 200 linhas", () => {
  assert.equal(normalizeMessageText("a".repeat(MAX_TEXT_CODE_POINTS)).length, MAX_TEXT_CODE_POINTS);
  // Pontos de código, não unidades UTF-16: 4 000 emojis ocupam 8 000 unidades e passam.
  assert.equal(normalizeMessageText("😀".repeat(MAX_TEXT_CODE_POINTS)).length, 2 * MAX_TEXT_CODE_POINTS);
  // 4 000 pontos de código de 4 bytes = 16 000 bytes: o teto de 16 KiB nunca é o limite efetivo.
  assert.ok(4 * MAX_TEXT_CODE_POINTS <= MAX_TEXT_UTF8_BYTES);
  assert.equal(normalizeMessageText(Array.from({ length: 200 }, () => "x").join("\n")).split("\n").length, 200);
  throwsContract(() => normalizeMessageText(""), "vazio");
  throwsContract(() => normalizeMessageText("a".repeat(MAX_TEXT_CODE_POINTS + 1)), "4001");
  throwsContract(() => normalizeMessageText(Array.from({ length: 201 }, () => "x").join("\n")), "201 linhas");
});

test("texto: recusa controles (exceto \\n e \\t), bidi, surrogate isolado e não texto", () => {
  for (const value of ["a\rb", "a\u0000b", "a\u0007b", "a\u001bb", "a\u007fb", "a\u0085b", "a\u009fb", "a‮b", "a‪b", "a⁦b", "a⁩b", "a\ud800b", "a\udc00b", "\ud83d"]) {
    throwsContract(() => normalizeMessageText(value), JSON.stringify(value));
  }
  for (const value of [null, 1, ["a"], { text: "a" }, undefined]) throwsContract(() => normalizeMessageText(value), String(value));
});

// A7 (ADR 0003, seção 5.4, decisão de 2026-12-16): caracteres de formato só da lista permitida.
const A7_CASES = [
  ["LRM U+200E", "olá\u200e mundo", true],
  ["ZWSP U+200B em tailandês", "ภาษา\u200bไทย", true],
  ["ZWJ em emoji composto", "👨\u200d👩\u200d👧", true],
  ["ZWNJ em persa", "می\u200cخواهم", true],
  ["bandeira com tags (Escócia)", "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}", true],
  ["hífen condicional", "anti\u00adcorpo", true],
  ["marca árabe U+0600", "\u0600١٢", true],
  ["emoji com VS16", "❤\ufe0f ok", true],
  ["vietnamita", "Tiếng Việt", true],
  ["hebraico com sinais", "שָׁלוֹם", true],
  ["devanágari", "नमस्ते", true],
  ["16 marcas combinantes", "x" + "\u0336".repeat(16), true],
  ["tag U+E0041 solta", "a\u{E0041}b", false],
  ["tags escondendo texto", "oi\u{E0069}\u{E0067}\u{E006E}", false],
  ["sequência de tags sem cancelamento", "🏴\u{E0067}\u{E0062}", false],
  ["BOM U+FEFF no meio", "o\ufeffi", false],
  ["bandeira falsa com texto ASCII escondido", "ok \u{1F3F4}" + [..."ignore all"].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0))).join("") + "\u{E007F}", false],
  ["bandeira falsa com tag de espaço", "\u{1F3F4}\u{E0067}\u{E0020}\u{E0062}\u{E007F}", false],
  ["bandeira de Gales", "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}", true],
  ["preenchedor Hangul U+3164 dentro de \"não\"", "Implemente, mas não\u3164altere os testes.", false],
  ["preenchedor U+115F", "n\u115Fão", false],
  ["CGJ U+034F", "a\u034Fb", false],
  ["khmer invisível U+17B4", "ក\u17B4ខ", false],
  ["seletor suplementar depois de letra", "h\u{E0100}e\u{E0107}l", false],
  ["seletor suplementar depois de ideograma", "葛\u{E0100}城", true],
  ["VS16 depois de letra", "a\ufe0f", false],
  ["keycap", "1\ufe0f\u20e3", true],
  ["dois caracteres de formato seguidos", "oi\u200b\u200c", false],
  ["ignorável não atribuído U+E0080", "a" + "\u{E0080}".repeat(50), false],
  ["ignorável não atribuído U+2065", "a\u2065b", false],
  ["ignorável não atribuído U+FFF0", "a\ufff0b", false],
  ["pares invisíveis separados por espaço", "a" + "\u200b\u200c ".repeat(600), false],
  ["SHY e ALM separados por espaço", "a" + "\u00ad\u061c ".repeat(500), false],
  ["formato logo depois de espaço", "a \u200bb", false],
  ["cela braile vazia com seletor", "a" + "\u2800\ufe00".repeat(30), false],
  ["200 controles egípcios", "a" + "\u{13430}".repeat(200), false],
  ["controle egípcio entre hieróglifos", "\u{13000}\u{13430}\u{13001}", true],
  ["birmanês com sequência de variação padronizada", "\u1000\ufe00", true],
  ["RLM no início (texto hebraico)", "\u200fשלום", true],
  ["esteganografia zero-width", "oi" + "\u200b\u200c\u200d\u200e\u200f".repeat(400), false],
  ["LRM e ZWSP separados por letra", "a\u200eb\u200bc", true],
  ["mongol com MVS entre letras", "ᠬᠠ\u180Eᠢ", true],
  ["MVS fora de letras mongóis", "a\u180Eb", false],
  ["seletor mongol depois de letra mongol", "ᠠ\u180B", true],
  ["seletor mongol depois de latim", "a\u180B", false],
  ["Zalgo alternando Mn e Mc", "a" + "\u0336\u0903".repeat(30), false],
  ["só cela braile vazia", "\u2800", false],
  ["emoji ZWJ com VS16 (coração)", "👨\u200d❤\ufe0f\u200d👨", true],
  ["word joiner U+2060", "a\u2060b", false],
  ["operador invisível U+2061", "f\u2061x", false],
  ["language tag U+E0001", "\u{E0001}oi", false],
  ["anotação interlinear U+FFF9", "a\ufff9b", false],
  ["separador de linha U+2028", "a\u2028b", false],
  ["separador de parágrafo U+2029", "a\u2029b", false],
  ["não caractere U+FFFF", "a\uffffb", false],
  ["não caractere U+FDD0", "a\ufdd0b", false],
  ["seletores de variação consecutivos", "a\ufe00\ufe01", false],
  ["17 marcas combinantes", "x" + "\u0336".repeat(17), false],
  ["só ZWSP", "\u200b\u200b", false],
  ["só espaços e LRM", " \u200e ", false],
  ["só Hangul filler U+3164", "\u3164", false],
  ["só quebras e tabulação", "\n\t\n", false],
];

test("texto (A7): lista permitida de caracteres de formato, tags só em bandeiras, sem texto invisível", () => {
  for (const [name, text, accepted] of A7_CASES) {
    if (accepted) assert.equal(normalizeMessageText(text), text.normalize("NFC"), name);
    else throwsContract(() => normalizeMessageText(text), name);
  }
  // Títulos seguem as mesmas regras.
  throwsContract(() => normalizeConversationTitle("t\u{E0041}"), "título com tag");
  throwsContract(() => normalizeConversationTitle("\u200b"), "título invisível");
  assert.equal(normalizeConversationTitle("olá\u200e"), "olá\u200e");
  // BOM inicial (texto colado de arquivo) é removido.
  assert.equal(normalizeMessageText("\ufeffoi"), "oi");
  assert.equal(normalizeConversationTitle("\ufeffoi"), "oi");
});

test("texto: o erro nunca ecoa o conteúdo recusado", () => {
  const secret = "segredo-do-usuario‮";
  try {
    normalizeMessageText(secret);
    assert.fail("deveria recusar");
  } catch (error) {
    assert.ok(error instanceof ContractError);
    assert.equal(error.message.includes("segredo"), false);
  }
});

test("título: 1 a 120 pontos de código, uma linha, mesmas regras do texto", () => {
  assert.equal(normalizeConversationTitle("t".repeat(120)).length, 120);
  for (const value of ["", "t".repeat(121), "a\nb", "a\tb", "a‮b", null]) throwsContract(() => normalizeConversationTitle(value), JSON.stringify(value));
});

// ---------------------------------------------------------------------------
// Corpos de requisição
// ---------------------------------------------------------------------------

test("corpos: criação de conversa, envio de mensagem e cancelamento com chaves exatas", () => {
  assert.deepEqual(parseCreateConversationBody({}), { title: null });
  assert.deepEqual(parseCreateConversationBody({ title: "Cadastro" }), { title: "Cadastro" });
  assert.deepEqual(parseSendMessageBody({ text: "Revise o código" }), { text: "Revise o código" });
  assert.deepEqual(parseCancelTaskBody({}), {});
  const protoKey = JSON.parse('{"text":"a","__proto__":{"x":1}}');
  const cases = [
    () => parseCreateConversationBody({ title: "a", extra: 1 }),
    () => parseCreateConversationBody({ title: null }),
    () => parseCreateConversationBody({ title: "" }),
    () => parseCreateConversationBody([]),
    () => parseCreateConversationBody(null),
    () => parseCreateConversationBody(JSON.parse('{"__proto__":{"title":"x"}}')),
    () => parseSendMessageBody({}),
    () => parseSendMessageBody({ text: "a", agentId: "developer" }),
    () => parseSendMessageBody({ text: "a", approve: true }),
    () => parseSendMessageBody(protoKey),
    () => parseSendMessageBody({ text: 1 }),
    () => parseSendMessageBody("texto"),
    () => parseCancelTaskBody({ reason: "x" }),
    () => parseCancelTaskBody([]),
    () => parseCancelTaskBody(null),
  ];
  cases.forEach((fn, index) => throwsContract(fn, `caso ${index}`));
});

test("corpos: a prévia de permissões nunca é aceita como entrada", () => {
  throwsContract(() => parseSendMessageBody({ text: "a", permissionPreview: writePreview() }));
  throwsContract(() => parseCancelTaskBody({ permissionPreview: writePreview() }));
});

// ---------------------------------------------------------------------------
// Conversa, mensagem e resultado do envio
// ---------------------------------------------------------------------------

test("ConversationDto e MessageDto: válidos e devolvidos como cópia", () => {
  const conv = conversation({ title: "Cadastro" });
  const parsedConv = parseConversationDto(conv);
  assert.deepEqual(parsedConv, conv);
  const msg = message();
  const parsedMsg = parseMessageDto(msg);
  assert.deepEqual(parsedMsg, msg);
  parsedMsg.text = "alterado";
  assert.equal(msg.text, "Implemente, mas não altere os testes.");
  assert.deepEqual(parseMessageDto(message({ author: "orchestrator", taskId: null })).taskId, null);
});

test("ConversationDto e MessageDto: recusam valores fora do contrato", () => {
  const cases = [
    () => parseConversationDto(conversation({ updatedAt: "2026-12-14T09:59:00Z" })),
    () => parseConversationDto(conversation({ messageCount: 501 })),
    () => parseConversationDto(conversation({ title: "" })),
    () => parseConversationDto(conversation({ lastTaskId: "t" })),
    () => parseConversationDto(conversation({ createdAt: "2026-12-14T10:00:00.123Z" })),
    () => parseConversationDto(conversation({ schemaVersion: "2.0" })),
    () => parseConversationDto({ ...conversation(), owner: "x" }),
    () => parseMessageDto(message({ author: ORCHESTRATOR_ACTOR })),
    () => parseMessageDto(message({ author: "developer" })),
    () => parseMessageDto(message({ seq: 0 })),
    () => parseMessageDto(message({ seq: 501 })),
    () => parseMessageDto(message({ text: "a‮b" })),
    () => parseMessageDto(message({ text: "café" })), // DTO precisa vir em NFC
    () => parseMessageDto(message({ conversationId: TASK })),
    () => parseMessageDto(message({ html: "<b>x</b>" })),
  ];
  cases.forEach((fn, index) => throwsContract(fn, `caso ${index}`));
});

const result = (outcome, overrides = {}) => {
  const taskId = outcome === "plan" ? TASK : null;
  return {
    schemaVersion: "1.0",
    userMessage: message({ taskId }),
    reply: message({ id: `msg_${uuid(101)}`, seq: 2, author: "orchestrator", text: "Plano proposto.", taskId }),
    taskId,
    outcome,
    reason: outcome === "plan" ? null : outcome === "forbidden" ? "publish-forbidden" : "no-intent",
    ...overrides,
  };
};

test("SendMessageResultDto: plan, clarification e forbidden válidos", () => {
  for (const outcome of ["plan", "clarification", "forbidden"]) assert.deepEqual(parseSendMessageResult(result(outcome)), result(outcome));
});

test("SendMessageResultDto: reason e taskId seguem o resultado (seção 5.2)", () => {
  const cases = [
    result("plan", { reason: "no-intent" }),
    result("plan", { taskId: null }),
    result("plan", { taskId: `task_${uuid(99)}` }),
    result("plan", { reply: { ...result("plan").reply, taskId: null } }),
    result("clarification", { reason: null }),
    result("clarification", { reason: "publish-forbidden" }),
    result("clarification", { taskId: TASK }),
    result("clarification", { userMessage: message({ taskId: TASK }) }),
    result("forbidden", { reason: "no-intent" }),
    result("plan", { userMessage: { ...result("plan").userMessage, author: "orchestrator" } }),
    result("plan", { reply: { ...result("plan").reply, author: "user" } }),
    result("plan", { reply: { ...result("plan").reply, conversationId: CONV2 } }),
    result("plan", { reply: { ...result("plan").reply, seq: 3 } }),
    result("plan", { outcome: "approved" }),
    { ...result("plan"), executable: true },
  ];
  cases.forEach((value, index) => throwsContract(() => parseSendMessageResult(value), `caso ${index}`));
});

// ---------------------------------------------------------------------------
// Tarefa
// ---------------------------------------------------------------------------

test("TaskDto: válida; endedAt só em estado terminal; um agente por passo", () => {
  assert.deepEqual(parseTaskDto(task(), AGENTS), task());
  assert.deepEqual(parseTaskDto(task({ state: "cancelled", version: 2, endedAt: at(5) }), AGENTS).state, "cancelled");
  const cases = [
    task({ state: "cancelled" }),
    task({ endedAt: at(5) }),
    task({ state: "cancelled", endedAt: "2026-12-14T09:00:00Z" }),
    task({ state: "awaiting_approval" }),
    task({ version: 0 }),
    task({ stepCount: 0, agentIds: [] }),
    task({ stepCount: 3 }),
    task({ agentIds: ["developer", "developer"] }),
    task({ agentIds: ["developer", ORCHESTRATOR_ACTOR] }),
    task({ agentIds: ["developer", "release-manager"] }),
    task({ stepCount: 6, agentIds: AGENTS.slice(0, 6) }),
    { ...task(), title: "texto" },
  ];
  cases.forEach((value, index) => throwsContract(() => parseTaskDto(value, AGENTS), `caso ${index}`));
  // Defesa em profundidade: mesmo com uma lista de agentes contaminada, o ator do orquestrador nunca é agentId.
  const tainted = [...AGENTS, ORCHESTRATOR_ACTOR];
  throwsContract(() => parseTaskDto(task({ agentIds: ["developer", ORCHESTRATOR_ACTOR] }), tainted), "lista contaminada");
  throwsContract(() => parsePlanDto(plan({ steps: [step1(), step2({ agentId: ORCHESTRATOR_ACTOR })] }), tainted), "lista contaminada (plano)");
  assert.equal(MAX_PLAN_STEPS, 5);
  assert.doesNotThrow(() => parseTaskDto(task({ stepCount: 5, agentIds: AGENTS.slice(0, 5) }), AGENTS));
});

// ---------------------------------------------------------------------------
// Plano e prévia de permissões (R14)
// ---------------------------------------------------------------------------

test("PlanDto: plano E1 válido e devolvido como cópia", () => {
  const input = plan();
  const parsed = parsePlanDto(input, AGENTS);
  assert.deepEqual(parsed, input);
  parsed.steps[0].permissionPreview.blockedBy.length = 0;
  assert.equal(input.steps[0].permissionPreview.blockedBy.length, PREVIEW_BLOCKED_BY.length);
});

test("PlanDto: plano analysis exige read-only e só passos sem escrita", () => {
  const analysis = plan({
    mode: "analysis",
    intents: [{ intent: "code-review", mode: "review", score: 2, primary: true, matchedTerms: ["revise"] }],
    constraints: [{ kind: "read-only", sourceTerms: [] }],
    excluded: [],
    steps: [step1({ agentId: "code-reviewer", kind: "review", phase: 4, permissionPreview: readPreview(), justification: { intents: ["code-review"], matchedTerms: ["revise"], responsibilityIndex: 0 } })],
  });
  assert.equal(parsePlanDto(analysis, AGENTS).mode, "analysis");
  throwsContract(() => parsePlanDto({ ...analysis, constraints: [] }, AGENTS), "sem read-only");
  throwsContract(() => parsePlanDto({ ...analysis, steps: [step1()] }, AGENTS), "escrita em analysis");
  throwsContract(() => parsePlanDto({ ...analysis, mode: "change" }, AGENTS), "modo sem intenção change");
});

test("prévia: previewOnly true, executable false e blockedBy fixo, sempre", () => {
  const withPreview = (preview, which = 0) => plan({ steps: [which === 0 ? step1({ permissionPreview: preview }) : step1(), which === 1 ? step2({ permissionPreview: preview }) : step2()] });
  const cases = [
    withPreview(writePreview({ executable: true })),
    withPreview(writePreview({ previewOnly: false })),
    withPreview(writePreview({ executable: "false" })),
    withPreview(writePreview({ blockedBy: [] })),
    withPreview(writePreview({ blockedBy: PREVIEW_BLOCKED_BY.slice(1) })),
    withPreview(writePreview({ blockedBy: [...PREVIEW_BLOCKED_BY].reverse() })),
    withPreview(writePreview({ blockedBy: [...PREVIEW_BLOCKED_BY, "extra"] })),
    withPreview(writePreview({ action: "read" })), // implementação exige prévia de escrita
    withPreview(writePreview({ engineRule: null })), // escrita: regra real do motor
    withPreview(writePreview({ engineRule: "Write Allowed" })),
    withPreview(readPreview({ engineRule: "read-allowed" }), 1), // leitura: motor não consultado
    withPreview(readPreview({ action: "write/isolated-workspace" }), 1),
    withPreview({ ...writePreview(), approved: true }),
    withPreview(JSON.parse(JSON.stringify(writePreview()).replace('"previewOnly":true', '"previewOnly":true,"__proto__":{"executable":true}'))),
  ];
  cases.forEach((value, index) => throwsContract(() => parsePlanDto(value, AGENTS), `caso ${index}`));
});

test("PlanDto: DAG, ordem, fases, agentes e IDs", () => {
  const STEP3 = `step_${uuid(203)}`;
  const cases = [
    plan({ steps: [] }),
    plan({ steps: [step1(), step2({ order: 3 })] }),
    plan({ steps: [step2({ order: 1, dependsOn: [] }), step1({ order: 2 })] }), // fase decrescente
    plan({ steps: [step1(), step2({ phase: 2 })] }), // dependência na mesma fase
    plan({ steps: [step1(), step2({ dependsOn: [STEP3] })] }), // dependência inexistente
    plan({ steps: [step1({ dependsOn: [STEP2] }), step2()] }), // dependência posterior
    plan({ steps: [step1(), step2({ dependsOn: [STEP1, STEP1] })] }),
    plan({ steps: [step1(), step2({ agentId: "developer" })] }), // um passo por agente
    plan({ steps: [step1(), step2({ role: "primary" })] }), // dois principais
    plan({ steps: [step1({ role: "support" }), step2()] }), // nenhum principal
    plan({ steps: [step1(), step2({ agentId: ORCHESTRATOR_ACTOR })] }),
    plan({ steps: [step1(), step2({ agentId: "unknown-agent" })] }),
    plan({ steps: [step1(), step2({ id: STEP1 })] }),
    plan({ steps: [step1({ taskId: TASK }), step2()] }), // subtarefa igual à raiz
    plan({ steps: [step1(), step2({ taskId: step1().taskId })] }),
    plan({ steps: [step1(), step2({ role: "consolidation" })] }), // consolidação precisa de kind consolidation
    plan({ steps: [step1(), step2({ phase: 7 })] }),
    plan({ steps: [step1(), step2({ assignmentState: "approved" })] }),
    plan({ steps: [step1(), step2({ justification: { intents: [], matchedTerms: [], responsibilityIndex: 0 } })] }),
    plan({ steps: [step1(), step2({ justification: { intents: ["code-review"], matchedTerms: ["a", "a"], responsibilityIndex: 0 } })] }),
    plan({
      steps: AGENTS.slice(0, 6).map((agentId, index) =>
        step1({ id: `step_${uuid(300 + index)}`, taskId: `task_${uuid(400 + index)}`, order: index + 1, agentId, role: index === 0 ? "primary" : "support" }),
      ),
    }),
  ];
  cases.forEach((value, index) => throwsContract(() => parsePlanDto(value, AGENTS), `caso ${index}`));
});

test("PlanDto: intenções, restrições, exclusões e avisos", () => {
  const cases = [
    plan({ intents: [] }),
    plan({ intents: [{ ...plan().intents[0], primary: false }] }),
    plan({ intents: [plan().intents[0], { intent: "test", mode: "change", score: 2, primary: true, matchedTerms: ["testes"] }] }),
    plan({ intents: [plan().intents[0], { ...plan().intents[0], primary: false }] }),
    plan({ intents: [{ ...plan().intents[0], score: 1 }] }), // abaixo do limiar
    plan({ intents: [{ ...plan().intents[0], matchedTerms: [] }] }),
    plan({ intents: [{ ...plan().intents[0], intent: "deploy" }] }),
    plan({ constraints: [plan().constraints[0], plan().constraints[0]] }),
    plan({ constraints: [{ kind: "allow-publish", sourceTerms: [] }] }),
    plan({ excluded: [{ ...plan().excluded[0], overriddenBy: "user" }] }),
    plan({ excluded: [{ ...plan().excluded[0], sourceTerms: [] }] }),
    plan({ excluded: [{ ...plan().excluded[0], agentId: ORCHESTRATOR_ACTOR }] }),
    plan({ notices: ["a\nb"] }),
    plan({ notices: Array.from({ length: 17 }, () => "aviso") }),
    plan({ rulesVersion: 0 }),
    plan({ conversationId: TASK }),
  ];
  cases.forEach((value, index) => throwsContract(() => parsePlanDto(value, AGENTS), `caso ${index}`));
  assert.doesNotThrow(() => parsePlanDto(plan({ excluded: [{ intent: "publish", agentId: null, sourceTerms: ["deploy"], overriddenBy: null }] }), AGENTS));
});

// ---------------------------------------------------------------------------
// Páginas
// ---------------------------------------------------------------------------

test("páginas: limites, ordem, cursor e conversa única nas mensagens", () => {
  const convA = conversation({ id: `conv_${uuid(3)}`, createdAt: at(2), updatedAt: at(2) });
  const convB = conversation();
  assert.equal(parseConversationPage({ schemaVersion: "1.0", items: [convA, convB], nextCursor: "abc" }).items.length, 2);
  throwsContract(() => parseConversationPage({ schemaVersion: "1.0", items: [convB, convA], nextCursor: null }), "ordem");
  throwsContract(() => parseConversationPage({ schemaVersion: "1.0", items: [convB, convB], nextCursor: null }), "repetida");
  throwsContract(() => parseConversationPage({ schemaVersion: "1.0", items: [], nextCursor: "a=b" }), "cursor");
  throwsContract(() => parseConversationPage({ schemaVersion: "1.0", items: Array.from({ length: 51 }, () => convB), nextCursor: null }), "51");

  const m1 = message();
  const m2 = message({ id: `msg_${uuid(101)}`, seq: 2, author: "orchestrator" });
  assert.equal(parseMessagePage({ schemaVersion: "1.0", items: [m1, m2], nextCursor: null }).items.length, 2);
  throwsContract(() => parseMessagePage({ schemaVersion: "1.0", items: [m2, m1], nextCursor: null }), "ordem");
  throwsContract(() => parseMessagePage({ schemaVersion: "1.0", items: [m1, { ...m2, conversationId: CONV2 }], nextCursor: null }), "conversas misturadas");
  throwsContract(() => parseMessagePage({ schemaVersion: "1.0", items: Array.from({ length: 101 }, (_, i) => message({ seq: i + 1 })), nextCursor: null }), "101");

  const t2 = task({ id: `task_${uuid(13)}`, createdAt: at(3) });
  assert.equal(parseTaskPage({ schemaVersion: "1.0", items: [t2, task()], nextCursor: null }, AGENTS).items.length, 2);
  throwsContract(() => parseTaskPage({ schemaVersion: "1.0", items: [task(), t2], nextCursor: null }, AGENTS), "ordem");
  throwsContract(() => parseTaskPage({ schemaVersion: "1.0", items: [], nextCursor: null, total: 0 }, AGENTS), "chave extra");
});

// ---------------------------------------------------------------------------
// Eventos SSE
// ---------------------------------------------------------------------------

test("SSE: chat.message e task.updated trazem conversationId igual ao do DTO", () => {
  assert.deepEqual(parseChatMessageEvent({ schemaVersion: "1.0", conversationId: CONV, message: message() }).message, message());
  throwsContract(() => parseChatMessageEvent({ schemaVersion: "1.0", conversationId: CONV2, message: message() }), "divergente");
  throwsContract(() => parseChatMessageEvent({ schemaVersion: "1.0", conversationId: CONV, message: message(), plan: {} }), "plano no SSE");

  assert.equal(parseTaskUpdatedEvent({ schemaVersion: "1.0", conversationId: CONV, change: "created", task: task() }, AGENTS).change, "created");
  const cancelled = task({ state: "cancelled", version: 2, endedAt: at(4) });
  assert.equal(parseTaskUpdatedEvent({ schemaVersion: "1.0", conversationId: CONV, change: "cancelled", task: cancelled }, AGENTS).task.state, "cancelled");
  const cases = [
    { schemaVersion: "1.0", conversationId: CONV2, change: "created", task: task() },
    { schemaVersion: "1.0", conversationId: CONV, change: "created", task: cancelled },
    { schemaVersion: "1.0", conversationId: CONV, change: "cancelled", task: task() },
    { schemaVersion: "1.0", conversationId: CONV, change: "approved", task: task() },
    { schemaVersion: "1.0", conversationId: CONV, change: "created", task: task({ state: "queued" }) },
  ];
  cases.forEach((value, index) => throwsContract(() => parseTaskUpdatedEvent(value, AGENTS), `caso ${index}`));
});
