/**
 * Bloco 7 (ADR 0007, proposta): journal SQLite. Recuperação após reinício,
 * atomicidade com a Unit of Work, somente acréscimo, cadeia de hash, migrações,
 * bloqueio exclusivo, backup e restauração. Bancos sempre em diretório temporário
 * fora do repositório.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import type { TestContext } from "node:test";
import { pathToFileURL } from "node:url";

import { startRuntime } from "../src/app.ts";
import type { RunningRuntime } from "../src/app.ts";
import { createConversationStore } from "../src/chat/conversationStore.ts";
import { ConfigError, DEFAULT_REPO_ROOT, loadConfig } from "../src/config.ts";
import { createInMemoryEventStore } from "../src/events/eventStore.ts";
import type { StoredEvent } from "../src/events/eventStore.ts";
import { backupDatabase, isInsideRoot, JOURNAL_FILE, JournalError, manifestPathFor, openJournal, RESTORE_MARKER, restoreDatabase, verifyDatabase } from "../src/storage/journal.ts";
import type { JournalCommitter } from "../src/storage/journal.ts";
import { LEFTOVER_MIN_AGE_MS, sweepLeftovers } from "../src/storage/leftovers.ts";
import { ChatError, createUnitOfWork } from "../src/storage/unitOfWork.ts";
import { auth, rawRequest, TEST_TOKEN, validEvent } from "./helpers.ts";
import type { RawResponse } from "./helpers.ts";

const WRITE_TOKEN = "teste-token-escrita-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
let keyCounter = 0;
const newKey = (): string => `00000000-0000-4000-a000-${(keyCounter += 1).toString(16).padStart(12, "0")}`;

// Remoção no fim do arquivo: `t.after` roda na ordem de registro, e no Windows o diretório
// não sai enquanto o banco do runtime (fechado num `t.after` posterior) estiver aberto.
const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
function tempDir(_t: TestContext, name = "agentes-data-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), name));
  dirs.push(dir);
  return dir;
}

let clock = Date.UTC(2026, 11, 23, 12, 0, 0);
async function start(dataDir: string, extra: { maxEvents?: number; chat?: boolean } = {}): Promise<RunningRuntime> {
  const chat = extra.chat ?? true;
  const config = loadConfig(
    {
      AGENTES_RUNTIME_TOKEN: TEST_TOKEN,
      AGENTES_RUNTIME_PORT: "0",
      AGENTES_RUNTIME_DATA_DIR: dataDir,
      ...(chat ? { AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN } : {}),
    },
    { allowEphemeralPort: true, heartbeatMs: 50, ...(extra.maxEvents === undefined ? {} : { maxEvents: extra.maxEvents }) },
  );
  return startRuntime(config, { now: () => new Date(clock) });
}

function post(port: number, route: string, body: unknown, { key = newKey(), ifMatch }: { key?: string; ifMatch?: string } = {}): Promise<RawResponse> {
  const text = JSON.stringify(body);
  return rawRequest(port, route, {
    method: "POST",
    body: text,
    headers: { ...auth(WRITE_TOKEN), "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)), "Idempotency-Key": key, ...(ifMatch ? { "If-Match": ifMatch } : {}) },
  });
}
const get = (port: number, route: string, token = WRITE_TOKEN): Promise<RawResponse> => rawRequest(port, route, { headers: auth(token) });

/** Conversa + mensagem que gera plano + cancelamento: exercita os quatro armazenamentos e o Event Store. */
async function populate(port: number): Promise<{ cid: string; tid: string; key: string; firstReply: string }> {
  const created = await post(port, "/api/conversations", { title: "Persistência" });
  assert.equal(created.status, 201, created.body);
  const cid = (JSON.parse(created.body) as { id: string }).id;
  const key = newKey();
  const sent = await post(port, `/api/conversations/${cid}/messages`, { text: "Revise a segurança do runtime e documente os riscos, sem alterar código." }, { key });
  assert.equal(sent.status, 201, sent.body);
  const tid = (JSON.parse(sent.body) as { taskId: string }).taskId;
  assert.ok(tid);
  const cancelled = await post(port, `/api/conversations/${cid}/tasks/${tid}/cancel`, {}, { ifMatch: '"1"' });
  assert.equal(cancelled.status, 200, cancelled.body);
  return { cid, tid, key, firstReply: sent.body };
}

test("recuperação: conversas, mensagens, planos, tarefas, eventos e idempotência sobrevivem ao reinício, com as mesmas sequências", async (t) => {
  const dir = tempDir(t);
  const first = await start(dir);
  const { cid, tid, key, firstReply } = await populate(first.port);
  const before = {
    conversations: (await get(first.port, "/api/conversations")).body,
    messages: (await get(first.port, `/api/conversations/${cid}/messages`)).body,
    task: (await get(first.port, `/api/conversations/${cid}/tasks/${tid}`)).body,
    events: (await get(first.port, "/api/events?limit=500", TEST_TOKEN)).body,
  };
  const head = first.journal!.head();
  assert.ok(head.seq >= 3, "uma linha por unidade publicada");
  await first.close();

  const second = await start(dir);
  t.after(() => second.close());
  assert.deepEqual(second.journal!.head(), head);
  // Listagens com cursor dependem do segredo do processo; os itens precisam ser os mesmos.
  const items = (body: string): unknown => (JSON.parse(body) as { items: unknown }).items;
  assert.deepEqual(items((await get(second.port, "/api/conversations")).body), items(before.conversations));
  assert.deepEqual(items((await get(second.port, `/api/conversations/${cid}/messages`)).body), items(before.messages));
  assert.equal((await get(second.port, `/api/conversations/${cid}/tasks/${tid}`)).body, before.task);
  assert.equal((await get(second.port, "/api/events?limit=500", TEST_TOKEN)).body, before.events);
  const task = JSON.parse(before.task) as { task: { state: string } } | { state: string };
  assert.match(JSON.stringify(task), /"cancelled"/);
  // Idempotência: a mesma chave e o mesmo corpo devolvem a resposta gravada antes do reinício.
  const replay = await post(second.port, `/api/conversations/${cid}/messages`, { text: "Revise a segurança do runtime e documente os riscos, sem alterar código." }, { key });
  assert.equal(replay.body, firstReply);
  // Novas escritas continuam a sequência (mensagens 3 e 4; eventos depois dos anteriores).
  const next = await post(second.port, `/api/conversations/${cid}/messages`, { text: "Documente o runtime." });
  assert.equal(next.status, 201, next.body);
  const seqs = (JSON.parse((await get(second.port, `/api/conversations/${cid}/messages`)).body) as { items: Array<{ seq: number }> }).items.map((m) => m.seq);
  assert.deepEqual(seqs, [1, 2, 3, 4]);
  const eventSeqs = (JSON.parse((await get(second.port, "/api/events?limit=500", TEST_TOKEN)).body) as { events: Array<{ sequence: number }> }).events.map((e) => e.sequence);
  assert.deepEqual(eventSeqs, eventSeqs.map((_, i) => i + 1));
});

test("observabilidade sem chat: eventos de `append` também persistem; sem diretório de dados, nada é gravado", async (t) => {
  const dir = tempDir(t);
  const first = await start(dir, { chat: false });
  assert.equal(first.events.append(validEvent()).ok, true);
  assert.equal(first.events.append(validEvent({ event_id: "event-2", aggregate: { type: "task", id: "task-1", version: 3 } })).ok, true);
  const listed = first.events.list();
  assert.equal(listed[1]!.status, "pending");
  await first.close();
  const second = await start(dir, { chat: false });
  t.after(() => second.close());
  assert.deepEqual(second.events.list(), listed);
  // Reentrega idêntica continua `duplicate` depois do reinício (o tracker foi reidratado).
  assert.deepEqual(second.events.append(validEvent()), { ok: true, result: "duplicate", stored: null });
  // Preencher a lacuna depois do reinício funciona.
  assert.equal(second.events.append(validEvent({ event_id: "event-3", aggregate: { type: "task", id: "task-1", version: 2 } })).ok, true);
});

