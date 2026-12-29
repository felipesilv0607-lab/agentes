/**
 * PD-20 (ADR 0007, proposta, item 11): restauração do journal interrompida ou malsucedida. Com o
 * marcador pendente, o runtime só aceita o banco restaurado ou o anterior, pelo conteúdo. Qualquer
 * outro caso é recusa, sem apagar nada. Arquivos, SQLite e processos reais, em diretório temporário;
 * só a falha que o sistema não produz sob encomenda é injetada em `node:fs`.
 *
 * Processo morto não é queda de energia: aqui o sistema operacional continua de pé e grava tudo.
 */

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs, { existsSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { backupDatabase, JOURNAL_FILE, JournalError, manifestPathFor, openJournal, readRestoreMarker, RESTORE_MARKER, restoreDatabase, verifyDatabase } from "../src/storage/journal.ts";
import { LEFTOVER_MIN_AGE_MS, sweepLeftovers } from "../src/storage/leftovers.ts";
import { append, db, headOf, marker, names, POSIX, preserved, recovers, refusedWith, replacedHeads, scene, tempDir } from "./restoreHelpers.ts";
import type { Scene } from "./restoreHelpers.ts";

/** Runtime, backup e limpeza passam pela mesma porta: os três recusam, e nada muda na pasta. */
function everyoneRefuses(dir: string, code: string): void {
  const before = names(dir).map((name) => [name, readFileSync(path.join(dir, name)).toString("hex")]);
  assert.throws(() => openJournal(dir), refusedWith(code));
  assert.throws(() => backupDatabase(dir, path.join(tempDir(), "x.sqlite")), refusedWith(code));
  assert.throws(() => sweepLeftovers(dir, { remove: true, now: () => new Date(Date.now() + 2 * LEFTOVER_MIN_AGE_MS) }), refusedWith(code));
  assert.deepEqual(names(dir).map((name) => [name, readFileSync(path.join(dir, name)).toString("hex")]), before, "nada foi criado, alterado nem apagado");
}

type Fs = Record<string, (...args: never[]) => unknown>;
function withFs<T>(overrides: Fs, run: () => T): T {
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
const denied = (code: string): Error => Object.assign(new Error(code), { code });
/** Troca `fn`: `act` recebe o número da chamada e os argumentos, e age antes da função real. */
const before = (fn: "renameSync" | "rmSync" | "openSync" | "readFileSync" | "fstatSync" | "writeFileSync" | "fsyncSync", act: (call: number, args: unknown[]) => void): Fs => {
  const real = fs[fn] as (...args: unknown[]) => unknown;
  let calls = 0;
  return { [fn]: ((...args: unknown[]) => {
    act((calls += 1), args);
    return real(...args);
  }) as never };
};
const failingRenames = (from: number, to: number): Fs => before("renameSync", (call) => {
  if (call >= from && call <= to) throw denied("EPERM");
});
const markerStuck = (): Fs => before("rmSync", (_call, [file]) => {
  if (path.basename(String(file)) === RESTORE_MARKER) throw denied("EPERM");
});

/**
 * Como uma versão anterior à trava do diretório (`fd74398`) abre o banco: não olha `maintenance.lock`
 * nem o marcador e cria um banco vazio se não houver nenhum.
 */
function oldRuntime(dir: string): DatabaseSync {
  if (!existsSync(db(dir))) {
    const donor = tempDir();
    openJournal(donor).close();
    fs.copyFileSync(db(donor), db(dir));
  }
  const old = new DatabaseSync(db(dir), { timeout: 0 });
  try {
    old.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; BEGIN IMMEDIATE; COMMIT;");
  } catch (error) {
    old.close();
    throw error;
  }
  return old;
}
/** Restauração parada sem banco no lugar: a terceira renomeação e a volta falham. */
function interrupted(): Scene {
  const s = scene();
  withFs(failingRenames(3, 9), () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("restore-interrupted")));
  assert.deepEqual([existsSync(db(s.data)), existsSync(marker(s.data)), replacedHeads(s.data)], [false, true, [s.current]]);
  return s;
}
test("PD-20: o marcador diz que banco esperar antes de qualquer arquivo mudar", () => {
  const s = scene();
  const seen: unknown[] = [];
  withFs(before("renameSync", (call) => {
    if (call === 2) seen.push(readRestoreMarker(s.data), names(s.data));
  }), () => restoreDatabase(s.backup, s.data, { replace: true, now: () => new Date("2026-12-29T12:00:00.000Z") }));
  const manifest = JSON.parse(readFileSync(manifestPathFor(s.backup), "utf8")) as Record<string, unknown>;
  const found = seen[0] as NonNullable<ReturnType<typeof readRestoreMarker>>;
  assert.deepEqual([found.version, found.target, found.expected], [2, JOURNAL_FILE, { sha256: manifest.sha256, bytes: manifest.bytes, seq: s.restored.seq, hash: s.restored.hash }]);
  assert.deepEqual([found.previous?.trusted, found.previous?.preservedAs], [true, preserved(s.data)[0]]);
  assert.ok((seen[1] as string[]).includes(`.restore-${found.operation}.sqlite`), "a operação dá nome à cópia");
  assert.deepEqual([names(s.data).length, replacedHeads(s.data), headOf(s.data)], [2, [s.current], s.restored]);
});

test("PD-20: banco incorreto (não vazio, vazio ou de 0 byte) com marcador pendente nunca é aceito; repetir a restauração recupera", () => {
  const wrong: Record<string, [(dir: string) => void, string]> = {
    "criado por versão antiga, com dados": [(dir) => {
      oldRuntime(dir).close();
      const other = tempDir();
      append(other, ["gravado depois"]);
      fs.copyFileSync(db(other), db(dir));
    }, "restore-database-unknown"],
    "criado vazio por versão antiga": [(dir) => oldRuntime(dir).close(), "restore-database-unknown"],
    "0 byte": [(dir) => writeFileSync(db(dir), ""), "restore-interrupted"],
    "não é um banco": [(dir) => writeFileSync(db(dir), "x".repeat(5000)), "restore-database-unknown"],
  };
  for (const [name, [plant, code]] of Object.entries(wrong)) {
    const s = interrupted();
    plant(s.data);
    everyoneRefuses(s.data, code);
    if (name === "não é um banco") {
      // Nem com --replace: quem não é banco sai à mão, com o nome que o runtime reconhece.
      assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("database-corrupt"));
      fs.renameSync(db(s.data), `${db(s.data)}.replaced-manual`);
      assert.throws(() => openJournal(s.data), refusedWith("restore-interrupted"));
    }
    recovers(s);
    assert.ok(replacedHeads(s.data).some((head) => head.hash === s.current.hash), `${name}: o anterior continua preservado`);
  }
});

