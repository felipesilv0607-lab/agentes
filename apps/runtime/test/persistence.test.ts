/**
 * Bloco 7 (ADR 0007, proposta): journal SQLite. Recuperação após reinício,
 * atomicidade com a Unit of Work, somente acréscimo, cadeia de hash, migrações,
 * bloqueio exclusivo, backup e restauração. Bancos sempre em diretório temporário
 * fora do repositório.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import type { TestContext } from "node:test";

import { startRuntime } from "../src/app.ts";
import type { RunningRuntime } from "../src/app.ts";
import { createConversationStore } from "../src/chat/conversationStore.ts";
import { ConfigError, DEFAULT_REPO_ROOT, loadConfig } from "../src/config.ts";
import { createInMemoryEventStore } from "../src/events/eventStore.ts";
import type { StoredEvent } from "../src/events/eventStore.ts";
import { backupDatabase, JOURNAL_FILE, JournalError, manifestPathFor, openJournal, restoreDatabase, verifyDatabase } from "../src/storage/journal.ts";
import type { JournalCommitter } from "../src/storage/journal.ts";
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
  for (const dir of ["dados", "./dados", `${tmpdir()}\u0000x`, DEFAULT_REPO_ROOT, path.join(DEFAULT_REPO_ROOT, "data"), path.join(DEFAULT_REPO_ROOT, "apps", "runtime", ".data")]) {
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
    const { staged } = conversations.stageCreate({ id: "conv_00000000000000000000000001", title: "x", createdAt: "2026-12-23T12:00:00.000Z" });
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
  const stored = (sequence: number, status: "accepted" | "pending", overrides: Record<string, unknown> = {}): StoredEvent => ({ sequence, recordedAt: "2026-12-23T12:00:00.000Z", status, event: validEvent(overrides) as unknown as StoredEvent["event"] });
  assert.throws(() => createInMemoryEventStore({ maxEvents: 10, initial: [{ stored: stored(2, "accepted"), origin: "append" }] }), RangeError);
  assert.throws(() => createInMemoryEventStore({ maxEvents: 10, initial: [{ stored: stored(1, "pending"), origin: "append" }] }), RangeError);
  assert.throws(() => createInMemoryEventStore({ maxEvents: 0, initial: [{ stored: stored(1, "accepted"), origin: "append" }] }), RangeError);
  assert.throws(() => createInMemoryEventStore({ maxEvents: 10, initial: [{ stored: stored(1, "accepted", { event_type: 7 }), origin: "append" }] }));
  const dto = { schemaVersion: "1.0" as const, id: "conv_00000000000000000000000001", title: null, createdAt: "2026-12-23T12:00:00.000Z", updatedAt: "2026-12-23T12:00:00.000Z", messageCount: 2, lastTaskId: null };
  const message = (seq: number) => ({ schemaVersion: "1.0" as const, id: `msg_${seq}`, conversationId: dto.id, seq, author: "user" as const, text: "x", createdAt: dto.createdAt, taskId: null });
  assert.throws(() => createConversationStore({ conversations: [dto], messages: [message(1)] }), RangeError, "messageCount diverge");
  assert.throws(() => createConversationStore({ conversations: [dto], messages: [message(1), message(3)] }), RangeError, "seq com lacuna");
  assert.throws(() => createConversationStore({ conversations: [], messages: [message(1)] }), RangeError, "conversa inexistente");
  assert.equal(createConversationStore({ conversations: [dto], messages: [message(1), message(2)] }).messages(dto.id).length, 2);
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
