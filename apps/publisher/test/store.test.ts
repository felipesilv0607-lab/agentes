import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { parsePublicSnapshot, parsePublicSnapshotIndex } from "../../../packages/contracts/src/index.ts";
import { buildPublicSnapshot } from "../src/build.ts";
import { PublisherError } from "../src/config.ts";
import { CONFIRMATION_WORD, publishToDataRepo, validateTarget } from "../src/publish.ts";
import { readRegular, sha256, storeSnapshot } from "../src/store.ts";
import { collected, IDS, storedEvent, tempDir } from "./helpers.ts";

const build = (iso: string, events = 0) => buildPublicSnapshot(collected({ events: Array.from({ length: events }, (_, i) => storedEvent(i + 1)) }), { now: new Date(iso) }).serialized;

test("grava latest, snapshot histórico e índice; histórico acumula do mais recente para o mais antigo", (t) => {
  const out = tempDir(t);
  storeSnapshot(out, build("2026-11-24T10:00:00Z"), IDS);
  const second = build("2026-11-24T11:02:00Z", 3);
  const result = storeSnapshot(out, second, IDS);
  assert.equal(result.snapshotPath, "snapshots/2026/11/20261124T110000Z.json");
  assert.equal(readFileSync(path.join(out, "latest.json"), "utf8"), second);
  assert.equal(readFileSync(path.join(out, ...result.snapshotPath.split("/")), "utf8"), second);
  const index = parsePublicSnapshotIndex(JSON.parse(readFileSync(path.join(out, "index.json"), "utf8")));
  assert.deepEqual(index.entries.map((e) => [e.publishedAt, e.eventsTotal]), [["2026-11-24T11:00:00Z", 3], ["2026-11-24T10:00:00Z", 0]]);
  assert.equal(index.entries[0]?.sha256, sha256(second));
  assert.deepEqual(readdirSync(out).sort(), ["index.json", "latest.json", "snapshots"]);
});

test("mesma janela de 5 minutos substitui a entrada, sem duplicar o histórico", (t) => {
  const out = tempDir(t);
  storeSnapshot(out, build("2026-11-24T10:00:10Z"), IDS);
  storeSnapshot(out, build("2026-11-24T10:04:50Z", 1), IDS);
  const index = parsePublicSnapshotIndex(JSON.parse(readFileSync(path.join(out, "index.json"), "utf8")));
  assert.equal(index.entries.length, 1);
  assert.equal(index.entries[0]?.eventsTotal, 1);
});

test("falha fechada: snapshot inválido, chave desconhecida, __proto__ ou grande demais não substituem o último válido", (t) => {
  const out = tempDir(t);
  const valid = build("2026-11-24T10:00:00Z");
  storeSnapshot(out, valid, IDS);
  const before = readFileSync(path.join(out, "index.json"), "utf8");
  const parsed = JSON.parse(valid);
  const invalid = [
    "{",
    JSON.stringify({ ...parsed, extra: 1 }),
    JSON.stringify(parsed).replace('"kind"', '"__proto__":{"x":1},"kind"'),
    JSON.stringify({ ...parsed, agents: parsed.agents.map((a: object) => ({ ...a, currentTask: "x" })) }),
    JSON.stringify({ ...parsed, publishedAt: "2026-11-24T12:00:00Z", events: { ...parsed.events, recent: Array.from({ length: 51 }, () => ({ type: "task", occurredAt: "2026-11-24T11:00:00Z", agentId: null })) } }),
    `${JSON.stringify(parsed)}${" ".repeat(70 * 1024)}`,
  ];
  for (const text of invalid) {
    assert.throws(() => storeSnapshot(out, text, IDS), PublisherError);
    assert.equal(readFileSync(path.join(out, "latest.json"), "utf8"), valid);
    assert.equal(readFileSync(path.join(out, "index.json"), "utf8"), before);
  }
});

test("falha fechada: índice existente corrompido interrompe sem gravar nada", (t) => {
  const out = tempDir(t);
  const valid = build("2026-11-24T10:00:00Z");
  storeSnapshot(out, valid, IDS);
  writeFileSync(path.join(out, "index.json"), '{"schemaVersion":"1.0"}');
  assert.throws(() => storeSnapshot(out, build("2026-11-24T11:00:00Z"), IDS), /index.json existente é inválido/);
  assert.equal(readFileSync(path.join(out, "latest.json"), "utf8"), valid);
  assert.equal(existsSync(path.join(out, "snapshots/2026/11/20261124T110000Z.json")), false);
});

test("snapshot mais antigo que o último do histórico é recusado", (t) => {
  const out = tempDir(t);
  storeSnapshot(out, build("2026-11-24T11:00:00Z"), IDS);
  assert.throws(() => storeSnapshot(out, build("2026-11-24T10:00:00Z"), IDS), /mais recente/);
});

test("publicação: exige destino Git fora do repositório de código e confirmação digitada", async (t) => {
  const out = tempDir(t);
  storeSnapshot(out, build("2026-11-24T10:00:00Z"), IDS);
  storeSnapshot(out, build("2026-11-24T11:00:00Z", 2), IDS);
  const target = tempDir(t, "agentes-data-");
  assert.throws(() => validateTarget(target), /cópia de trabalho Git/);
  mkdirSync(path.join(target, ".git"));
  assert.throws(() => validateTarget(path.resolve(".")), /FORA do repositório de código/);

  const summaries: string[] = [];
  await assert.rejects(publishToDataRepo({ outDir: out, targetDir: target, catalogIds: IDS, confirm: async (s) => (summaries.push(s), "sim") }), /cancelada/);
  assert.equal(existsSync(path.join(target, "latest.json")), false, "sem confirmação nada é copiado");
  assert.match(summaries[0] ?? "", /Nenhum commit ou push/);

  const result = await publishToDataRepo({ outDir: out, targetDir: target, catalogIds: IDS, confirm: async () => CONFIRMATION_WORD });
  assert.equal(result.copied, 2);
  assert.equal(readFileSync(path.join(target, "latest.json"), "utf8"), readFileSync(path.join(out, "latest.json"), "utf8"));
  assert.deepEqual(readFileSync(path.join(target, "index.json"), "utf8"), readFileSync(path.join(out, "index.json"), "utf8"));
  assert.deepEqual(readdirSync(target).sort(), [".git", "index.json", "latest.json", "snapshots"]);
  parsePublicSnapshot(JSON.parse(readFileSync(path.join(target, "latest.json"), "utf8")), IDS);
});