test("PD-20: sem marcador, banco vazio ao lado de rastros de restauração é recusado; banco com dados abre", () => {
  // `fd74398` não criava marcador: morria entre as renomeações e o próximo início criava um banco vazio.
  const s = scene();
  fs.renameSync(db(s.data), `${db(s.data)}.replaced-2026-12-28T00-00-00-000Z`);
  oldRuntime(s.data).close();
  everyoneRefuses(s.data, "restore-interrupted");
  recovers(s);
  assert.equal(replacedHeads(s.data).filter((head) => head.hash === s.current.hash).length, 1);

  // Só a cópia temporária como rastro.
  const copyOnly = tempDir();
  openJournal(copyOnly).close();
  assert.equal(headOf(copyOnly).seq, 0, "banco novo, sem rastro, abre");
  fs.copyFileSync(s.backup, path.join(copyOnly, ".restore-0123456789abcdef.sqlite"));
  everyoneRefuses(copyOnly, "restore-interrupted");

  // Com dados, os rastros são o resto normal de uma restauração que deu certo.
  assert.deepEqual(headOf(s.data), s.restored);
});

test("PD-20: banco restaurado com marcador pendente é aceito pelo conteúdo, e só então o marcador sai", () => {
  const s = scene();
  const result = withFs(markerStuck(), () => restoreDatabase(s.backup, s.data, { replace: true }));
  assert.deepEqual([result.markerRemoved, existsSync(marker(s.data))], [false, true], "a restauração deu certo e avisa que o marcador ficou");
  // Enquanto ele não sai, o banco não é aberto para escrita: a próxima comparação seria com outro conteúdo.
  withFs(markerStuck(), () => assert.throws(() => openJournal(s.data), refusedWith("restore-marker-stuck")));
  assert.deepEqual([headOf(s.data), existsSync(marker(s.data))], [s.restored, false]);
  assert.deepEqual(replacedHeads(s.data), [s.current]);

  // Mesmo tamanho e um byte diferente: não é o banco esperado.
  const t = scene();
  withFs(markerStuck(), () => restoreDatabase(t.backup, t.data, { replace: true }));
  const bytes = readFileSync(db(t.data));
  bytes[bytes.length - 1]! ^= 1;
  writeFileSync(db(t.data), bytes);
  everyoneRefuses(t.data, "restore-database-unknown");
});

