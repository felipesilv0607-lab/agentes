/** Cenários de restauração do journal (PD-20), usados por `restoreRecovery` e `restoreKilled*`. Só diretórios temporários. */

import assert from "node:assert/strict";
import fs, { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after } from "node:test";

import { backupDatabase, JOURNAL_FILE, JournalError, manifestPathFor, openJournal, RESTORE_MARKER, restoreDatabase, verifyDatabase } from "../src/storage/journal.ts";

export const POSIX = process.platform !== "win32";
const dirs: string[] = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "agentes-pd20-"));
  dirs.push(dir);
  return dir;
}

export interface Head {
  readonly seq: number;
  readonly hash: string;
}
export function append(dir: string, titles: readonly string[]): Head {
  const journal = openJournal(dir);
  for (const title of titles) journal.commit([{ op: "conversation", dto: { title } }] as never, () => {});
  const head = journal.head();
  journal.close();
  return head;
}
export const headOf = (dir: string): Head => append(dir, []);
export const db = (dir: string): string => path.join(dir, JOURNAL_FILE);
export const marker = (dir: string): string => path.join(dir, RESTORE_MARKER);
export const names = (dir: string): string[] => fs.readdirSync(dir).filter((name) => name !== "maintenance.lock").sort();
export const preserved = (dir: string): string[] => names(dir).filter((name) => /\.replaced-[^.]*Z$/.test(name));
export const replacedHeads = (dir: string): Head[] => preserved(dir).flatMap((name) => {
  try {
    return [verifyDatabase(path.join(dir, name)).head];
  } catch (error) {
    // Um arquivo de 0 byte, ao ser consolidado, vira um banco sem tabelas: não tem cabeça.
    if (error instanceof JournalError && error.code === "schema-missing") return [];
    throw error;
  }
});

/** Dados atuais e um backup de OUTRA história: dá para saber sempre qual dos dois está no lugar. */
export interface Scene {
  readonly data: string;
  readonly current: Head;
  readonly backup: string;
  readonly restored: Head;
}
let template: Scene | null = null;
/** Cópia nova do mesmo cenário: os bancos são montados uma vez por arquivo de teste. */
export function scene(): Scene {
  if (template === null) {
    const source = tempDir();
    const restored = append(source, ["do backup"]);
    const backup = path.join(tempDir(), "b.sqlite");
    backupDatabase(source, backup);
    const data = tempDir();
    template = { data, current: append(data, ["atual 1", "atual 2"]), backup, restored };
  }
  const data = tempDir();
  const backup = path.join(tempDir(), "b.sqlite");
  fs.copyFileSync(db(template.data), db(data));
  fs.copyFileSync(template.backup, backup);
  fs.copyFileSync(manifestPathFor(template.backup), manifestPathFor(backup));
  return { ...template, data, backup };
}

export const refusedWith = (code: string) => (error: unknown): boolean => {
  assert.ok(error instanceof JournalError, String(error));
  assert.equal(error.code, code);
  return true;
};
export function recovers(s: Scene): void {
  restoreDatabase(s.backup, s.data, { replace: true });
  assert.deepEqual([headOf(s.data), existsSync(marker(s.data))], [s.restored, false]);
}