test("configuração: diretório relativo, com controle ou dentro do repositório é recusado", () => {
  const env = (dir: string) => ({ AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_DATA_DIR: dir });
  for (const dir of ["dados", "./dados", `${tmpdir()}\u0000x`, DEFAULT_REPO_ROOT, path.join(DEFAULT_REPO_ROOT, "data"), path.join(DEFAULT_REPO_ROOT, "..dados"), path.join(DEFAULT_REPO_ROOT, "apps", "runtime", ".data")]) {
    assert.throws(() => loadConfig(env(dir)), ConfigError, dir);
  }
  if (process.platform === "win32") assert.throws(() => loadConfig(env(DEFAULT_REPO_ROOT.toUpperCase())), ConfigError);
  assert.equal(loadConfig({ AGENTES_RUNTIME_TOKEN: TEST_TOKEN }).dataDir, null);
  assert.equal(loadConfig(env(path.join(tmpdir(), "agentes-x"))).dataDir, path.join(tmpdir(), "agentes-x"));
});

test("somente acréscimo: UPDATE e DELETE no journal e nas migrações são recusados pelo banco", async (t) => {
  const dir = tempDir(t);
  const runtime = await start(dir);
  await populate(runtime.port);
  await runtime.close();
  const db = new DatabaseSync(path.join(dir, JOURNAL_FILE));
  t.after(() => db.close());
  assert.throws(() => db.exec("UPDATE journal SET payload = '{}' WHERE seq = 1"), /append-only/);
  assert.throws(() => db.exec("DELETE FROM journal WHERE seq = 1"), /append-only/);
  assert.throws(() => db.exec("UPDATE schema_migrations SET sha256 = 'x'"), /append-only/);
  assert.throws(() => db.exec("DELETE FROM schema_migrations"), /append-only/);
});

/** Simula quem tem acesso ao arquivo e remove os gatilhos para adulterar. */
function tamper(dir: string, sql: string): void {
  const db = new DatabaseSync(path.join(dir, JOURNAL_FILE));
  try {
    db.exec("DROP TRIGGER journal_no_update; DROP TRIGGER journal_no_delete; DROP TRIGGER schema_migrations_no_update; DROP TRIGGER schema_migrations_no_delete;");
    db.exec(sql);
  } finally {
    db.close();
  }
}

test("cadeia de hash: conteúdo alterado, linha do meio removida ou reordenada impedem a inicialização", async (t) => {
  const cases: Array<[string, string]> = [
    ["UPDATE journal SET payload = replace(payload, 'Persist', 'Adulter') WHERE seq = 1", "chain-hash-mismatch"],
    ["DELETE FROM journal WHERE seq = 2", "chain-gap"],
    ["UPDATE journal SET prev_hash = '" + "f".repeat(64) + "' WHERE seq = 2", "chain-broken"],
    ["UPDATE journal SET payload = '{\"ops\":[{\"op\":\"exec\"}]}' WHERE seq = (SELECT max(seq) FROM journal)", "chain-hash-mismatch"],
  ];
  for (const [sql, code] of cases) {
    const dir = tempDir(t);
    const runtime = await start(dir);
    await populate(runtime.port);
    await runtime.close();
    tamper(dir, sql);
    await assert.rejects(start(dir), (error: unknown) => error instanceof JournalError && error.code === code, sql);
    assert.throws(() => verifyDatabase(path.join(dir, JOURNAL_FILE)), (error: unknown) => error instanceof JournalError && error.code === code);
  }
});

test("migrações: banco de versão mais nova ou migração adulterada impedem a inicialização", async (t) => {
  const newer = tempDir(t);
  openJournal(newer).close();
  const db = new DatabaseSync(path.join(newer, JOURNAL_FILE));
  db.exec("INSERT INTO schema_migrations (version, name, sha256, applied_at) VALUES (2, 'futura', 'x', '2027-01-01T00:00:00Z')");
  db.close();
  assert.throws(() => openJournal(newer), (error: unknown) => error instanceof JournalError && error.code === "schema-newer-or-unknown");

  const tampered = tempDir(t);
  openJournal(tampered).close();
  tamper(tampered, "UPDATE schema_migrations SET sha256 = '" + "0".repeat(64) + "' WHERE version = 1");
  assert.throws(() => openJournal(tampered), (error: unknown) => error instanceof JournalError && error.code === "migration-tampered");
});

test("bloqueio exclusivo: um segundo processo/conexão não abre o banco em uso (nem para backup)", async (t) => {
  const dir = tempDir(t);
  const journal = openJournal(dir);
  t.after(() => journal.close());
  assert.throws(() => openJournal(dir), (error: unknown) => error instanceof JournalError && error.code === "database-locked-or-unavailable");
  assert.throws(() => backupDatabase(dir, path.join(tempDir(t, "agentes-bkp-"), "b.sqlite")), (error: unknown) => error instanceof JournalError);
});

test("atomicidade: falha na gravação ou no COMMIT desfaz a memória e responde 503; nada fica meio publicado", () => {
  const scenarios: Array<[string, JournalCommitter]> = [
    ["gravação falha antes de publicar", { commit: () => { throw new Error("disco cheio"); } }],
    ["COMMIT falha depois de publicar", { commit: (_ops, apply) => { apply(); throw new Error("COMMIT falhou"); } }],
  ];
  for (const [name, journal] of scenarios) {
    const conversations = createConversationStore();
    const events = createInMemoryEventStore({ maxEvents: 100, planningReserve: 50 });
    const unitOfWork = createUnitOfWork({ journal, writeDiagnostic: () => {} });
    const { staged } = conversations.stageCreate({ id: "conv_00000000000000000000000001", title: "x", createdAt: "2026-12-23T12:00:00Z" });
    const batch = events.stageBatch([validEvent({ source: "agentes://runtime/planning" })]);
    assert.ok(batch.ok);
    assert.throws(() => unitOfWork.commit([staged, batch.staged], () => {}, () => assert.fail("não notifica")), (error: unknown) => error instanceof ChatError && error.status === 503, name);
    assert.deepEqual([conversations.list(), events.size(), conversations.rev(), events.rev()], [[], 0, 0, 0], name);
    assert.equal(unitOfWork.failClosedReason(), null, name);
  }
});

test("Event Store: falha de gravação em `append` recusa o evento, não o torna visível e entra em falha fechada", () => {
  let fail = false;
  const journal: JournalCommitter = { commit: (_ops, apply) => { if (fail) throw new Error("disco"); apply(); } };
  const events = createInMemoryEventStore({ maxEvents: 10, planningReserve: 5, journal });
  assert.equal(events.append(validEvent()).ok, true);
  fail = true;
  const refused = events.append(validEvent({ event_id: "event-2", aggregate: { type: "task", id: "task-1", version: 2 } }));
  assert.equal(refused.ok, false);
  assert.equal(events.size(), 1);
  fail = false;
  // Mesmo com o disco de volta, nada é aceito até reiniciar (o tracker já memorizou o evento recusado).
  const fresh = validEvent({ event_id: "event-9", task_id: "task-9", root_task_id: "task-9", aggregate: { type: "task", id: "task-9", version: 1 } });
  const freshBatch = [validEvent({ event_id: "b", source: "agentes://runtime/planning", task_id: "task-b", root_task_id: "task-b", aggregate: { type: "task", id: "task-b", version: 1 } })];
  // Controle positivo: os mesmos dados são aceitos por um store sem falha.
  const control = createInMemoryEventStore({ maxEvents: 10, planningReserve: 5, journal: { commit: (_ops, apply) => apply() } });
  assert.equal(control.append(fresh).ok, true);
  assert.equal(control.stageBatch(freshBatch).ok, true);
  assert.equal(events.append(fresh).ok, false);
  const batch = events.stageBatch(freshBatch);
  assert.deepEqual(batch.ok ? null : batch.code, "conflict");
});