/** Falha antes da troca, com o marcador preso: o banco atual não foi tocado e o marcador fica. */
function abortedBeforeSwap(s: Scene): void {
  const copyFails = before("writeFileSync", (call) => {
    if (call === 2) throw denied("ENOSPC");
  });
  withFs({ ...markerStuck(), ...copyFails }, () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("restore-copy-failed")));
  assert.ok(existsSync(marker(s.data)));
}

test("PD-20: banco anterior intacto com marcador pendente abre; alterado por versão antiga (no arquivo ou só no WAL) é recusado", async () => {
  const s = scene();
  abortedBeforeSwap(s);
  assert.deepEqual([headOf(s.data), names(s.data)], [s.current, [JOURNAL_FILE]]);

  const changed = scene();
  abortedBeforeSwap(changed);
  const old = oldRuntime(changed.data);
  old.exec("CREATE TABLE extra (x)");
  old.close();
  everyoneRefuses(changed.data, "restore-database-unknown");

  // Processo antigo morto: o arquivo principal está idêntico, e a mudança só existe no -wal.
  const wal = scene();
  abortedBeforeSwap(wal);
  const main = readFileSync(db(wal.data));
  const script = `const { DatabaseSync } = require("node:sqlite"); const d = new DatabaseSync(process.argv[1]); d.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; CREATE TABLE extra (x)"); process.kill(process.pid, "SIGKILL"); for (;;);`;
  await new Promise((resolve) => spawn(process.execPath, ["-e", script, db(wal.data)], { stdio: "ignore" }).once("close", resolve));
  assert.deepEqual([readFileSync(db(wal.data)).equals(main), fs.statSync(`${db(wal.data)}-wal`).size > 0], [true, true]);
  everyoneRefuses(wal.data, "restore-database-unknown");

  // O anterior estava vazio e a restauração não aconteceu: não abre um banco sem dados em silêncio.
  const fresh = { ...scene(), data: tempDir() };
  openJournal(fresh.data).close();
  abortedBeforeSwap(fresh);
  everyoneRefuses(fresh.data, "restore-interrupted");
  recovers(fresh);
});

test("PD-20: restaurar por cima de um banco desconhecido e falhar não o torna aceito", () => {
  const s = interrupted();
  oldRuntime(s.data).close();
  const broken = path.join(tempDir(), "b.sqlite");
  fs.copyFileSync(manifestPathFor(s.backup), manifestPathFor(broken));
  writeFileSync(broken, readFileSync(s.backup).subarray(0, 5000));
  assert.throws(() => restoreDatabase(broken, s.data, { replace: true }), refusedWith("backup-checksum-mismatch"));
  assert.equal(readRestoreMarker(s.data)?.previous?.trusted, false);
  everyoneRefuses(s.data, "restore-database-unknown");
  // Troca desfeita: o desconhecido volta ao lugar e continua recusado.
  withFs(failingRenames(3, 3), () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("restore-failed")));
  everyoneRefuses(s.data, "restore-database-unknown");
  recovers(s);
});

