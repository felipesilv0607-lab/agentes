/**
 * RV-B-L1 (revisão independente de 2026-12-18): o snapshot publicado precisa
 * ser SEMPRE o DTO validado e reserializado. Antes da correção, um texto com
 * chave JSON duplicada e escapes `\u` passava pelo parser (o último valor
 * vence), passava pela varredura (feita no texto cru, onde os escapes escondem
 * o conteúdo) e era copiado cru para o repositório público de dados.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parsePublicSnapshot } from "../../../packages/contracts/src/index.ts";
import { buildPublicSnapshot } from "../src/build.ts";
import { PublisherError } from "../src/config.ts";
import { CONFIRMATION_WORD, publishToDataRepo } from "../src/publish.ts";
import { scanForLeaks } from "../src/scan.ts";
import { canonicalSnapshot, serializePublicSnapshot, sha256, storeSnapshot } from "../src/store.ts";
import { collected, IDS, storedEvent, tempDir } from "./helpers.ts";

const build = (iso: string, events = 0) => buildPublicSnapshot(collected({ events: Array.from({ length: events }, (_, i) => storedEvent(i + 1)) }), { now: new Date(iso) }).serialized;

// Conteúdo sensível escrito só com escapes: o texto cru não contém "sk-", "@" nem "C:\".
const SMUGGLED_KEY = "\\u0073k-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA";
const SMUGGLED_EMAIL = "user\\u0040example.com";
const SMUGGLED_PATH = "C\\u003a\\u005cUsers\\u005cMicro";
const SMUGGLED = `${SMUGGLED_KEY} ${SMUGGLED_EMAIL} ${SMUGGLED_PATH}`;

/** Reproduz a prova da revisão: chave duplicada no início, valor válido depois. */
const smuggleDuplicate = (valid: string, key = "kind"): string => valid.replace(/^\{/, `{"${key}":"${SMUGGLED}",`);

function rehearsal(t: { after(fn: () => void): void }) {
  const out = tempDir(t);
  const valid = build("2026-11-24T10:00:00Z", 2);
  const result = storeSnapshot(out, valid, IDS);
  const target = tempDir(t, "agentes-data-");
  mkdirSync(path.join(target, ".git"));
  return { out, valid, result, target, file: path.join(out, ...result.snapshotPath.split("/")) };
}

/** Adultera o ensaio como um atacante com escrita total no diretório: snapshot, latest E hash do índice. */
function tamperRehearsal(out: string, file: string, text: string): void {
  writeFileSync(file, text);
  writeFileSync(path.join(out, "latest.json"), text);
  const indexFile = path.join(out, "index.json");
  const index = JSON.parse(readFileSync(indexFile, "utf8"));
  index.entries[0].sha256 = sha256(text);
  writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`);
}

async function assertPublishRefused(ctx: ReturnType<typeof rehearsal>, pattern: RegExp): Promise<void> {
  let asked = false;
  await assert.rejects(
    publishToDataRepo({ outDir: ctx.out, targetDir: ctx.target, catalogIds: IDS, confirm: async () => ((asked = true), CONFIRMATION_WORD) }),
    (error: unknown) => error instanceof PublisherError && pattern.test(error.message),
  );
  assert.equal(asked, false, "a recusa acontece antes da confirmação humana");
  assert.deepEqual(readdirSync(ctx.target), [".git"], "nada é copiado para o repositório de dados");
}

function assertStoreRefused(out: string, text: string, before: { latest: string; index: string }, reason?: RegExp): void {
  assert.throws(() => storeSnapshot(out, text, IDS), (error: unknown) => error instanceof PublisherError && (reason === undefined || reason.test(error.message)));
  assert.equal(readFileSync(path.join(out, "latest.json"), "utf8"), before.latest);
  assert.equal(readFileSync(path.join(out, "index.json"), "utf8"), before.index);
}

const snapshotState = (out: string) => ({ latest: readFileSync(path.join(out, "latest.json"), "utf8"), index: readFileSync(path.join(out, "index.json"), "utf8") });

test("RV-B-L1: a prova original é válida para o parser e invisível à varredura do texto cru (pré-condição do ataque)", () => {
  const valid = build("2026-11-24T10:00:00Z");
  const smuggled = smuggleDuplicate(valid);
  // O parser estrito aceita (o último "kind" vence) e a varredura do texto cru não acusa nada...
  assert.doesNotThrow(() => parsePublicSnapshot(JSON.parse(smuggled), IDS));
  assert.deepEqual(scanForLeaks(smuggled), []);
  // ...mas o conteúdo decodificado é sensível: por isso o texto cru nunca pode ser publicado.
  assert.ok(scanForLeaks(JSON.parse(`"${SMUGGLED}"`)).length >= 3);
});

test("1. chave JSON duplicada (prova da revisão) é recusada no ensaio e na publicação", async (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  for (const key of ["kind", "schemaVersion", "publishedAt", "source", "events"]) {
    assertStoreRefused(ctx.out, smuggleDuplicate(ctx.valid, key), before, /fora da forma canônica/);
  }
  tamperRehearsal(ctx.out, ctx.file, smuggleDuplicate(ctx.valid));
  await assertPublishRefused(ctx, /fora da forma canônica/);
});

test("1b. chave duplicada dentro de objetos aninhados (agente, evento, contadores) é recusada", (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  const variants = [
    ctx.valid.replace('"id": "coordinator",', `"id": "coordinator", "status": "${SMUGGLED}",`),
    ctx.valid.replace('"total": 2,', `"total": "${SMUGGLED}", "total": 2,`),
    ctx.valid.replace('"collector": "agentes-publisher",', `"collector": "${SMUGGLED}", "collector": "agentes-publisher",`),
    ctx.valid.replace(/"recent": \[\s*\{/, (m) => `${m} "agentId": "${SMUGGLED}",`),
  ];
  for (const text of variants) {
    assert.notEqual(text, ctx.valid, "a variante precisa alterar o texto");
    assert.doesNotThrow(() => JSON.parse(text));
    assertStoreRefused(ctx.out, text, before, /fora da forma canônica/);
  }
});

test("2. escapes Unicode, mesmo com valor decodificado válido, são recusados (só a forma canônica passa)", async (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  const escaped = [
    ctx.valid.replace('"resting"', '"\\u0072esting"'),
    ctx.valid.replace('"agentes-publisher"', '"agentes\\u002dpublisher"'),
    ctx.valid.replace('"coordinator"', '"\\u0063oordinator"'),
    ctx.valid.replace('"kind"', '"\\u006bind"'),
  ];
  for (const text of escaped) {
    assert.deepEqual(parsePublicSnapshot(JSON.parse(text), IDS), parsePublicSnapshot(JSON.parse(ctx.valid), IDS), "mesmo DTO decodificado");
    assertStoreRefused(ctx.out, text, before, /fora da forma canônica/);
  }
  tamperRehearsal(ctx.out, ctx.file, escaped[0] as string);
  await assertPublishRefused(ctx, /fora da forma canônica/);
});

test("3. campos sensíveis escondidos (currentTask, token, payload) em qualquer nível são recusados", (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  const parsed = JSON.parse(ctx.valid);
  const hidden = [
    { ...parsed, token: SMUGGLED },
    { ...parsed, agents: parsed.agents.map((a: object, i: number) => (i === 0 ? { ...a, currentTask: "texto da tarefa" } : a)) },
    { ...parsed, events: { ...parsed.events, recent: parsed.events.recent.map((e: object) => ({ ...e, payload: { prompt: "x" } })) } },
    { ...parsed, runtime: { ...parsed.runtime, repoRoot: "/home/x" } },
    { ...parsed, security: { ...parsed.security, writeToken: "y" } },
  ];
  for (const value of hidden) assertStoreRefused(ctx.out, serializePublicSnapshot(value), before, /snapshot inválido/);
});

test("4. campos extras não permitidos, inclusive em forma aparentemente canônica, são recusados", (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  const parsed = JSON.parse(ctx.valid);
  const extras = [
    { ...parsed, extra: 1 },
    { ...parsed, source: { ...parsed.source, host: "maquina" } },
    { ...parsed, events: { ...parsed.events, byType: { ...parsed.events.byType, custom: 0 } } },
    { ...parsed, events: { ...parsed.events, extra: [] } },
  ];
  for (const value of extras) assertStoreRefused(ctx.out, serializePublicSnapshot(value), before, /chave desconhecida/);
});

test("5. tipos incompatíveis com o DTO são recusados", (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  const parsed = JSON.parse(ctx.valid);
  const wrong = [
    { ...parsed, events: { ...parsed.events, total: "2" } },
    { ...parsed, events: { ...parsed.events, total: 2.5 } },
    { ...parsed, agents: parsed.agents.map((a: { lastActivityAt: unknown }, i: number) => (i === 0 ? { ...a, lastActivityAt: 0 } : a)) },
    { ...parsed, events: { ...parsed.events, recent: parsed.events.recent.map((e: object) => ({ ...e, agentId: 7 })) } },
    { ...parsed, agents: {} },
    { ...parsed, publishedAt: ["2026-11-24T10:00:00Z"] },
    { ...parsed, security: { ...parsed.security, modelGateway: true } },
  ];
  for (const value of wrong) assertStoreRefused(ctx.out, serializePublicSnapshot(value), before, /snapshot inválido/);
  for (const text of ["null", "[]", '"x"', "1", "true", ""]) assertStoreRefused(ctx.out, text, before);
});

test("6. estruturas aninhadas maliciosas (__proto__, constructor, aninhamento profundo) são recusadas", (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  const parsed = JSON.parse(ctx.valid);
  const texts = [
    ctx.valid.replace('"total": 2,', '"__proto__": {"polluted": true}, "total": 2,'),
    ctx.valid.replace('"id": "coordinator",', '"constructor": {"prototype": {"x": 1}}, "id": "coordinator",'),
    serializePublicSnapshot({ ...parsed, events: { ...parsed.events, recent: [[[[parsed.events.recent[0]]]]] } }),
    serializePublicSnapshot({ ...parsed, runtime: { ...parsed.runtime, version: { major: 0 } } }),
  ];
  for (const text of texts) assertStoreRefused(ctx.out, text, before);
  assert.equal(({} as { polluted?: boolean }).polluted, undefined, "sem poluição de protótipo");
});

test("7. compatibilidade: snapshots válidos do Publisher continuam aceitos, byte a byte", (t) => {
  const out = tempDir(t);
  for (const [iso, events] of [["2026-11-24T10:00:00Z", 0], ["2026-11-24T11:00:00Z", 3], ["2026-11-24T12:00:00Z", 60]] as const) {
    const serialized = build(iso, events);
    const { canonical } = canonicalSnapshot(serialized, IDS);
    assert.equal(canonical, serialized);
    const result = storeSnapshot(out, serialized, IDS);
    assert.equal(readFileSync(path.join(out, "latest.json"), "utf8"), serialized);
    assert.equal(result.sha256, sha256(serialized));
  }
});

test("8. a saída gravada é a reserialização do DTO validado", async (t) => {
  const ctx = rehearsal(t);
  const result = await publishToDataRepo({ outDir: ctx.out, targetDir: ctx.target, catalogIds: IDS, confirm: async () => CONFIRMATION_WORD });
  assert.equal(result.copied, 1);
  for (const file of [path.join(ctx.target, "latest.json"), path.join(ctx.target, ...ctx.result.snapshotPath.split("/"))]) {
    const written = readFileSync(file, "utf8");
    assert.equal(written, serializePublicSnapshot(parsePublicSnapshot(JSON.parse(written), IDS)));
    assert.deepEqual(scanForLeaks(written), []);
  }
});

test("9. o JSON original nunca é copiado: mesmo dado em outra forma (compacto, reordenado, com espaços) é recusado", async (t) => {
  const ctx = rehearsal(t);
  const before = snapshotState(ctx.out);
  const parsed = JSON.parse(ctx.valid);
  const { schemaVersion, kind, ...rest } = parsed;
  const sameData = [
    `${JSON.stringify(parsed)}\n`,
    JSON.stringify(parsed, null, 2),
    `${JSON.stringify({ kind, schemaVersion, ...rest }, null, 2)}\n`,
    `${JSON.stringify(parsed, null, 4)}\n`,
    ` ${ctx.valid}`,
    `${ctx.valid}\n`,
    ctx.valid.replace(/\n/g, "\r\n"),
  ];
  for (const text of sameData) {
    assert.deepEqual(parsePublicSnapshot(JSON.parse(text), IDS), parsePublicSnapshot(parsed, IDS), "mesmo DTO");
    assertStoreRefused(ctx.out, text, before, /fora da forma canônica/);
  }
  tamperRehearsal(ctx.out, ctx.file, `${JSON.stringify(parsed)}\n`);
  await assertPublishRefused(ctx, /fora da forma canônica/);
});

test("10. qualquer erro interrompe a publicação sem perguntar e sem copiar nada", async (t) => {
  const cases: Array<[string, (ctx: ReturnType<typeof rehearsal>) => void, RegExp]> = [
    ["duplicada + escapes", (c) => tamperRehearsal(c.out, c.file, smuggleDuplicate(c.valid)), /fora da forma canônica/],
    ["JSON inválido", (c) => tamperRehearsal(c.out, c.file, "{"), /fora da forma canônica/],
    ["campo extra", (c) => tamperRehearsal(c.out, c.file, serializePublicSnapshot({ ...JSON.parse(c.valid), extra: 1 })), /fora da forma canônica/],
    ["hash divergente", (c) => writeFileSync(c.file, c.valid.replace('"resting"', '"working"')), /hash divergente/],
    ["latest diferente", (c) => writeFileSync(path.join(c.out, "latest.json"), build("2026-11-24T10:00:00Z", 0)), /latest.json não corresponde/],
    ["arquivo inesperado", (c) => writeFileSync(path.join(c.out, "extra.json"), "{}"), /arquivos inesperados/],
  ];
  for (const [name, mutate, pattern] of cases) {
    await t.test(name, async (st) => {
      const ctx = rehearsal(st);
      mutate(ctx);
      await assertPublishRefused(ctx, pattern);
    });
  }
});

test("10b. repositório de dados já publicado não é alterado por um ensaio adulterado", async (t) => {
  const ctx = rehearsal(t);
  await publishToDataRepo({ outDir: ctx.out, targetDir: ctx.target, catalogIds: IDS, confirm: async () => CONFIRMATION_WORD });
  const published = snapshotState(ctx.target);
  const next = storeSnapshot(ctx.out, build("2026-11-24T11:00:00Z", 1), IDS);
  tamperRehearsal(ctx.out, path.join(ctx.out, ...next.snapshotPath.split("/")), smuggleDuplicate(build("2026-11-24T11:00:00Z", 1)));
  await assert.rejects(publishToDataRepo({ outDir: ctx.out, targetDir: ctx.target, catalogIds: IDS, confirm: async () => CONFIRMATION_WORD }), /fora da forma canônica/);
  assert.deepEqual(snapshotState(ctx.target), published);
  assert.equal(existsSync(path.join(ctx.target, ...next.snapshotPath.split("/"))), false);
});

test("canonicalSnapshot recusa entrada que não é texto e texto acima do limite", () => {
  assert.throws(() => canonicalSnapshot(undefined as unknown as string, IDS), PublisherError);
  assert.throws(() => canonicalSnapshot({} as unknown as string, IDS), PublisherError);
  assert.throws(() => canonicalSnapshot(`${build("2026-11-24T10:00:00Z")}${" ".repeat(70 * 1024)}`, IDS), /maior que o limite/);
});