test("publicação: snapshot adulterado no ensaio (hash divergente) é recusado antes de perguntar", async (t) => {
  const out = tempDir(t);
  const result = storeSnapshot(out, build("2026-11-24T10:00:00Z"), IDS);
  const file = path.join(out, ...result.snapshotPath.split("/"));
  writeFileSync(file, readFileSync(file, "utf8").replace('"resting"', '"working"'));
  const target = tempDir(t, "agentes-data-");
  mkdirSync(path.join(target, ".git"));
  let asked = false;
  await assert.rejects(publishToDataRepo({ outDir: out, targetDir: target, catalogIds: IDS, confirm: async () => ((asked = true), CONFIRMATION_WORD) }), /hash divergente/);
  assert.equal(asked, false);
  assert.equal(existsSync(path.join(target, "latest.json")), false);
});

test("C-06: segunda publicação só grava o que é novo e informa o que já existia", async (t) => {
  const out = tempDir(t);
  storeSnapshot(out, build("2026-11-24T10:00:00Z"), IDS);
  const target = tempDir(t, "agentes-data-");
  mkdirSync(path.join(target, ".git"));
  const first = await publishToDataRepo({ outDir: out, targetDir: target, catalogIds: IDS, confirm: async () => CONFIRMATION_WORD });
  assert.deepEqual([first.copied, first.skipped], [1, 0]);
  storeSnapshot(out, build("2026-11-24T11:00:00Z", 1), IDS);
  storeSnapshot(out, build("2026-11-24T11:03:00Z", 2), IDS); // mesma janela: substitui
  const second = await publishToDataRepo({ outDir: out, targetDir: target, catalogIds: IDS, confirm: async () => CONFIRMATION_WORD });
  assert.deepEqual([second.copied, second.skipped], [1, 1]);
  const index = parsePublicSnapshotIndex(JSON.parse(readFileSync(path.join(target, "index.json"), "utf8")));
  assert.deepEqual(index.entries.map((e) => [e.publishedAt, e.eventsTotal]), [["2026-11-24T11:00:00Z", 2], ["2026-11-24T10:00:00Z", 0]]);
});

test("readRegular (CodeQL js/file-system-race): ausente → null; diretório, link e excesso recusados; conteúdo lido do descritor", (t) => {
  const dir = tempDir(t);
  assert.equal(readRegular(path.join(dir, "nao-existe.json"), 10), null);
  writeFileSync(path.join(dir, "ok.json"), "0123456789");
  assert.equal(readRegular(path.join(dir, "ok.json"), 10), "0123456789", "exatamente no limite");
  assert.throws(() => readRegular(path.join(dir, "ok.json"), 9), /grande demais/);
  mkdirSync(path.join(dir, "pasta.json"));
  assert.throws(() => readRegular(path.join(dir, "pasta.json"), 10), /não é arquivo regular/);
  symlinkSync(path.join(dir, "pasta.json"), path.join(dir, "link.json"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => readRegular(path.join(dir, "link.json"), 10), /não é arquivo regular/);
});

test("readRegular, corridas determinísticas: sumiço → null; troca, crescimento e excesso recusados; nada truncado em silêncio", (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "alvo.json");
  const reset = (): void => writeFileSync(file, "0123456789");
  reset();
  assert.equal(readRegular(file, 100, { beforeOpen: () => rmSync(file) }), null, "some entre a conferência e a abertura");
  reset();
  // O arquivo original continua existindo: o inode não pode ser reutilizado pelo substituto.
  assert.throws(() => readRegular(file, 100, { beforeOpen: () => { renameSync(file, path.join(dir, "original.json")); writeFileSync(file, "outro"); } }), /arquivo trocado/);
  reset();
  assert.throws(() => readRegular(file, 100, { beforeRead: () => appendFileSync(file, "x") }), /arquivo alterado/, "cresce dentro do limite");
  reset();
  assert.throws(() => readRegular(file, 10, { beforeRead: () => appendFileSync(file, "x") }), /grande demais/, "cresce além do limite");
  reset();
  assert.throws(() => readRegular(file, 10, { beforeOpen: () => appendFileSync(file, "x".repeat(50)) }), /grande demais/, "cresce antes da abertura");
  reset();
  assert.throws(() => readRegular(file, 100, { beforeOpen: () => { rmSync(file); mkdirSync(file); } }), "vira diretório");
});

test("readRegular, FIFO: recusado antes de abrir e, trocado no lugar, não trava a abertura", { skip: process.platform === "win32" ? "sem FIFO no Windows" : false }, (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, "alvo.json");
  const fifo = (): void => assert.equal(spawnSync("mkfifo", [file]).status, 0);
  fifo();
  assert.throws(() => readRegular(file, 100), /não é arquivo regular/);
  rmSync(file);
  writeFileSync(file, "x");
  assert.throws(() => readRegular(file, 100, { beforeOpen: () => { rmSync(file); fifo(); } }), /arquivo trocado/);
});