test("PD-20: marcador antigo, corrompido, de versão nova ou que não é arquivo: recusa específica, e ele nunca é apagado", () => {
  const donor = interrupted();
  const good = readFileSync(marker(donor.data), "utf8");
  const edit = (change: (value: Record<string, Record<string, unknown>>) => void): string => {
    const value = JSON.parse(good) as Record<string, Record<string, unknown>>;
    change(value);
    return JSON.stringify(value);
  };
  const cases: Record<string, [string, string]> = {
    "vazio (a3653f5)": ["", "restore-marker-legacy"],
    truncado: [good.slice(0, 200), "restore-marker-invalid"],
    "bytes zerados": ["\0".repeat(good.length), "restore-marker-invalid"],
    "outro JSON": ["null", "restore-marker-invalid"],
    gigante: [`${good}${" ".repeat(9000)}`, "restore-marker-invalid"],
    "versão mais nova": [edit((value) => Object.assign(value, { version: 3 })), "restore-marker-unsupported"],
    "campo a mais": [edit((value) => Object.assign(value, { nota: "x" })), "restore-marker-invalid"],
    "sem hash esperado": [edit((value) => delete value.expected!.sha256), "restore-marker-invalid"],
    "hash malformado": [edit((value) => Object.assign(value.expected!, { sha256: "abc" })), "restore-marker-invalid"],
    "outro destino": [edit((value) => Object.assign(value, { target: "outro.sqlite" })), "restore-marker-invalid"],
    "confiança não booleana": [edit((value) => Object.assign(value.previous!, { trusted: "sim" })), "restore-marker-invalid"],
  };
  for (const [name, [content, code]] of Object.entries(cases)) {
    const s = scene();
    writeFileSync(marker(s.data), content);
    everyoneRefuses(s.data, code);
    // Repetir a restauração resolve, guarda o marcador que ninguém entendeu e preserva o banco.
    recovers(s);
    const archived = names(s.data).filter((entry) => entry.startsWith(".restore-unknown-"));
    assert.deepEqual([archived.length, readFileSync(path.join(s.data, archived[0]!), "utf8")], [1, content], name);
    assert.deepEqual(replacedHeads(s.data), [s.current], name);
    const swept = sweepLeftovers(s.data, { remove: true, now: () => new Date(Date.now() + 2 * LEFTOVER_MIN_AGE_MS) });
    assert.deepEqual(swept.map((item) => [item.name, item.status]), [[archived[0], "kept"]], name);
  }
  const s = scene();
  fs.mkdirSync(marker(s.data));
  assert.throws(() => openJournal(s.data), refusedWith("not-a-regular-file"));
  assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("not-a-regular-file"));
  assert.ok(fs.statSync(marker(s.data)).isDirectory());
});

/** Age UMA vez, logo antes de o marcador ser aberto pelo nome (por `openSync` ou por `readFileSync`). */
function beforeMarkerOpens(dir: string, act: () => void): Fs {
  let done = false;
  const once = (_call: number, [file]: unknown[]): void => {
    if (done || file !== marker(dir)) return;
    done = true;
    act();
  };
  return { ...before("openSync", once), ...before("readFileSync", once) };
}

test("CodeQL 14: marcador trocado na hora da abertura é conferido no arquivo aberto, não no anterior", () => {
  const s = interrupted();
  const good = readFileSync(marker(s.data), "utf8");
  assert.ok(readRestoreMarker(s.data), "controle: o marcador original é aceito");
  // O conteúdo plantado é VÁLIDO: só a conferência do arquivo pode recusar.
  const plant = (content: string): string => {
    const file = path.join(tempDir(), "plantado");
    writeFileSync(file, content);
    return file;
  };
  const cases: Record<string, [() => void, string]> = {
    "hardlink para arquivo de fora": [() => fs.linkSync(plant(good), marker(s.data)), "hardlinked-file"],
    "arquivo acima do limite": [() => writeFileSync(marker(s.data), `${good}${" ".repeat(9000)}`), "restore-marker-invalid"],
    "arquivo vazio": [() => writeFileSync(marker(s.data), ""), "restore-marker-legacy"],
    diretório: [() => fs.mkdirSync(marker(s.data)), "not-a-regular-file"],
  };
  if (POSIX) {
    cases["link simbólico para arquivo de fora"] = [() => fs.symlinkSync(plant(good), marker(s.data)), "not-a-regular-file"];
    cases["link simbólico sem destino"] = [() => fs.symlinkSync(path.join(tempDir(), "nada"), marker(s.data)), "not-a-regular-file"];
  }
  for (const [name, [swap, code]] of Object.entries(cases)) {
    let swapped = false;
    withFs(beforeMarkerOpens(s.data, () => {
      fs.rmSync(marker(s.data));
      swap();
      swapped = true;
    }), () => assert.throws(() => readRestoreMarker(s.data), refusedWith(code), name));
    assert.ok(swapped, `${name}: a troca aconteceu`);
    fs.rmSync(marker(s.data), { recursive: true });
    writeFileSync(marker(s.data), good);
  }
  assert.ok(readRestoreMarker(s.data), "controle: de volta ao original, é aceito");
});