test("reidratação recusa dados incoerentes: sequência, status divergente, capacidade e conversas", (t) => {
  const stored = (sequence: number, status: "accepted" | "pending", overrides: Record<string, unknown> = {}): StoredEvent => ({ sequence, recordedAt: "2026-12-23T12:00:00Z", status, event: validEvent(overrides) as unknown as StoredEvent["event"] });
  assert.throws(() => createInMemoryEventStore({ maxEvents: 10, initial: [{ stored: stored(2, "accepted"), origin: "append" }] }), RangeError);
  assert.throws(() => createInMemoryEventStore({ maxEvents: 10, initial: [{ stored: stored(1, "pending"), origin: "append" }] }), RangeError);
  assert.throws(() => createInMemoryEventStore({ maxEvents: 0, initial: [{ stored: stored(1, "accepted"), origin: "append" }] }), RangeError);
  assert.throws(() => createInMemoryEventStore({ maxEvents: 10, initial: [{ stored: stored(1, "accepted", { event_type: 7 }), origin: "append" }] }));
  const dto = { schemaVersion: "1.0" as const, id: "conv_11111111-1111-4111-8111-111111111111", title: null, createdAt: "2026-12-23T12:00:00Z", updatedAt: "2026-12-23T12:00:00Z", messageCount: 2, lastTaskId: null };
  const message = (seq: number) => ({ schemaVersion: "1.0" as const, id: `msg_22222222-2222-4222-8222-22222222222${seq}`, conversationId: dto.id, seq, author: "user" as const, text: "x", createdAt: dto.createdAt, taskId: null });
  assert.throws(() => createConversationStore({ conversations: [dto], messages: [message(1)] }), RangeError, "messageCount diverge");
  assert.throws(() => createConversationStore({ conversations: [dto], messages: [message(1), message(3)] }), RangeError, "seq com lacuna");
  assert.throws(() => createConversationStore({ conversations: [], messages: [message(1)] }), RangeError, "conversa inexistente");
  assert.equal(createConversationStore({ conversations: [dto], messages: [message(1), message(2)] }).messages(dto.id).length, 2);
  // Achado 3 (revisão adversarial de 2026-12-23): o que a escrita recusaria também é recusado na leitura.
  const one = { ...dto, messageCount: 1 };
  for (const [label, conversation, messages] of [
    ["id fora do padrão", { ...one, id: "../../conv;DROP" }, []],
    ["data inválida", { ...one, createdAt: "ontem" }, [message(1)]],
    ["chave extra (__proto__)", JSON.parse(`{"__proto__":{"isAdmin":true},${JSON.stringify(one).slice(1)}`), [message(1)]],
    ["chave extra", { ...one, injetado: "<img src=x onerror=alert(1)>" }, [message(1)]],
    ["autor inválido", one, [{ ...message(1), author: "system-root" }]],
    ["taskId objeto", one, [{ ...message(1), taskId: {} }]],
    ["id de mensagem repetido", dto, [message(1), { ...message(1), seq: 2 }]],
  ] as const) {
    assert.throws(() => createConversationStore({ conversations: [conversation as never], messages: messages as never }), RangeError, label);
  }
  void t;
});

test("capacidade: mais eventos persistidos que maxEvents impede a inicialização (nada é descartado)", async (t) => {
  const dir = tempDir(t);
  const runtime = await start(dir, { chat: false, maxEvents: 300 });
  for (let i = 0; i < 3; i += 1) assert.equal(runtime.events.append(validEvent({ event_id: `e${i}`, task_id: `t${i}`, root_task_id: `t${i}`, aggregate: { type: "task", id: `t${i}`, version: 1 } })).ok, true);
  await runtime.close();
  await assert.rejects(start(dir, { chat: false, maxEvents: 2 }), /maxEvents/);
  // O banco segue íntegro e abre com a capacidade original.
  const again = await start(dir, { chat: false, maxEvents: 300 });
  assert.equal(again.events.size(), 3);
  await again.close();
});

test("backup e restauração: cópia conferida por SHA-256 e cabeça; restaurado, o runtime volta com os mesmos dados", async (t) => {
  const dir = tempDir(t);
  const runtime = await start(dir);
  const { cid } = await populate(runtime.port);
  const messages = (await get(runtime.port, `/api/conversations/${cid}/messages`)).body;
  const head = runtime.journal!.head();
  await runtime.close();

  const backupDir = tempDir(t, "agentes-bkp-");
  const backup = path.join(backupDir, "runtime-backup.sqlite");
  const manifest = backupDatabase(dir, backup);
  assert.deepEqual([manifest.headSeq, manifest.headHash], [head.seq, head.hash]);
  assert.deepEqual(verifyDatabase(backup).head, head);
  assert.throws(() => backupDatabase(dir, backup), (error: unknown) => error instanceof JournalError && error.code === "backup-exists");

  const restoredDir = tempDir(t);
  restoreDatabase(backup, restoredDir);
  const restored = await start(restoredDir);
  const items = (body: string): unknown => (JSON.parse(body) as { items: unknown }).items;
  assert.deepEqual(items((await get(restored.port, `/api/conversations/${cid}/messages`)).body), items(messages));
  await restored.close();

  // Destino existente: recusa sem `replace`; com `replace`, o anterior é preservado (nunca apagado).
  assert.throws(() => restoreDatabase(backup, restoredDir), (error: unknown) => error instanceof JournalError && error.code === "target-exists");
  const result = restoreDatabase(backup, restoredDir, { replace: true });
  assert.ok(result.preserved !== null && existsSync(result.preserved));
  assert.deepEqual(verifyDatabase(result.preserved).head.seq, head.seq);
});

test("restauração recusa backup corrompido, manifesto adulterado ou ausente, sem mudar o destino", async (t) => {
  const dir = tempDir(t);
  const runtime = await start(dir);
  await populate(runtime.port);
  await runtime.close();
  const backupDir = tempDir(t, "agentes-bkp-");
  const backup = path.join(backupDir, "b.sqlite");
  const manifest = backupDatabase(dir, backup);

  const target = tempDir(t);
  const corrupted = path.join(backupDir, "c.sqlite");
  const bytes = readFileSync(backup);
  bytes[bytes.length - 100] = bytes[bytes.length - 100]! ^ 0xff;
  writeFileSync(corrupted, bytes);
  writeFileSync(manifestPathFor(corrupted), JSON.stringify(manifest));
  assert.throws(() => restoreDatabase(corrupted, target), (error: unknown) => error instanceof JournalError && error.code === "backup-checksum-mismatch");

  const wrongHead = path.join(backupDir, "h.sqlite");
  writeFileSync(wrongHead, readFileSync(backup));
  writeFileSync(manifestPathFor(wrongHead), JSON.stringify({ ...manifest, headHash: "a".repeat(64) }));
  assert.throws(() => restoreDatabase(wrongHead, target), (error: unknown) => error instanceof JournalError && error.code === "backup-head-mismatch");

  const noManifest = path.join(backupDir, "n.sqlite");
  writeFileSync(noManifest, readFileSync(backup));
  assert.throws(() => restoreDatabase(noManifest, target), (error: unknown) => error instanceof JournalError && error.code === "manifest-missing-or-invalid");
  assert.equal(existsSync(path.join(target, JOURNAL_FILE)), false, "nenhuma restauração parcial");
});

/** Grava operações forjadas com a cadeia RECALCULADA (atacante com acesso de escrita ao arquivo). */
function forge(dir: string, ops: readonly unknown[]): void {
  const journal = openJournal(dir);
  try {
    journal.commit(ops as never, () => {});
  } finally {
    journal.close();
  }
}

test("achado 3: cadeia recalculada com dados que a escrita recusaria → inicialização recusada", async (t) => {
  const validConv = { schemaVersion: "1.0", id: "conv_33333333-3333-4333-8333-333333333333", title: null, createdAt: "2026-12-23T12:00:00Z", updatedAt: "2026-12-23T12:00:00Z", messageCount: 0, lastTaskId: null };
  const forged: Array<[string, unknown[]]> = [
    ["conversa com id inválido", [{ op: "conversation", dto: { ...validConv, id: "../../conv;DROP" } }]],
    ["conversa com chave extra", [{ op: "conversation", dto: { ...validConv, injetado: "<img>" } }]],
    ["idempotência eterna", [{ op: "idempotency", key: "POST /api/conversations\u000044444444-4444-4444-8444-444444444444", hash: "a".repeat(64), response: {}, expiresAt: Number.MAX_SAFE_INTEGER }]],
    ["idempotência gigante", [{ op: "idempotency", key: "POST /api/conversations\u000044444444-4444-4444-8444-444444444444", hash: "a".repeat(64), response: "x".repeat(200 * 1024), expiresAt: clock + 60_000 }]],
    ["tarefa sem conversa", [{ op: "task", record: { id: "task_55555555-5555-4555-8555-555555555555", conversationId: validConv.id, state: "planned", version: -5, createdAt: "x", endedAt: null, titleRef: "x", children: [], assignments: [], plan: {} } }]],
    ["operação desconhecida", [{ op: "exec", cmd: "x" }]],
  ];
  for (const [label, ops] of forged) {
    const dir = tempDir(t);
    if (label === "operação desconhecida") {
      // `parseOp` recusa já na leitura da cadeia.
      forge(dir, ops);
      await assert.rejects(start(dir), (error: unknown) => error instanceof JournalError && error.code === "payload-invalid", label);
      continue;
    }
    forge(dir, ops);
    await assert.rejects(start(dir), RangeError, label);
  }
  // Controle positivo: a conversa válida forjada do mesmo jeito é aceita.
  const ok = tempDir(t);
  forge(ok, [{ op: "conversation", dto: validConv }]);
  const runtime = await start(ok);
  assert.equal(JSON.parse((await get(runtime.port, "/api/conversations")).body).items.length, 1);
  await runtime.close();
});

