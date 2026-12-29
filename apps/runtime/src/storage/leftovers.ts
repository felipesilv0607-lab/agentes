/**
 * Sobras de operações interrompidas no diretório de dados (ADR 0007, proposta, item 9):
 * `.backup-XXXXXX/` (preparo do backup) e `.restore-<hex>.sqlite` (cópia da restauração). As duas
 * podem conter as conversas em claro e só sobram se o processo morrer no meio.
 *
 * Nada é apagado por padrão, e nunca na inicialização: uma pessoa pede, com o runtime parado.
 * Só sai o que passa em TODAS as condições:
 * - o banco atual existe, está íntegro e a trava do diretório de dados é nossa. Backup e restauração a
 *   seguram do começo ao fim: sobra vista daqui não tem dono vivo;
 * - nome, tipo, dono e conteúdo são os que o runtime cria, sem link nem hardlink;
 * - está parado há mais de `LEFTOVER_MIN_AGE_MS`: segunda barreira, para uma versão antiga do código,
 *   que não usa a trava. A idade vem da data MAIS RECENTE entre conteúdo, metadados e criação, porque
 *   no Windows uma cópia recém-criada herda a data de conteúdo do backup;
 * - não mudou entre a conferência e a remoção;
 * - é uma cópia incompleta, o rascunho de um marcador ou uma cópia cuja cabeça pertence à cadeia do
 *   banco atual. Cópia íntegra de outra história pode ser a única que existe: fica.
 * O marcador de restauração não é sobra: abrir o banco o confere, e só segue se provar que banco é
 * aquele (`settlePendingRestore`). Com marcador que não se explica, a limpeza inteira é recusada.
 * O que não passa é relatado com o motivo e fica para uma pessoa decidir.
 */

import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import path from "node:path";

import { assertPlainFileOrAbsent, fileVersion, grantsOthers, isDevicePathOrUnc, JOURNAL_FILE, JournalError, openJournalLocked, verifyDatabase, withDataDirLock } from "./journal.ts";
import type { Journal, OpenJournalOptions } from "./journal.ts";

export const LEFTOVER_MIN_AGE_MS = 60 * 60_000;

export type LeftoverReason =
  | "duplicate" // cópia íntegra, já contida no banco atual
  | "incomplete" // cópia que nunca terminou
  | "recent" // pode ter dono vivo
  | "other-history" // íntegra, mas não está no banco atual
  | "unreadable" // não deu para provar nada
  | "unexpected"; // nome, tipo, dono ou conteúdo que o runtime não cria

export interface Leftover {
  readonly name: string;
  readonly reason: LeftoverReason;
  /** `removable` só aparece sem `remove`; `failed` = a remoção foi tentada e não terminou. */
  readonly status: "removable" | "removed" | "kept" | "failed";
}

const STAGE = /^\.backup-[A-Za-z0-9]{6}$/;
const RESTORE = /^\.restore-[0-9a-f]{16}\.sqlite$/;
/** Rascunho do marcador: só hashes e nomes, nenhuma conversa. */
const MARKER_DRAFT = /^\.restore-[0-9a-f]{16}\.marker$/;
const STAGED_FILE = "backup.sqlite";
/** SQLITE_CORRUPT e SQLITE_NOTADB. */
const DAMAGED = new Set([11, 26]);

/** Cada data falha para um lado (cópia no Windows, `utimes`, sistema sem data de criação): só a mais recente vale. */
const lastActivityMs = (stats: { mtimeMs: number; ctimeMs: number; birthtimeMs: number }): number => Math.max(stats.mtimeMs, stats.ctimeMs, stats.birthtimeMs);

/** O que a cópia prova sobre si mesma, comparada com a cadeia do banco atual. */
function inspectCopy(file: string, journal: Journal): LeftoverReason {
  if (lstatSync(file).size === 0) return "incomplete";
  try {
    const { head } = verifyDatabase(file, { immutable: true });
    return journal.hashAt(head.seq) === head.hash ? "duplicate" : "other-history";
  } catch (error) {
    if (!(error instanceof JournalError)) return "unreadable";
    const cause = error.cause as { errcode?: unknown } | undefined;
    const damaged = typeof cause?.errcode === "number" && DAMAGED.has(cause.errcode & 0xff);
    return damaged || error.code === "integrity-check-failed" ? "incomplete" : "unreadable";
  }
}