test("CodeQL 14: marcador presente que não pode ser aberto é recusado, nunca tratado como ausente", () => {
  const s = interrupted();
  withFs(before("openSync", (_call, [file]) => {
    if (file === marker(s.data)) throw denied("EACCES");
  }), () => assert.throws(() => readRestoreMarker(s.data), refusedWith("restore-marker-invalid")));
});

test("CodeQL 14 (POSIX): marcador trocado ou apagado depois de aberto é recusado, nunca tratado como ausente", { skip: POSIX ? false : "o Windows pode recusar a troca de um arquivo aberto" }, () => {
  const s = interrupted();
  const good = readFileSync(marker(s.data), "utf8");
  const after: Record<string, () => void> = {
    // A cópia tem o mesmo conteúdo: só a identidade (dev/ino) a distingue do arquivo aberto.
    trocado: () => {
      const copy = path.join(s.data, "copia");
      writeFileSync(copy, good);
      fs.renameSync(copy, marker(s.data));
    },
    // O original continua existindo com um vínculo só: `nlink` não denuncia, só dev/ino.
    "trocado, com o original guardado": () => {
      fs.renameSync(marker(s.data), path.join(s.data, "guardado"));
      writeFileSync(marker(s.data), good);
    },
    apagado: () => fs.rmSync(marker(s.data)),
  };
  for (const [name, act] of Object.entries(after)) {
    let done = false;
    withFs(before("fstatSync", () => {
      if (done) return;
      done = true;
      act();
    }), () => assert.throws(() => readRestoreMarker(s.data), (error) => error instanceof JournalError, name));
    assert.ok(done, `${name}: a troca aconteceu`);
    writeFileSync(marker(s.data), good);
  }
});

test("PD-20 (POSIX): marcador que é link simbólico, hardlink ou FIFO é recusado sem ser lido", { skip: POSIX ? false : "o Windows não tem FIFO, e link simbólico de arquivo exige privilégio" }, () => {
  const s = scene();
  const outside = path.join(tempDir(), "alvo");
  writeFileSync(outside, "{}");
  fs.symlinkSync(outside, marker(s.data));
  assert.throws(() => openJournal(s.data), refusedWith("not-a-regular-file"));
  fs.unlinkSync(marker(s.data));
  fs.linkSync(outside, marker(s.data));
  assert.throws(() => openJournal(s.data), refusedWith("hardlinked-file"));
  fs.unlinkSync(marker(s.data));
  execFileSync("mkfifo", [marker(s.data)]);
  assert.throws(() => openJournal(s.data), refusedWith("not-a-regular-file"));
  assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("not-a-regular-file"));
});

test("PD-20: falha dupla (banco trocado no último instante e volta impossível) nunca deixa o runtime abrir o banco errado", () => {
  const s = scene();
  const other = tempDir();
  append(other, ["de outra história"]);
  const rename = fs.renameSync;
  let calls = 0;
  withFs({ renameSync: ((from: string, to: string) => {
    calls += 1;
    if (calls > 3) throw denied("EBUSY");
    rename(from, to);
    if (calls === 3) fs.copyFileSync(db(other), to); // banco íntegro, mas não o que foi conferido
  }) as never }, () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), (error: unknown) => {
    assert.ok(refusedWith("restore-interrupted")(error));
    return refusedWith("restored-content-mismatch")((error as JournalError).cause);
  }));
  assert.equal(verifyDatabase(db(s.data)).rows, 1, "é um banco que o SQLite abre");
  everyoneRefuses(s.data, "restore-database-unknown");
  assert.deepEqual(replacedHeads(s.data), [s.current]);
  recovers(s);
});