test("achado 1 (Alta): WAL/SHM órfãos no destino recusam restauração e abertura", async (t) => {
  const dir = tempDir(t);
  const runtime = await start(dir);
  await populate(runtime.port);
  await runtime.close();
  const backup = path.join(tempDir(t, "agentes-bkp-"), "b.sqlite");
  backupDatabase(dir, backup);
  for (const suffix of ["-wal", "-shm"]) {
    const target = tempDir(t);
    writeFileSync(path.join(target, `${JOURNAL_FILE}${suffix}`), "atacante");
    assert.throws(() => restoreDatabase(backup, target), (error: unknown) => error instanceof JournalError && error.code === "orphan-wal", suffix);
    assert.throws(() => openJournal(target), (error: unknown) => error instanceof JournalError && error.code === "orphan-wal", suffix);
    assert.equal(existsSync(path.join(target, JOURNAL_FILE)), false);
  }
});

test("achado 2: diretório de dados por junção, \\\\?\\, UNC ou dentro da raiz proibida é recusado antes de criar algo", (t) => {
  const fakeRepo = tempDir(t, "agentes-fake-repo-");
  const outside = tempDir(t, "agentes-out-");
  const junction = path.join(outside, "j");
  symlinkSync(fakeRepo, junction, "junction");
  const viaJunction = path.join(junction, "dados");
  assert.throws(() => openJournal(viaJunction, { forbiddenRoot: fakeRepo }), (error: unknown) => error instanceof JournalError && error.code === "data-dir-inside-repository");
  assert.equal(existsSync(path.join(fakeRepo, "dados")), false, "nada criado dentro da raiz proibida");
  assert.throws(() => openJournal(path.join(fakeRepo, "x"), { forbiddenRoot: fakeRepo }), JournalError);
  // Auditoria de 2026-12-28: `..dados` fica dentro da raiz; um irmão da raiz, não.
  assert.throws(() => openJournal(path.join(fakeRepo, "..dados"), { forbiddenRoot: fakeRepo }), (error: unknown) => error instanceof JournalError && error.code === "data-dir-inside-repository");
  assert.equal(existsSync(path.join(fakeRepo, "..dados")), false);
  assert.equal(isInsideRoot(path.join(path.dirname(fakeRepo), "irmao"), fakeRepo), false);
  for (const raw of ["\\\\?\\C:\\dados", "\\\\localhost\\C$\\dados", "\\\\.\\C:\\dados", "//server/share"]) {
    assert.throws(() => loadConfig({ AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_DATA_DIR: raw }), ConfigError, raw);
  }
  // Destino de backup dentro da raiz proibida e backup de diretório sem banco.
  const dir = tempDir(t);
  openJournal(dir).close();
  assert.throws(() => backupDatabase(dir, path.join(fakeRepo, "b.sqlite"), { forbiddenRoot: fakeRepo }), (error: unknown) => error instanceof JournalError && error.code === "backup-inside-repository");
  assert.throws(() => backupDatabase(tempDir(t), path.join(outside, "b.sqlite")), (error: unknown) => error instanceof JournalError && error.code === "database-missing");
});

test("ROLLBACK real do SQLite: exceção dentro da transação não grava a linha", (t) => {
  const dir = tempDir(t);
  const journal = openJournal(dir);
  journal.commit([{ op: "conversation", dto: { schemaVersion: "1.0", id: "conv_66666666-6666-4666-8666-666666666666", title: null, createdAt: "2026-12-23T12:00:00Z", updatedAt: "2026-12-23T12:00:00Z", messageCount: 0, lastTaskId: null } }], () => {});
  const head = journal.head();
  assert.throws(() => journal.commit([{ op: "conversation", dto: {} as never }], () => { throw new Error("falha na publicação"); }), /falha na publicação/);
  assert.deepEqual(journal.head(), head);
  journal.close();
  const reopened = openJournal(dir);
  t.after(() => reopened.close());
  assert.deepEqual([reopened.head(), reopened.takeOps().length], [head, 1]);
});

test("B4 (alternativa A): as operações da abertura são entregues uma vez e não ficam retidas no journal", (t) => {
  const dir = tempDir(t);
  const journal = openJournal(dir);
  assert.deepEqual(journal.takeOps(), []);
  journal.commit([{ op: "conversation", dto: { schemaVersion: "1.0", id: "conv_77777777-7777-4777-8777-777777777777", title: null, createdAt: "2026-12-23T12:00:00Z", updatedAt: "2026-12-23T12:00:00Z", messageCount: 0, lastTaskId: null } }], () => {});
  // Segunda entrega recusada: nada do histórico continua acessível pelo objeto de vida longa.
  assert.throws(() => journal.takeOps(), (error: unknown) => error instanceof JournalError && error.code === "ops-already-taken");
  assert.equal(Object.hasOwn(journal, "ops"), false, "nenhuma propriedade expõe o histórico");
  journal.close();
  const reopened = openJournal(dir);
  t.after(() => reopened.close());
  const ops = reopened.takeOps();
  assert.equal(ops.length, 1);
  assert.ok(Object.isFrozen(ops));
  assert.throws(() => reopened.takeOps(), /ops-already-taken/);
});