interface Found {
  readonly reason: LeftoverReason;
  readonly files: string[];
  /** Versão de cada arquivo antes da conferência do conteúdo. */
  readonly versions: string[];
}

function classify(root: string, name: string, owner: number, nowMs: number, journal: Journal): Found {
  const nothing: Found = { reason: "unexpected", files: [], versions: [] };
  const full = path.join(root, name);
  const stats = lstatSync(full);
  const isStage = STAGE.test(name);
  if (stats.uid !== owner || grantsOthers(stats.mode, 0o022) || !(isStage ? stats.isDirectory() : (RESTORE.test(name) || MARKER_DRAFT.test(name)) && stats.isFile() && stats.nlink === 1)) return nothing;
  const files = isStage ? readdirSync(full).map((child) => path.join(full, child)) : [full];
  const versions = files.map(fileVersion);
  const inner = files.map((file) => lstatSync(file));
  if (isStage && (files.some((file) => path.basename(file) !== STAGED_FILE) || inner.some((item) => !item.isFile() || item.nlink !== 1))) return nothing;
  // Relógio que voltou (idade negativa) também conta como recente.
  if (nowMs - Math.max(lastActivityMs(stats), ...inner.map(lastActivityMs)) < LEFTOVER_MIN_AGE_MS) return { reason: "recent", files, versions };
  return { reason: files.length === 0 || MARKER_DRAFT.test(name) ? "incomplete" : inspectCopy(files[0]!, journal), files, versions };
}

/** Relata as sobras e, com `remove`, apaga só as que passam em todas as condições do cabeçalho. */
export function sweepLeftovers(dataDir: string, options: OpenJournalOptions & { remove?: boolean } = {}): readonly Leftover[] {
  const now = options.now ?? (() => new Date());
  if (!path.isAbsolute(dataDir) || isDevicePathOrUnc(dataDir)) throw new JournalError("data-dir-not-absolute");
  // Sem banco, a sobra pode ser a única cópia dos dados: nada a decidir aqui.
  if (!assertPlainFileOrAbsent(path.join(dataDir, JOURNAL_FILE))) throw new JournalError("database-missing");
  return withDataDirLock(dataDir, options.forbiddenRoot, () => sweepLocked(dataDir, now, options.remove === true));
}

function sweepLocked(dataDir: string, now: () => Date, remove: boolean): readonly Leftover[] {
  // De novo, agora com a trava: uma restauração pode ter terminado (ou morrido) no intervalo.
  if (!assertPlainFileOrAbsent(path.join(dataDir, JOURNAL_FILE))) throw new JournalError("database-missing");
  const journal = openJournalLocked(dataDir, { now });
  try {
    const root = realpathSync(dataDir);
    const owner = lstatSync(root);
    if (grantsOthers(owner.mode, 0o022)) throw new JournalError("data-dir-permissions");
    const names = readdirSync(root).filter((name) => name.startsWith(".backup-") || name.startsWith(".restore-")).sort();
    return Object.freeze(names.map((name): Leftover => {
      let found: Found;
      try {
        found = classify(root, name, owner.uid, now().getTime(), journal);
      } catch {
        return Object.freeze({ name, reason: "unreadable", status: "kept" });
      }
      const { reason, files, versions } = found;
      if (reason !== "duplicate" && reason !== "incomplete") return Object.freeze({ name, reason, status: "kept" });
      if (!remove) return Object.freeze({ name, reason, status: "removable" });
      try {
        if (files.some((file, index) => fileVersion(file) !== versions[index])) return Object.freeze({ name, reason: "unexpected", status: "kept" });
        // Nome por nome, sem recursão: nada além do que foi conferido pode sair.
        for (const file of files) unlinkSync(file);
        if (STAGE.test(name)) rmdirSync(path.join(root, name));
        return Object.freeze({ name, reason, status: "removed" });
      } catch {
        return Object.freeze({ name, reason, status: "failed" });
      }
    }));
  } finally {
    journal.close();
  }
}