test("PD-20: versão antiga que abre o banco recém-trocado: nada é desfeito por cima dela e nenhum dado se perde", () => {
  const s = scene();
  const rename = fs.renameSync;
  let calls = 0;
  let old: DatabaseSync | null = null;
  withFs({ renameSync: ((from: string, to: string) => {
    rename(from, to);
    if ((calls += 1) !== 3) return;
    old = oldRuntime(s.data);
    old.exec("CREATE TABLE gravado_pela_antiga (x)");
  }) as never }, () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("restore-interrupted")));
  old!.close();
  assert.deepEqual(replacedHeads(s.data), [s.current], "o anterior não recebeu o WAL do outro banco");
  const check = new DatabaseSync(db(s.data), { readOnly: true });
  assert.equal(check.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'gravado_pela_antiga'").get()!.n, 1, "o que ela gravou continua lá");
  check.close();
  assert.throws(() => openJournal(s.data), refusedWith("restore-database-unknown"));

  // Abriu, gravou e saiu antes da conferência: a troca é desfeita, e o arquivo dela não é apagado.
  const t = scene();
  calls = 0;
  withFs({ renameSync: ((from: string, to: string) => {
    rename(from, to);
    if ((calls += 1) !== 3) return;
    const brief = oldRuntime(t.data);
    brief.exec("CREATE TABLE gravado_pela_antiga (x)");
    brief.close();
  }) as never }, () => assert.throws(() => restoreDatabase(t.backup, t.data, { replace: true }), refusedWith("restored-content-mismatch")));
  assert.deepEqual(headOf(t.data), t.current);
  assert.equal(names(t.data).filter((name) => /^\.restore-[0-9a-f]{16}\.sqlite$/.test(name)).length, 1);
});