test("bloqueio exclusivo entre PROCESSOS reais", async (t) => {
  const dir = tempDir(t);
  const url = new URL("../src/storage/journal.ts", import.meta.url).href;
  const child = spawn(process.execPath, ["--input-type=module", "-e", `const { openJournal } = await import(${JSON.stringify(url)}); openJournal(${JSON.stringify(dir)}); console.log("pronto"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill());
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => (chunk.toString().includes("pronto") ? resolve() : undefined));
    child.on("exit", () => reject(new Error("filho saiu")));
  });
  assert.throws(() => openJournal(dir), (error: unknown) => error instanceof JournalError && error.code === "database-locked-or-unavailable");
  child.kill();
  await new Promise((resolve) => child.on("exit", resolve));
  openJournal(dir).close();
});

test("B1 (revisão de persistência): relógio que VOLTA (1 s, 1 h) não impede reiniciar; validade limitada a um TTL a partir de agora; recuo absurdo continua recusado", async (t) => {
  const key = "POST /api/conversations\u000066666666-6666-4666-8666-666666666666";
  for (const back of [1_000, 60 * 60 * 1000]) {
    const dir = tempDir(t);
    forge(dir, [{ op: "idempotency", key, hash: "a".repeat(64), response: {}, expiresAt: clock + 15 * 60 * 1000 }]);
    const saved = clock;
    clock -= back;
    try {
      const runtime = await start(dir);
      await runtime.close();
    } finally {
      clock = saved;
    }
  }
  const absurd = tempDir(t);
  forge(absurd, [{ op: "idempotency", key, hash: "a".repeat(64), response: {}, expiresAt: clock + 15 * 60 * 1000 + 25 * 60 * 60 * 1000 }]);
  await assert.rejects(start(absurd), RangeError);
});

test("B3 (revisão de persistência): falha na inicialização DEPOIS de abrir o journal o fecha — o mesmo diretório reabre em seguida", async (t) => {
  const dir = tempDir(t);
  const config = loadConfig(
    { AGENTES_RUNTIME_TOKEN: TEST_TOKEN, AGENTES_RUNTIME_PORT: "0", AGENTES_RUNTIME_DATA_DIR: dir, AGENTES_RUNTIME_CHAT_ENABLED: "true", AGENTES_RUNTIME_WRITE_TOKEN: WRITE_TOKEN },
    { allowEphemeralPort: true, heartbeatMs: 50 },
  );
  // Falha simulada numa construção posterior ao journal (gateway de modelos).
  const broken = { openai: { apiKey: { reveal: (): string => { throw new Error("falha simulada"); } } } } as never;
  await assert.rejects(startRuntime(config, { modelGateway: broken }), /falha simulada/);
  const runtime = await start(dir);
  t.after(() => runtime.close());
  assert.ok(runtime.journal !== null, "journal reaberto: a tentativa anterior não deixou o banco travado");
});

// ---------------------------------------------------------------------------
// CodeQL 5 (js/file-system-race), 2026-12-28: o backup não pode deixar conversas em caminho que
// outro processo controle. Antes da correção, um arquivo vazio plantado no destino recebia o banco
// inteiro, e um hardlink ou link simbólico o levava para fora ANTES de a conferência recusar.
// O "outro processo" age no ponto exato, trocando a função de `node:fs` por uma que age e delega.
// ---------------------------------------------------------------------------

const SECRET = "conversa-que-nao-pode-vazar";
const POSIX = process.platform !== "win32";

/** Diretório de dados com uma conversa cujo título é o segredo procurado depois. */
function secretData(t: TestContext): string {
  const dir = tempDir(t);
  const journal = openJournal(dir);
  journal.commit([{ op: "conversation", dto: { schemaVersion: "1.0", id: "conv_33333333-3333-4333-8333-333333333333", title: SECRET, createdAt: "2026-12-23T12:00:00Z", updatedAt: "2026-12-23T12:00:00Z", messageCount: 0, lastTaskId: null } }] as never, () => {});
  journal.close();
  return dir;
}

/** Arquivos (recursivo, sem seguir links) que contêm o segredo. */
function leaks(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return leaks(full);
    return entry.isFile() && readFileSync(full).includes(SECRET) ? [entry.name] : [];
  });
}

const stagesIn = (dir: string): string[] => fs.readdirSync(dir).filter((name) => name.startsWith(".backup-"));

/** Troca funções de `node:fs` durante `run` (os módulos veem a troca por `syncBuiltinESMExports`). */
function withFs<T>(overrides: Record<string, (...args: never[]) => unknown>, run: () => T): T {
  const target = fs as unknown as Record<string, unknown>;
  const saved = Object.fromEntries(Object.keys(overrides).map((name) => [name, target[name]]));
  Object.assign(target, overrides);
  syncBuiltinESMExports();
  try {
    return run();
  } finally {
    Object.assign(target, saved);
    syncBuiltinESMExports();
  }
}

/** Executa `act` uma vez, imediatamente antes de o backup criar `file`. */
function beforeCreating<T>(file: string, act: () => void, run: () => T): T {
  const open = fs.openSync;
  let done = false;
  return withFs({ openSync: ((...args: Parameters<typeof fs.openSync>) => {
    if (args[0] === file && !done) {
      done = true;
      act();
    }
    return open(...args);
  }) as never }, () => {
    const result = run();
    assert.ok(done, "o ataque aconteceu");
    return result;
  });
}

const refusedWith = (code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof JournalError, String(error));
  assert.equal(error.code, code);
  return true;
};

test("CodeQL 5: destino plantado (vazio, hardlink, link simbólico) nunca recebe um byte das conversas", (t) => {
  const plants: Record<string, (file: string, external: string) => void> = {
    "arquivo vazio": (file) => writeFileSync(file, ""),
    "hardlink para arquivo alheio": (file, external) => (writeFileSync(external, ""), fs.linkSync(external, file)),
    "link simbólico para arquivo vazio": (file, external) => (writeFileSync(external, ""), symlinkSync(external, file, "file")),
    "link simbólico pendente": (file, external) => symlinkSync(external, file, "file"),
  };
  for (const [name, plant] of Object.entries(plants)) {
    const data = secretData(t);
    const shared = tempDir(t, "agentes-bkp-");
    const outside = tempDir(t, "agentes-alheio-");
    const dest = path.join(shared, "b.sqlite");
    let planted = true;
    const attack = (): void => {
      try {
        plant(dest, path.join(outside, "alvo.bin"));
      } catch (error) {
        // Windows sem privilégio não cria link simbólico de arquivo; o caso roda no CI (Linux).
        if (POSIX || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
        planted = false;
      }
    };
    beforeCreating(dest, attack, () => {
      try {
        backupDatabase(data, dest);
      } catch (error) {
        assert.ok(planted, String(error));
        refusedWith("backup-exists")(error);
        return;
      }
      assert.equal(planted, false, `${name}: aceito`);
      rmSync(dest);
    });
    if (planted) assert.deepEqual([leaks(shared), leaks(outside), fs.readdirSync(shared)], [[], [], ["b.sqlite"]], name);
    else t.diagnostic(`${name}: não testado neste Windows (sem privilégio para criar o link)`);
    assert.deepEqual(stagesIn(data), [], `${name}: preparo removido`);
  }
});

test("CodeQL 5: arquivo final trocado ou ligado a outro nome durante a gravação → recusado, e a cópia desviada fica vazia", (t) => {
  for (const attack of ["troca", "hardlink"] as const) {
    const data = secretData(t);
    const shared = tempDir(t, "agentes-bkp-");
    const dest = path.join(shared, "b.sqlite");
    const stolen = path.join(shared, "desviado.sqlite");
    const sync = fs.fsyncSync;
    let written = false;
    withFs({ fsyncSync: ((fd: number) => {
      sync(fd);
      if (written) return;
      written = true;
      assert.ok(readFileSync(dest).includes(SECRET), "os dados já estavam no arquivo: o ataque é no pior momento");
      if (attack === "hardlink") fs.linkSync(dest, stolen);
      else {
        fs.renameSync(dest, stolen);
        writeFileSync(dest, "do atacante");
      }
    }) as never }, () => assert.throws(() => backupDatabase(data, dest), refusedWith("backup-destination-changed")));
    assert.ok(written);
    assert.equal(readFileSync(stolen, "utf8"), "", `${attack}: esvaziado pelo descritor`);
    assert.equal(existsSync(dest) ? readFileSync(dest, "utf8") : null, attack === "troca" ? "do atacante" : null, "só o nosso arquivo é apagado");
    assert.equal(existsSync(manifestPathFor(dest)), false);
    assert.deepEqual([leaks(shared), stagesIn(data)], [[], []]);
  }
});

test("CodeQL 5: o SQLite só grava na pasta privada; falha do VACUUM, da publicação e do manifesto não deixam dados nem temporários", (t) => {
  const make = fs.mkdtempSync;
  const run = (overrides: Record<string, (...args: never[]) => unknown>, code: string, prepare: (dest: string) => void = () => {}): void => {
    const data = secretData(t);
    const shared = tempDir(t, "agentes-bkp-");
    const dest = path.join(shared, "b.sqlite");
    prepare(dest);
    const before = fs.readdirSync(shared);
    withFs(overrides, () => assert.throws(() => backupDatabase(data, dest), refusedWith(code)));
    assert.deepEqual([fs.readdirSync(shared), leaks(shared), stagesIn(data)], [before, [], []], code);
  };
  // VACUUM: o arquivo de preparo já existe e não está vazio.
  run({ mkdtempSync: ((prefix: string) => {
    const stage = make(prefix);
    writeFileSync(path.join(stage, "backup.sqlite"), "ocupado");
    return stage;
  }) as never }, "backup-failed");
  // Publicação: erro de disco depois de gravar os dados.
  run({ fsyncSync: (() => {
    throw Object.assign(new Error("disco cheio"), { code: "ENOSPC" });
  }) as never }, "backup-publish-failed");
  // Manifesto já existente: o banco reservado antes dele é desfeito.
  run({}, "backup-exists", (dest) => writeFileSync(manifestPathFor(dest), "de outra pessoa"));

  // Enquanto o SQLite trabalha, a pasta de destino continua vazia e o preparo está nos dados.
  const data = secretData(t);
  const shared = tempDir(t, "agentes-bkp-");
  const dest = path.join(shared, "b.sqlite");
  beforeCreating(dest, () => {
    assert.deepEqual(fs.readdirSync(shared), []);
    assert.equal(stagesIn(data).length, 1);
    if (POSIX) assert.equal(fs.statSync(path.join(data, stagesIn(data)[0]!)).mode & 0o777, 0o700);
  }, () => backupDatabase(data, dest));
  assert.deepEqual(stagesIn(data), []);

  // Limpeza impossível: o erro aparece, nunca silêncio.
  const stuck = secretData(t);
  withFs({ rmSync: (() => {
    throw new Error("preso");
  }) as never }, () => assert.throws(() => backupDatabase(stuck, path.join(tempDir(t, "agentes-bkp-"), "c.sqlite")), refusedWith("backup-cleanup-failed")));
});

test("CodeQL 5: o backup final é íntegro e corresponde ao manifesto byte a byte", (t) => {
  const data = secretData(t);
  const dest = path.join(tempDir(t, "agentes-bkp-"), "b.sqlite");
  const manifest = backupDatabase(data, dest);
  const bytes = readFileSync(dest);
  assert.ok(bytes.includes(SECRET), "o backup contém a conversa");
  assert.deepEqual([bytes.length, createHash("sha256").update(bytes).digest("hex")], [manifest.bytes, manifest.sha256]);
  assert.deepEqual(JSON.parse(readFileSync(manifestPathFor(dest), "utf8")), { ...manifest });
  assert.deepEqual(verifyDatabase(dest).head, { seq: manifest.headSeq, hash: manifest.headHash });
});

test("CodeQL 5 (POSIX): backup, manifesto e banco restaurado são 0600 com qualquer umask; permissão frouxa é recusada antes dos dados", { skip: POSIX ? false : "o modo POSIX não representa a ACL do Windows" }, (t) => {
  const mode = (file: string): number => fs.statSync(file).mode & 0o777;
  const data = secretData(t);
  const shared = tempDir(t, "agentes-bkp-");
  const dest = path.join(shared, "b.sqlite");
  const previous = process.umask(0);
  try {
    backupDatabase(data, dest);
  } finally {
    process.umask(previous);
  }
  assert.deepEqual([mode(dest), mode(manifestPathFor(dest))], [0o600, 0o600]);
  // Backup antigo, 0644: o banco restaurado não herda o modo.
  fs.chmodSync(dest, 0o644);
  const restored = tempDir(t);
  restoreDatabase(dest, restored);
  assert.equal(mode(path.join(restored, JOURNAL_FILE)), 0o600);

  // Arquivo final que aparece com 0644 (sistema de arquivos que ignora o modo pedido).
  const loose = path.join(shared, "frouxo.sqlite");
  const open = fs.openSync;
  const write = fs.writeFileSync;
  let wrote = false;
  withFs({
    openSync: ((...args: Parameters<typeof fs.openSync>) => {
      const fd = open(...args);
      if (args[0] === loose) fs.fchmodSync(fd, 0o644);
      return fd;
    }) as never,
    writeFileSync: ((...args: Parameters<typeof fs.writeFileSync>) => {
      wrote = true;
      write(...args);
    }) as never,
  }, () => assert.throws(() => backupDatabase(data, loose), refusedWith("backup-permissions")));
  assert.deepEqual([wrote, existsSync(loose)], [false, false], "recusado antes de escrever");

  // Diretório de dados gravável por outros: a pasta de preparo poderia ser trocada.
  fs.chmodSync(data, 0o777);
  assert.throws(() => backupDatabase(data, path.join(shared, "d.sqlite")), refusedWith("data-dir-permissions"));
  assert.deepEqual([existsSync(path.join(shared, "d.sqlite")), stagesIn(data)], [false, []]);
});

/** Mata um processo real (SIGKILL) na N-ésima chamada de `fn` de `node:fs` durante `call`. */
async function killedDuring(fn: string, nth: number, call: string, args: readonly string[]): Promise<void> {
  const url = pathToFileURL(path.join(DEFAULT_REPO_ROOT, "apps/runtime/src/storage/journal.ts")).href;
  const script = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const m = await import(${JSON.stringify(url)}); const real = fs[${JSON.stringify(fn)}]; let left = ${nth};
    fs[${JSON.stringify(fn)}] = (...a) => { if (--left === 0) { fs.writeSync(1, "no meio"); process.kill(process.pid, "SIGKILL"); for (;;); } return real(...a); };
    syncBuiltinESMExports(); const a = process.argv.slice(1); ${call}; process.exit(7);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, ...args], { stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
  const code = await new Promise((resolve) => child.once("close", resolve));
  // O marcador sai imediatamente antes do sinal; no Windows o código de saída não distingue os casos.
  assert.deepEqual([said, code === 7], ["no meio", false], "o processo morreu no ponto escolhido");
}

const later = { now: () => new Date(Date.now() + 2 * LEFTOVER_MIN_AGE_MS) };
const summary = (dir: string, options = {}): string[] => sweepLeftovers(dir, { ...later, ...options }).map((item) => `${item.status} ${item.reason}`);

test("sobras: backup morto no meio deixa uma cópia em claro; só sai a pedido, depois do prazo, e o banco fica intacto", async (t) => {
  const data = secretData(t);
  const dest = path.join(tempDir(t, "agentes-bkp-"), "b.sqlite");
  // Morre ao criar o arquivo final: a cópia do preparo está completa.
  // A primeira abertura é a do marcador de restauração, ausente (CodeQL 14).
  await killedDuring("openSync", 2, "m.backupDatabase(a[0], a[1])", [data, dest]);
  assert.equal(stagesIn(data).length, 1);
  assert.ok(leaks(path.join(data, stagesIn(data)[0]!)).length === 1, "a sobra contém as conversas");
  const head = verifyDatabase(path.join(data, JOURNAL_FILE)).head;
  // Recente, ou com o relógio atrasado: fica, mesmo com pedido de remoção.
  assert.deepEqual(sweepLeftovers(data, { remove: true }).map((item) => item.reason), ["recent"]);
  assert.deepEqual(summary(data, { remove: true, now: () => new Date(0) }), ["kept recent"]);
  // Sem pedido, só relata.
  assert.deepEqual(summary(data), ["removable duplicate"]);
  assert.equal(stagesIn(data).length, 1);
  assert.deepEqual(summary(data, { remove: true }), ["removed duplicate"]);
  assert.deepEqual([stagesIn(data), summary(data)], [[], []]);
  assert.deepEqual(verifyDatabase(path.join(data, JOURNAL_FILE)).head, head);
  // Preparo morto antes de o SQLite terminar: vazio ou truncado.
  fs.mkdirSync(path.join(data, ".backup-aaaaaa"), { mode: 0o700 });
  for (const [name, bytes] of [["bbbbbb", Buffer.alloc(0)], ["cccccc", Buffer.alloc(8192)], ["dddddd", readFileSync(path.join(data, JOURNAL_FILE)).subarray(0, 6000)]] as const) {
    fs.mkdirSync(path.join(data, `.backup-${name}`), { mode: 0o700 });
    writeFileSync(path.join(data, `.backup-${name}`, "backup.sqlite"), bytes);
  }
  // Conferir não escreve nada ao lado da cópia (um banco em modo WAL ganharia -wal e -shm).
  assert.deepEqual(summary(data), Array(4).fill("removable incomplete"));
  assert.deepEqual(fs.readdirSync(path.join(data, ".backup-dddddd")), ["backup.sqlite"]);
  assert.deepEqual(summary(data, { remove: true }), Array(4).fill("removed incomplete"));
});

test("sobras: backup em andamento e runtime aberto bloqueiam a limpeza", (t) => {
  const data = secretData(t);
  const dest = path.join(tempDir(t, "agentes-bkp-"), "b.sqlite");
  let tried = 0;
  // Do preparo já conferido até a gravação do destino, o bloqueio continua com o backup.
  beforeCreating(dest, () => {
    assert.throws(() => sweepLeftovers(data, { ...later, remove: true }), refusedWith("database-locked-or-unavailable"));
    tried += 1;
  }, () => backupDatabase(data, dest));
  assert.equal(tried, 1);
  assert.deepEqual(verifyDatabase(dest).rows, 1);
  const open = openJournal(data);
  assert.throws(() => sweepLeftovers(data, later), refusedWith("database-locked-or-unavailable"));
  open.close();
});

test("sobras: cópia de outra história, nomes, conteúdo e links inesperados ficam; o alvo do link não é tocado", (t) => {
  const data = secretData(t);
  const outside = tempDir(t, "agentes-fora-");
  writeFileSync(path.join(outside, "backup.sqlite"), "");
  const stage = (name: string): string => {
    const dir = path.join(data, name);
    fs.mkdirSync(dir, { mode: 0o700 });
    return dir;
  };
  // Backup íntegro de OUTRO banco: pode ser a única cópia.
  const other = tempDir(t);
  const journal = openJournal(other);
  journal.commit([{ op: "conversation", dto: {} }] as never, () => {});
  journal.close();
  const otherBackup = path.join(tempDir(t, "agentes-bkp-"), "o.sqlite");
  backupDatabase(other, otherBackup);
  fs.copyFileSync(otherBackup, path.join(stage(".backup-aaaaaa"), "backup.sqlite"));
  fs.copyFileSync(otherBackup, path.join(data, ".restore-0123456789abcdef.sqlite"));
  // Arquivo a mais, hardlink, nome fora do formato e junção para fora.
  const extra = stage(".backup-bbbbbb");
  writeFileSync(path.join(extra, "backup.sqlite"), "");
  writeFileSync(path.join(extra, "anotacoes.txt"), "de uma pessoa");
  fs.linkSync(path.join(outside, "backup.sqlite"), path.join(stage(".backup-cccccc"), "backup.sqlite"));
  symlinkSync(outside, path.join(data, ".backup-dddddd"), "junction");
  stage(".backup-meus-dados");
  writeFileSync(path.join(data, ".restore-antigo.sqlite"), "");
  const before = fs.readdirSync(data).filter((name) => name.startsWith(".")).sort();
  assert.deepEqual(sweepLeftovers(data, { ...later, remove: true }).map((item) => [item.name, item.status, item.reason]), [
    [".backup-aaaaaa", "kept", "other-history"],
    [".backup-bbbbbb", "kept", "unexpected"],
    [".backup-cccccc", "kept", "unexpected"],
    [".backup-dddddd", "kept", "unexpected"],
    [".backup-meus-dados", "kept", "unexpected"],
    [".restore-0123456789abcdef.sqlite", "kept", "other-history"],
    [".restore-antigo.sqlite", "kept", "unexpected"],
  ]);
  assert.deepEqual(fs.readdirSync(data).filter((name) => name.startsWith(".")).sort(), before);
  assert.deepEqual([fs.readdirSync(outside), fs.readdirSync(extra).length], [["backup.sqlite"], 2]);
});

test("sobras: remoção que falha é relatada e não impede as outras", (t) => {
  const data = secretData(t);
  for (const name of [".backup-aaaaaa", ".backup-bbbbbb"]) {
    fs.mkdirSync(path.join(data, name), { mode: 0o700 });
    writeFileSync(path.join(data, name, "backup.sqlite"), "");
  }
  const unlink = fs.unlinkSync;
  const statuses = withFs({ unlinkSync: ((file: string) => {
    if (file.includes("aaaaaa")) throw new Error("preso");
    unlink(file);
  }) as never }, () => summary(data, { remove: true }));
  assert.deepEqual(statuses, ["failed incomplete", "removed incomplete"]);
  assert.deepEqual(stagesIn(data), [".backup-aaaaaa"]);
});

test("restauração morta entre as duas renomeações: o runtime recusa abrir em vez de criar um banco vazio; repetir a restauração recupera", async (t) => {
  const data = secretData(t);
  const backup = path.join(tempDir(t, "agentes-bkp-"), "b.sqlite");
  const { headSeq, headHash } = backupDatabase(data, backup);
  // Renomeações: 1 = marcador, 2 = banco atual preservado, 3 = cópia no lugar.
  await killedDuring("renameSync", 3, "m.restoreDatabase(a[0], a[1], { replace: true })", [backup, data]);
  assert.equal(existsSync(path.join(data, JOURNAL_FILE)), false, "o banco atual já tinha saído do lugar");
  assert.throws(() => openJournal(data), refusedWith("restore-interrupted"));
  assert.throws(() => sweepLeftovers(data, { ...later, remove: true }), refusedWith("database-missing"));
  assert.equal(existsSync(path.join(data, JOURNAL_FILE)), false, "nada foi criado");
  restoreDatabase(backup, data);
  assert.deepEqual(verifyDatabase(path.join(data, JOURNAL_FILE)).head, { seq: headSeq, hash: headHash });
  // Com o banco de volta, a cópia da tentativa morta é só uma duplicata.
  assert.deepEqual(summary(data, { remove: true }), ["removed duplicate"]);
  openJournal(data).close();
  assert.equal(fs.readdirSync(data).filter((name) => name.includes(".replaced-")).length, 1, "o banco anterior continua preservado");
});

/** Backup de `data` com data de três horas atrás: no Windows, a cópia da restauração herda essa data. */
function agedBackup(t: TestContext, data: string): { backup: string; head: { seq: number; hash: string } } {
  const backup = path.join(tempDir(t, "agentes-bkp-"), "b.sqlite");
  const { headSeq, headHash } = backupDatabase(data, backup);
  const old = new Date(Date.now() - 3 * LEFTOVER_MIN_AGE_MS);
  fs.utimesSync(backup, old, old);
  return { backup, head: { seq: headSeq, hash: headHash } };
}
const headOf = (data: string): { seq: number; hash: string } => {
  const journal = openJournal(data);
  try {
    return journal.head();
  } finally {
    journal.close();
  }
};
const hidden = (data: string): string[] => fs.readdirSync(data).filter((name) => name.startsWith("."));
const COPY = ".restore-0123456789abcdef.sqlite";

test("sobras: cópia recém-criada com data de conteúdo antiga é recente; abandonada de fato, sai", (t) => {
  const data = secretData(t);
  const { backup } = agedBackup(t, data);
  const copy = path.join(data, COPY);
  fs.copyFileSync(backup, copy);
  // No Windows a própria cópia já herda a data; no Linux, só com `utimes`.
  const old = new Date(Date.now() - 3 * LEFTOVER_MIN_AGE_MS);
  fs.utimesSync(copy, old, old);
  assert.ok(Date.now() - fs.statSync(copy).mtimeMs > LEFTOVER_MIN_AGE_MS);
  assert.deepEqual(sweepLeftovers(data, { remove: true }).map((item) => `${item.status} ${item.reason}`), ["kept recent"]);
  assert.ok(existsSync(copy));
  assert.deepEqual(summary(data, { remove: true }), ["removed duplicate"]);
});

test("sobras: arquivo alterado entre a conferência e a remoção fica", (t) => {
  const data = secretData(t);
  const copy = path.join(data, COPY);
  writeFileSync(copy, "");
  const lstat = fs.lstatSync;
  let calls = 0;
  const result = withFs({ lstatSync: ((...args: Parameters<typeof fs.lstatSync>) => {
    const stats = lstat(...args);
    // Terceira leitura sem bigint: a do tamanho, que decide "incompleta".
    if (args[0] === copy && args[1] === undefined && (calls += 1) === 3) writeFileSync(copy, "alguém gravou aqui");
    return stats;
  }) as never }, () => summary(data, { remove: true }));
  assert.deepEqual([calls, result, readFileSync(copy, "utf8")], [3, ["kept unexpected"], "alguém gravou aqui"]);
});

/** Restauração num processo real, parada antes da N-ésima chamada de `fn`, enquanto `during` roda aqui. */
async function pausedRestore(t: TestContext, fn: string, nth: number, args: readonly [string, string], during: () => void | Promise<void>): Promise<string> {
  const go = path.join(tempDir(t, "agentes-sinal-"), "siga");
  const url = pathToFileURL(path.join(DEFAULT_REPO_ROOT, "apps/runtime/src/storage/journal.ts")).href;
  const script = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const m = await import(${JSON.stringify(url)}); const real = fs[${JSON.stringify(fn)}], exists = fs.existsSync; let left = ${nth};
    fs[${JSON.stringify(fn)}] = (...a) => { if (--left === 0) { fs.writeSync(1, "parado;"); while (!exists(process.argv[3])) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } return real(...a); };
    syncBuiltinESMExports();
    try { m.restoreDatabase(process.argv[1], process.argv[2], { replace: true }); fs.writeSync(1, "ok"); } catch (error) { fs.writeSync(1, String(error.message)); }`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, ...args, go], { stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  const closed = new Promise((resolve) => child.once("close", resolve));
  const paused = new Promise<void>((resolve) => child.stdout.on("data", (chunk: Buffer) => {
    said += chunk.toString("utf8");
    if (said.startsWith("parado;")) resolve();
  }));
  await Promise.race([paused, closed]);
  try {
    assert.equal(said, "parado;", "a restauração chegou ao ponto escolhido");
    await during();
  } finally {
    writeFileSync(go, "");
    await closed;
  }
  return said.slice("parado;".length);
}

// Pontos: cópia criada; cópia conferida, antes de tirar o banco do lugar; sem banco no lugar.
for (const [fn, nth, where] of [["writeFileSync", 2, "cópia recém-criada"], ["renameSync", 2, "antes da troca"], ["renameSync", 3, "sem banco no lugar"]] as const) {
  test(`restauração em andamento (${where}): limpeza, runtime, backup e outra restauração são recusados, e ela termina`, async (t) => {
    const data = secretData(t);
    const { backup, head } = agedBackup(t, data);
    const outcome = await pausedRestore(t, fn, nth, [backup, data], async () => {
      const before = fs.readdirSync(data).sort();
      const busy = /database-locked-or-unavailable|database-missing/;
      assert.throws(() => sweepLeftovers(data, { ...later, remove: true }), busy);
      assert.throws(() => sweepLeftovers(data, { remove: true }), busy);
      assert.throws(() => backupDatabase(data, path.join(tempDir(t, "agentes-bkp-"), "x.sqlite")), busy);
      assert.throws(() => restoreDatabase(backup, data, { replace: true }), busy);
      await assert.rejects(start(data), /database-locked-or-unavailable/);
      assert.deepEqual(fs.readdirSync(data).sort(), before, "nada foi criado nem apagado");
    });
    assert.equal(outcome, "ok");
    assert.deepEqual([headOf(data), hidden(data)], [head, []]);
  });
}

test("restauração morta em qualquer ponto: o runtime abre com os dados ou recusa; nunca com um banco vazio", async (t) => {
  for (const replace of [true, false]) {
    for (const [fn, nth] of [["writeFileSync", 1], ["renameSync", 1], ["writeFileSync", 2], ["renameSync", 2], ["renameSync", 3]] as const) {
      if (!replace && nth === 3) continue; // sem banco anterior há uma renomeação a menos
      const where = `${replace ? "com" : "sem"} banco anterior, ${fn} ${nth}`;
      const source = secretData(t);
      const { backup, head } = agedBackup(t, source);
      const data = replace ? source : tempDir(t);
      await killedDuring(fn, nth, "m.restoreDatabase(a[0], a[1], { replace: true })", [backup, data]);
      if (existsSync(path.join(data, JOURNAL_FILE))) {
        assert.deepEqual(headOf(data), head, where);
      } else {
        await assert.rejects(start(data), /restore-interrupted/, where);
        assert.equal(existsSync(path.join(data, JOURNAL_FILE)), false, `${where}: nada foi criado`);
      }
      restoreDatabase(backup, data, { replace: true });
      assert.deepEqual(headOf(data), head, `${where}: repetir resolve`);
      assert.ok(!existsSync(path.join(data, RESTORE_MARKER)), where);
    }
  }
});

test("restauração: cópia removida, trocada ou alterada antes da troca é recusada com o banco atual intacto", (t) => {
  const attacks: Record<string, (copy: string) => void> = {
    removida: (copy) => fs.unlinkSync(copy),
    trocada: (copy) => {
      fs.renameSync(copy, `${copy}.fora`);
      fs.copyFileSync(`${copy}.fora`, copy);
    },
    alterada: (copy) => fs.appendFileSync(copy, "x"),
  };
  for (const [name, attack] of Object.entries(attacks)) {
    const data = secretData(t);
    const { backup, head } = agedBackup(t, data);
    // A versão da cópia é lida duas vezes: antes da conferência e antes da troca. O ataque vem entre as duas.
    const lstat = fs.lstatSync;
    let reads = 0;
    withFs({ lstatSync: ((...args: Parameters<typeof fs.lstatSync>) => {
      const file = String(args[0]);
      if (/\.restore-[0-9a-f]{16}\.sqlite$/.test(file) && args[1]?.bigint === true && existsSync(`${file}.fora`) === false) {
        reads += 1;
        // 1 = reserva conferida na gravação; 2 = versão registrada; 3 = conferência antes da troca.
        if (reads === 3) attack(file);
      }
      return lstat(...args);
    }) as never }, () => assert.throws(() => restoreDatabase(backup, data, { replace: true }), refusedWith("restore-copy-changed"), name));
    assert.deepEqual(headOf(data), head, name);
    assert.ok(!fs.readdirSync(data).some((entry) => entry.includes(".replaced-") || entry === RESTORE_MARKER), name);
  }
});

test("restauração: troca que falha é desfeita; se nem isso der, o runtime recusa iniciar e nada é perdido", async (t) => {
  const rename = fs.renameSync;
  const failing = (from: number, to: number) => {
    let calls = 0;
    return { renameSync: ((...args: Parameters<typeof fs.renameSync>) => {
      calls += 1;
      if (calls >= from && calls <= to) throw Object.assign(new Error("preso"), { code: "EPERM" });
      rename(...args);
    }) as never };
  };
  const data = secretData(t);
  const { backup, head } = agedBackup(t, data);
  withFs(failing(3, 3), () => assert.throws(() => restoreDatabase(backup, data, { replace: true }), refusedWith("restore-failed")));
  assert.deepEqual([headOf(data), hidden(data)], [head, []], "voltou ao estado anterior, sem cópia sobrando");

  // Conteúdo trocado no último instante: a conferência final reprova e o banco anterior volta.
  let moves = 0;
  withFs({ renameSync: ((from: string, to: string) => {
    rename(from, to);
    if ((moves += 1) === 3) writeFileSync(to, "não é um banco");
  }) as never }, () => assert.throws(() => restoreDatabase(backup, data, { replace: true }), refusedWith("restored-content-mismatch")));
  // O arquivo que outro alterou não é mais a nossa cópia: fica para uma pessoa olhar.
  assert.equal(headOf(data).hash, head.hash);
  assert.deepEqual(hidden(data).map((name) => readFileSync(path.join(data, name), "utf8")), ["não é um banco"]);

  withFs(failing(3, 9), () => assert.throws(() => restoreDatabase(backup, data, { replace: true }), refusedWith("restore-interrupted")));
  await assert.rejects(start(data), /restore-interrupted/);
  // Mesmo sem o marcador e sem a cópia, o banco anterior preservado basta para recusar; 0 byte também não vale.
  for (const name of hidden(data)) fs.unlinkSync(path.join(data, name));
  await assert.rejects(start(data), /restore-interrupted/);
  assert.equal(existsSync(path.join(data, JOURNAL_FILE)), false);
  writeFileSync(path.join(data, JOURNAL_FILE), "");
  await assert.rejects(start(data), /restore-interrupted/);
  fs.unlinkSync(path.join(data, JOURNAL_FILE));
  assert.deepEqual(verifyDatabase(path.join(data, fs.readdirSync(data).find((name) => name.includes(".replaced-"))!)).head, head, "o anterior continua íntegro");
  restoreDatabase(backup, data);
  assert.deepEqual(headOf(data), head);
});

test("restauração que falha num diretório sem banco: o runtime recusa iniciar até uma restauração terminar", async (t) => {
  const { backup, head } = agedBackup(t, secretData(t));
  const broken = path.join(tempDir(t, "agentes-bkp-"), "b.sqlite");
  fs.copyFileSync(manifestPathFor(backup), manifestPathFor(broken));
  writeFileSync(broken, readFileSync(backup).subarray(0, 5000));
  const data = tempDir(t);
  assert.throws(() => restoreDatabase(broken, data), refusedWith("backup-checksum-mismatch"));
  await assert.rejects(start(data), /restore-interrupted/);
  assert.deepEqual([existsSync(path.join(data, JOURNAL_FILE)), hidden(data)], [false, [RESTORE_MARKER]]);
  restoreDatabase(backup, data);
  assert.deepEqual([headOf(data), hidden(data)], [head, []]);
  // Marcador vazio (formato de `a3653f5`) não diz que banco esperar: ninguém segue e ele não é apagado (PD-20).
  writeFileSync(path.join(data, RESTORE_MARKER), "");
  assert.throws(() => headOf(data), refusedWith("restore-marker-legacy"));
  assert.throws(() => summary(data, { remove: true }), refusedWith("restore-marker-legacy"));
  assert.deepEqual(hidden(data), [RESTORE_MARKER]);
});