/** Restauração num processo real, parada antes ou depois da N-ésima chamada de `fn`, enquanto `during` roda aqui. */
async function paused(s: Scene, when: "before" | "after", fn: string, nth: number, during: () => void): Promise<string> {
  const go = path.join(tempDir(), "siga");
  const url = pathToFileURL(path.join(DEFAULT_REPO_ROOT, "apps/runtime/src/storage/journal.ts")).href;
  const script = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const m = await import(${JSON.stringify(url)}); const real = fs[${JSON.stringify(fn)}], exists = fs.existsSync; let left = ${nth};
    const wait = () => { fs.writeSync(1, "parado;"); while (!exists(process.argv[3])) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); };
    fs[${JSON.stringify(fn)}] = (...a) => { const hit = --left === 0; if (hit && ${when === "before"}) wait(); const r = real(...a); if (hit && ${when === "after"}) wait(); return r; };
    syncBuiltinESMExports();
    try { m.restoreDatabase(process.argv[1], process.argv[2], { replace: true }); fs.writeSync(1, "ok"); } catch (error) { fs.writeSync(1, String(error.message)); }`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, s.backup, s.data, go], { stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  const closed = new Promise((resolve) => child.once("close", resolve));
  const stopped = new Promise<void>((resolve) => child.stdout.on("data", (chunk: Buffer) => {
    said += chunk.toString("utf8");
    if (said.startsWith("parado;")) resolve();
  }));
  await Promise.race([stopped, closed]);
  try {
    assert.equal(said, "parado;", "a restauração chegou ao ponto escolhido");
    during();
  } finally {
    writeFileSync(go, "");
    await closed;
  }
  return said.slice("parado;".length);
}

test("PD-20: versão antiga já aberta impede a restauração, sem mudar nada", () => {
  const s = scene();
  const old = oldRuntime(s.data);
  assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("database-locked-or-unavailable"));
  old.close();
  assert.deepEqual([headOf(s.data), names(s.data)], [s.current, [JOURNAL_FILE]]);
});

test("PD-20: banco alterado depois de registrado, ou nome de preservação já ocupado: a troca não acontece e nada é sobrescrito", () => {
  const s = scene();
  withFs(before("renameSync", (call) => {
    if (call !== 1) return;
    const old = oldRuntime(s.data);
    old.exec("CREATE TABLE gravado_pela_antiga (x)");
    old.close();
  }), () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("current-database-changed")));
  assert.deepEqual([headOf(s.data), names(s.data)], [s.current, [JOURNAL_FILE]]);

  const taken = `${db(s.data)}.replaced-2026-12-29T12-00-00-000Z`;
  writeFileSync(taken, "preservado antes");
  assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true, now: () => new Date("2026-12-29T12:00:00.000Z") }), refusedWith("restore-destination-exists"));
  assert.deepEqual([readFileSync(taken, "utf8"), headOf(s.data), existsSync(marker(s.data))], ["preservado antes", s.current, false]);
});

test("PD-20: versão antiga que inicia logo antes da troca nunca grava num banco que está saindo do lugar", async () => {
  const s = scene();
  let old: DatabaseSync | null = null;
  const outcome = await paused(s, "before", "renameSync", 2, () => {
    if (POSIX) {
      // O bloqueio do banco ainda é da restauração: a versão antiga não abre.
      assert.throws(() => oldRuntime(s.data), /locked/);
      return;
    }
    // No Windows a trava é solta antes de renomear, e o próprio sistema recusa renomear o banco aberto.
    old = oldRuntime(s.data);
    old.exec("CREATE TABLE gravado_pela_antiga (x)");
  });
  if (POSIX) {
    assert.deepEqual([outcome, headOf(s.data), replacedHeads(s.data)], ["ok", s.restored, [s.current]]);
    return;
  }
  assert.equal(outcome, "journal: restore-failed");
  old!.close();
  assert.deepEqual([headOf(s.data), names(s.data)], [s.current, [JOURNAL_FILE]], "voltou ao que era, com o que ela gravou");
});

test("PD-20: versão antiga que inicia sem banco no lugar cria um vazio: a troca para, e a versão nova não o aceita", async () => {
  const s = scene();
  const outcome = await paused(s, "after", "renameSync", 2, () => oldRuntime(s.data).close());
  assert.equal(outcome, "journal: restore-interrupted");
  assert.deepEqual(replacedHeads(s.data), [s.current]);
  everyoneRefuses(s.data, "restore-database-unknown");
  recovers(s);
});

test("PD-20: falha de gravação, de permissão ou do disco na cópia: erro próprio, nenhuma sobra e o banco atual intacto", () => {
  const isCopy = (file: unknown): boolean => /\.restore-[0-9a-f]{16}\.sqlite$/.test(String(file));
  const attempts: Record<string, () => Fs> = {
    "criação negada": () => before("openSync", (_call, [file]) => {
      if (isCopy(file)) throw denied("EACCES");
    }),
    "disco cheio na gravação": () => before("writeFileSync", (call) => {
      if (call === 2) throw denied("ENOSPC");
    }),
    "erro ao sincronizar": () => {
      let copying = false;
      const open = before("openSync", (_call, [file]) => void (copying ||= isCopy(file)));
      return { ...open, ...before("fsyncSync", () => {
        if (copying) throw denied("EIO");
      }) };
    },
  };
  for (const [name, attempt] of Object.entries(attempts)) {
    const s = scene();
    withFs(attempt(), () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("restore-copy-failed"), name));
    assert.deepEqual([names(s.data), headOf(s.data)], [[JOURNAL_FILE], s.current], name);
  }
  // Nem o marcador pôde ser gravado: nada começou.
  const s = scene();
  withFs(before("openSync", (_call, [file]) => {
    if (String(file).endsWith(".marker")) throw denied("EACCES");
  }), () => assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("restore-marker-unavailable")));
  assert.deepEqual([names(s.data), headOf(s.data)], [[JOURNAL_FILE], s.current]);
});

test("PD-20 (POSIX): a cópia nasce 0600 mesmo com backup 0644 e umask 0; pasta somente leitura é recusa real", { skip: POSIX ? false : "o modo POSIX não representa a ACL do Windows" }, (t) => {
  const s = scene();
  fs.chmodSync(s.backup, 0o644);
  const modes: number[] = [];
  const umask = process.umask(0);
  try {
    withFs(before("writeFileSync", (_call, [fd]) => {
      if (typeof fd === "number") modes.push(fs.fstatSync(fd).mode & 0o777);
    }), () => restoreDatabase(s.backup, s.data, { replace: true }));
  } finally {
    process.umask(umask);
  }
  assert.deepEqual(modes, [0o600, 0o600], "marcador e cópia, antes do primeiro byte");
  if (process.getuid?.() === 0) return t.diagnostic("pasta somente leitura: não testada como root, que ignora a permissão");
  const locked = scene();
  fs.chmodSync(locked.data, 0o500);
  try {
    assert.throws(() => restoreDatabase(locked.backup, locked.data, { replace: true }), JournalError);
  } finally {
    fs.chmodSync(locked.data, 0o700);
  }
  assert.deepEqual([names(locked.data), headOf(locked.data)], [[JOURNAL_FILE], locked.current]);
});

test("PD-20 (POSIX): falha ao sincronizar a pasta depois de o marcador sair não transforma uma restauração boa em erro", { skip: POSIX ? false : "o Windows não sincroniza diretórios" }, () => {
  const s = scene();
  let gone = false;
  const result = withFs({
    ...before("rmSync", (_call, [file]) => void (gone ||= path.basename(String(file)) === RESTORE_MARKER)),
    ...before("fsyncSync", () => {
      if (gone) throw denied("EIO");
    }),
  }, () => restoreDatabase(s.backup, s.data, { replace: true }));
  assert.deepEqual([gone, result.markerRemoved, headOf(s.data)], [true, true, s.restored]);
});

test("PD-20: rascunho de marcador e cópia abandonados saem na limpeza; recentes ficam", () => {
  const s = scene();
  restoreDatabase(s.backup, s.data, { replace: true });
  fs.copyFileSync(s.backup, path.join(s.data, ".restore-0123456789abcdef.sqlite"));
  writeFileSync(path.join(s.data, ".restore-0123456789abcdef.marker"), "{");
  const sweep = (now: () => Date): string[] => sweepLeftovers(s.data, { remove: true, now }).map((item) => `${item.name} ${item.status} ${item.reason}`);
  assert.deepEqual(sweep(() => new Date()), [".restore-0123456789abcdef.marker kept recent", ".restore-0123456789abcdef.sqlite kept recent"]);
  assert.deepEqual(sweep(() => new Date(Date.now() + 2 * LEFTOVER_MIN_AGE_MS)), [".restore-0123456789abcdef.marker removed incomplete", ".restore-0123456789abcdef.sqlite removed duplicate"]);
  assert.deepEqual([headOf(s.data), replacedHeads(s.data)], [s.restored, [s.current]]);
});

test("PD-20: orphan-wal: WAL ou journal sem banco (ou com banco de 0 byte) é recusado e nunca apagado", () => {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    for (const empty of [false, true]) {
      const s = scene();
      fs.renameSync(db(s.data), `${db(s.data)}.guardado`);
      if (empty) writeFileSync(db(s.data), "");
      writeFileSync(`${db(s.data)}${suffix}`, "dados que só existem aqui");
      assert.throws(() => openJournal(s.data), refusedWith("orphan-wal"), suffix);
      assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("orphan-wal"), suffix);
      assert.equal(readFileSync(`${db(s.data)}${suffix}`, "utf8"), "dados que só existem aqui", suffix);
      // Procedimento do runbook: guardar com outro nome e restaurar.
      fs.renameSync(`${db(s.data)}${suffix}`, `${db(s.data)}${suffix}.guardado`);
      recovers(s);
    }
  }
});

test("PD-20: trava corrompida, banco corrompido e banco em uso têm códigos diferentes", () => {
  const s = scene();
  const lock = path.join(s.data, "maintenance.lock");
  writeFileSync(lock, "isto não é uma trava");
  everyoneRefuses(s.data, "lock-file-corrupt");
  assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("lock-file-corrupt"));
  assert.equal(readFileSync(lock, "utf8"), "isto não é uma trava");
  fs.renameSync(lock, `${lock}.guardado`);
  assert.deepEqual(headOf(s.data), s.current, "a trava não guarda dados: o runtime cria outra");

  const running = openJournal(s.data);
  assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("database-locked-or-unavailable"));
  running.close();
  writeFileSync(db(s.data), "corrompido ".repeat(900));
  assert.throws(() => openJournal(s.data), refusedWith("database-corrupt"));
  assert.throws(() => restoreDatabase(s.backup, s.data, { replace: true }), refusedWith("database-corrupt"));
  assert.deepEqual([existsSync(marker(s.data)), readFileSync(db(s.data), "utf8").startsWith("corrompido")], [false, true]);
});

test("PD-20: erro ao olhar o banco não é tratado como banco ausente", () => {
  const s = scene();
  const lstat = fs.lstatSync;
  withFs({ lstatSync: ((...args: Parameters<typeof fs.lstatSync>) => {
    if (args[0] === db(s.data)) throw denied("EACCES");
    return lstat(...args);
  }) as never }, () => assert.throws(() => openJournal(s.data), refusedWith("file-unavailable")));
  assert.deepEqual(headOf(s.data), s.current);
});

test("PD-20: backup vazio não substitui dados; num diretório novo é aceito", () => {
  const source = tempDir();
  openJournal(source).close();
  const empty = path.join(tempDir(), "vazio.sqlite");
  backupDatabase(source, empty);
  const s = scene();
  assert.throws(() => restoreDatabase(empty, s.data, { replace: true }), refusedWith("backup-empty"));
  assert.deepEqual([headOf(s.data), names(s.data)], [s.current, [JOURNAL_FILE]]);
  const fresh = tempDir();
  restoreDatabase(empty, fresh);
  assert.equal(headOf(fresh).seq, 0);
});
