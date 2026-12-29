/**
 * Journal SQLite do runtime (Bloco 7; ADR 0007, proposta).
 *
 * Desenho: os armazenamentos continuam em memória (leitura síncrona, sem `await`
 * no caminho do chat, ADR 0003 seção 4.2). Cada unidade publicada grava UMA linha
 * numa tabela somente de acréscimo, dentro de `BEGIN IMMEDIATE … COMMIT`, ANTES
 * da troca de referências em memória terminar; falha em qualquer ponto →
 * `ROLLBACK` e a Unit of Work restaura a memória (503). Na inicialização a cadeia
 * é conferida e reproduzida nos armazenamentos.
 *
 * Integridade:
 * - gatilhos recusam UPDATE e DELETE em `journal` e `schema_migrations`;
 * - hash encadeado: `hash = sha256(prev ‖ seq ‖ recorded_at ‖ payload)`; qualquer
 *   alteração, remoção ou reordenação no meio da cadeia impede a inicialização;
 * - `PRAGMA integrity_check` na abertura; migrações com SHA-256 conferido; banco de
 *   versão mais nova que o código → recusa;
 * - bloqueio exclusivo (`locking_mode=EXCLUSIVE`): um segundo processo não abre o
 *   mesmo banco (nem o runtime, nem a CLI de backup).
 *
 * Limite conhecido: quem tem acesso de escrita ao arquivo pode reescrever a cadeia
 * inteira; a cabeça registrada no manifesto do backup detecta isso na comparação.
 * O texto das conversas fica em claro no disco (cifragem: decisão pendente).
 */

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import type { ConversationDto, MessageDto } from "../../../../packages/contracts/src/chat.ts";
import { isInsideDir } from "../config.ts";
import type { StoredEvent } from "../events/eventStore.ts";
import type { TaskRecord } from "../tasks/planRepository.ts";

/** Operação registrada por uma unidade publicada (dados já validados pelos armazenamentos). */
export type JournalOp =
  | { readonly op: "events"; readonly origin: "append" | "planning"; readonly entries: readonly StoredEvent[] }
  | { readonly op: "conversation"; readonly dto: ConversationDto }
  | { readonly op: "messages"; readonly messages: readonly MessageDto[] }
  | { readonly op: "task"; readonly record: TaskRecord }
  | { readonly op: "idempotency"; readonly key: string; readonly hash: string; readonly response: unknown; readonly expiresAt: number };

/** O que a Unit of Work e o Event Store precisam do journal. */
export interface JournalCommitter {
  /**
   * Grava `ops` numa linha nova e executa `apply` na MESMA transação. Qualquer
   * exceção (gravação, `apply` ou COMMIT) → ROLLBACK e a exceção é relançada:
   * quem chama desfaz a memória. Sem `ops`, só executa `apply`.
   */
  commit(ops: readonly JournalOp[], apply: () => void): void;
}

export interface JournalHead {
  readonly seq: number;
  readonly hash: string;
}

export interface Journal extends JournalCommitter {
  readonly file: string;
  /**
   * Operações de todas as linhas, em ordem, lidas e conferidas na abertura. Entregues UMA
   * vez (B4, alternativa A): depois da reprodução na inicialização o journal não retém o
   * histórico em memória; uma segunda chamada lança `ops-already-taken`.
   */
  takeOps(): readonly JournalOp[];
  head(): JournalHead;
  /** Hash da linha `seq` na cadeia atual (0 = gênese); `null` se ela não existe. */
  hashAt(seq: number): string | null;
  close(): void;
}

export class JournalError extends Error {
  readonly code: string;
  constructor(code: string, options?: { cause: unknown }) {
    super(`journal: ${code}`, options);
    this.name = "JournalError";
    this.code = code;
  }
}

export const JOURNAL_FILE = "runtime.sqlite";
export const BACKUP_FORMAT = "agentes-runtime-backup";
export const GENESIS_HASH = "0".repeat(64);
const HEX64 = /^[0-9a-f]{64}$/;

interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/** Migrações só para frente; o SHA-256 do SQL aplicado é conferido a cada abertura. */
export const MIGRATIONS: readonly Migration[] = Object.freeze([
  Object.freeze({
    version: 1,
    name: "journal",
    sql: [
      "CREATE TABLE journal (",
      "  seq INTEGER PRIMARY KEY CHECK (seq >= 1),",
      "  recorded_at TEXT NOT NULL,",
      "  payload TEXT NOT NULL,",
      "  prev_hash TEXT NOT NULL CHECK (length(prev_hash) = 64),",
      "  hash TEXT NOT NULL UNIQUE CHECK (length(hash) = 64)",
      ") STRICT;",
      "CREATE TRIGGER journal_no_update BEFORE UPDATE ON journal BEGIN SELECT RAISE(ABORT, 'journal append-only'); END;",
      "CREATE TRIGGER journal_no_delete BEFORE DELETE ON journal BEGIN SELECT RAISE(ABORT, 'journal append-only'); END;",
    ].join("\n"),
  }),
]);

const MIGRATIONS_TABLE = [
  "CREATE TABLE IF NOT EXISTS schema_migrations (",
  "  version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at TEXT NOT NULL",
  ") STRICT;",
  "CREATE TRIGGER IF NOT EXISTS schema_migrations_no_update BEFORE UPDATE ON schema_migrations BEGIN SELECT RAISE(ABORT, 'append-only'); END;",
  "CREATE TRIGGER IF NOT EXISTS schema_migrations_no_delete BEFORE DELETE ON schema_migrations BEGIN SELECT RAISE(ABORT, 'append-only'); END;",
].join("\n");

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

export function rowHash(prev: string, seq: number, recordedAt: string, payload: string): string {
  return sha256(`${prev}\n${seq}\n${recordedAt}\n${payload}`);
}

/**
 * Arquivo regular, sem link e sem hardlink (mesma regra do catálogo, V-I10).
 * Ausente → `false`; qualquer outra coisa → erro.
 */
export function assertPlainFileOrAbsent(file: string): boolean {
  let stats;
  try {
    stats = lstatSync(file);
  } catch (error) {
    // Só "não existe" é ausência: um erro de permissão ou de disco não pode virar banco novo.
    if ((error as { code?: unknown }).code === "ENOENT") return false;
    throw new JournalError("file-unavailable", { cause: error });
  }
  if (stats.isSymbolicLink() || !stats.isFile()) throw new JournalError("not-a-regular-file");
  if (stats.nlink !== 1) throw new JournalError("hardlinked-file");
  return true;
}

/** UNC, `\\?\`, `\\.\` e `//`: recusados (revisão adversarial de 2026-12-23, achado 2). */
export const isDevicePathOrUnc = (value: string): boolean => /^[\\/]{2}/.test(value);

/**
 * `child` (já existente) fica dentro de `root`? Comparação pelo caminho REAL
 * (`realpathSync.native`: resolve junções, links e nomes curtos 8.3), sem caixa no
 * Windows. A comparação só textual aceitava junção num diretório pai, `\\?\`, UNC e 8.3.
 */
export function isInsideRoot(child: string, root: string): boolean {
  const fold = (value: string): string => (process.platform === "win32" ? value.toLowerCase() : value);
  // Caminho que ainda não existe: resolve o ancestral existente mais próximo e acrescenta o resto,
  // para decidir ANTES de criar qualquer diretório (nada é criado dentro do repositório).
  const real = (value: string): string => {
    let existing = path.resolve(value);
    const rest: string[] = [];
    for (;;) {
      try {
        return fold(path.join(realpathSync.native(existing), ...rest));
      } catch {
        const parent = path.dirname(existing);
        if (parent === existing) throw new JournalError("path-unresolvable");
        rest.unshift(path.basename(existing));
        existing = parent;
      }
    }
  };
  return isInsideDir(real(child), real(root));
}

/**
 * Diretório de dados: criado (0700 no POSIX) se faltar; link ou não diretório → recusa;
 * com `forbiddenRoot`, o caminho REAL não pode ficar dentro dele (o banco guarda o texto
 * das conversas e não pode ser legível por agentes nem ir para um commit).
 */
export function prepareDataDir(dir: string, forbiddenRoot?: string): void {
  if (!path.isAbsolute(dir) || isDevicePathOrUnc(dir)) throw new JournalError("data-dir-not-absolute");
  if (forbiddenRoot !== undefined && isInsideRoot(dir, forbiddenRoot)) throw new JournalError("data-dir-inside-repository");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stats = lstatSync(dir);
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new JournalError("data-dir-not-a-directory");
  // Conferência repetida depois de criar (troca de um ancestral por junção no intervalo).
  if (forbiddenRoot !== undefined && isInsideRoot(dir, forbiddenRoot)) throw new JournalError("data-dir-inside-repository");
}

/** Trava do diretório de dados. Nunca é apagada: sem o nome, dois processos travariam arquivos diferentes. */
const LOCK_FILE = "maintenance.lock";
/** Existe do início da restauração até haver de novo um banco conferido no lugar (ver `RestoreMarker`). */
export const RESTORE_MARKER = ".restore-pending";

/** Cria um arquivo vazio e só nosso; se já existir, exige que seja um arquivo comum. */
function ensureEmptyFile(file: string): void {
  if (assertPlainFileOrAbsent(file)) return;
  try {
    closeSync(openSync(file, "wx", 0o600));
  } catch (error) {
    if ((error as { code?: unknown }).code !== "EEXIST") throw new JournalError("data-dir-unavailable");
  }
}

/**
 * Executa `run` com a trava do diretório de dados. Restauração, backup e limpeza a seguram do começo
 * ao fim; o runtime, só enquanto abre o banco (depois vale o bloqueio do próprio banco). O bloqueio do
 * banco não basta: na restauração o arquivo troca de nome e, por um instante, não existe.
 *
 * É o mesmo bloqueio de arquivo do SQLite que o journal usa: vale entre processos DESTE código na
 * mesma máquina, e o sistema o solta se o processo morrer. Não impede outro programa de mexer na pasta.
 */
export function withDataDirLock<T>(dataDir: string, forbiddenRoot: string | undefined, run: () => T): T {
  prepareDataDir(dataDir, forbiddenRoot);
  const file = path.join(dataDir, LOCK_FILE);
  ensureEmptyFile(file);
  let lock: DatabaseSync;
  try {
    lock = new DatabaseSync(file, { allowExtension: false, timeout: 0 });
  } catch (error) {
    throw new JournalError("lock-file-unavailable", { cause: error });
  }
  try {
    try {
      lock.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      // Trava ocupada, trava corrompida e trava inacessível pedem ações diferentes de quem opera.
      const code = sqliteFailure(error);
      throw new JournalError(code === "database-corrupt" ? "lock-file-corrupt" : code === "database-unavailable" ? "lock-file-unavailable" : code, { cause: error });
    }
    return run();
  } finally {
    lock.close();
  }
}

/** Código próprio para cada família de erro do SQLite: "em uso" só quando ele diz que está em uso. */
function sqliteFailure(error: unknown): "database-locked-or-unavailable" | "database-corrupt" | "database-unavailable" {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  const primary = typeof code === "number" ? code & 0xff : 0;
  if (primary === 5 || primary === 6) return "database-locked-or-unavailable"; // BUSY, LOCKED
  if (primary === 11 || primary === 26) return "database-corrupt"; // CORRUPT, NOTADB
  return "database-unavailable";
}

/** Identidade e versão de um arquivo: muda se ele for trocado ou alterado. */
export function fileVersion(file: string): string {
  const stats = lstatSync(file, { bigint: true });
  return [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(":");
}

function openDatabase(file: string | URL, readOnly: boolean): DatabaseSync {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly, enableForeignKeyConstraints: true, allowExtension: false, timeout: 0 });
  } catch {
    throw new JournalError("open-failed");
  }
  try {
    db.exec("PRAGMA trusted_schema = OFF;");
    if (!readOnly) {
      // Bloqueio exclusivo adquirido já na primeira escrita/leitura (BEGIN IMMEDIATE abaixo).
      db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
      db.exec("BEGIN IMMEDIATE; COMMIT;");
    }
  } catch (error) {
    db.close();
    throw new JournalError(sqliteFailure(error), { cause: error });
  }
  return db;
}

function checkIntegrity(db: DatabaseSync): void {
  const rows = db.prepare("PRAGMA integrity_check").all() as Array<Record<string, unknown>>;
  if (rows.length !== 1 || Object.values(rows[0]!)[0] !== "ok") throw new JournalError("integrity-check-failed");
}

function migrate(db: DatabaseSync, readOnly: boolean, now: () => Date): void {
  if (!readOnly) db.exec(MIGRATIONS_TABLE);
  const hasTable = db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get() as { n: number };
  if (hasTable.n !== 1) throw new JournalError("schema-missing");
  const applied = db.prepare("SELECT version, name, sha256 FROM schema_migrations ORDER BY version").all() as Array<{ version: number; name: string; sha256: string }>;
  for (const [index, row] of applied.entries()) {
    const known = MIGRATIONS[index];
    if (!known || row.version !== known.version) throw new JournalError("schema-newer-or-unknown");
    if (row.name !== known.name || row.sha256 !== sha256(known.sql)) throw new JournalError("migration-tampered");
  }
  const pending = MIGRATIONS.slice(applied.length);
  if (pending.length === 0) return;
  if (readOnly) throw new JournalError("schema-outdated");
  db.exec("BEGIN IMMEDIATE");
  try {
    const record = db.prepare("INSERT INTO schema_migrations (version, name, sha256, applied_at) VALUES (?, ?, ?, ?)");
    for (const migration of pending) {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, sha256(migration.sql), now().toISOString());
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error instanceof JournalError ? error : new JournalError("migration-failed");
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

/** Forma de cada operação (o conteúdo é validado pelos armazenamentos na reidratação). */
function parseOp(value: unknown): JournalOp {
  if (!isObject(value) || typeof value.op !== "string") throw new JournalError("payload-invalid");
  switch (value.op) {
    case "events":
      if (hasExactKeys(value, ["op", "origin", "entries"]) && (value.origin === "append" || value.origin === "planning") && Array.isArray(value.entries) && value.entries.length > 0) return value as unknown as JournalOp;
      break;
    case "conversation":
      if (hasExactKeys(value, ["op", "dto"]) && isObject(value.dto)) return value as unknown as JournalOp;
      break;
    case "messages":
      if (hasExactKeys(value, ["op", "messages"]) && Array.isArray(value.messages) && value.messages.length > 0) return value as unknown as JournalOp;
      break;
    case "task":
      if (hasExactKeys(value, ["op", "record"]) && isObject(value.record)) return value as unknown as JournalOp;
      break;
    case "idempotency":
      if (hasExactKeys(value, ["op", "key", "hash", "response", "expiresAt"]) && typeof value.key === "string" && typeof value.hash === "string" && Number.isSafeInteger(value.expiresAt)) return value as unknown as JournalOp;
      break;
    default:
      break;
  }
  throw new JournalError("payload-invalid");
}

/** Lê e confere a cadeia inteira; devolve as operações e a cabeça. */
function readChain(db: DatabaseSync): { ops: JournalOp[]; head: JournalHead } {
  const ops: JournalOp[] = [];
  let head: JournalHead = { seq: 0, hash: GENESIS_HASH };
  const rows = db.prepare("SELECT seq, recorded_at, payload, prev_hash, hash FROM journal ORDER BY seq").iterate() as Iterable<{ seq: number; recorded_at: string; payload: string; prev_hash: string; hash: string }>;
  for (const row of rows) {
    if (row.seq !== head.seq + 1) throw new JournalError("chain-gap");
    if (row.prev_hash !== head.hash || !HEX64.test(row.hash)) throw new JournalError("chain-broken");
    if (rowHash(row.prev_hash, row.seq, row.recorded_at, row.payload) !== row.hash) throw new JournalError("chain-hash-mismatch");
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.payload);
    } catch {
      throw new JournalError("payload-invalid");
    }
    if (!isObject(parsed) || !hasExactKeys(parsed, ["ops"]) || !Array.isArray(parsed.ops) || parsed.ops.length === 0) throw new JournalError("payload-invalid");
    for (const op of parsed.ops) ops.push(parseOp(op));
    head = { seq: row.seq, hash: row.hash };
  }
  return { ops, head };
}

export interface OpenJournalOptions {
  now?: () => Date;
  /** Raiz do repositório: diretório de dados ou destino de backup dentro dela (caminho real) → recusa. */
  forbiddenRoot?: string;
}

/** Abre (ou cria) o journal em `<dataDir>/runtime.sqlite`, conferindo esquema, integridade e cadeia. */
export function openJournal(dataDir: string, options: OpenJournalOptions = {}): Journal {
  return withDataDirLock(dataDir, options.forbiddenRoot, () => openJournalLocked(dataDir, options));
}

/** `openJournal` para quem JÁ está dentro de `withDataDirLock`. */
export function openJournalLocked(dataDir: string, options: OpenJournalOptions = {}): Journal {
  const now = options.now ?? (() => new Date());
  const file = path.join(dataDir, JOURNAL_FILE);
  const present = assertPlainFileOrAbsent(file) && lstatSync(file).size > 0;
  if (present) settlePendingRestore(dataDir, file);
  else {
    // Revisão adversarial de 2026-12-23 (achado 1): WAL/SHM sem banco seriam reproduzidos pelo SQLite
    // num banco novo (o WAL não identifica o banco) → recusa. Com um banco de 0 byte, ele APAGA o WAL.
    assertNoOrphans(file);
    // Sem banco (ou com um arquivo de 0 byte) e com qualquer rastro de restauração, criar um banco vazio
    // esconderia os dados. Repetir a restauração resolve (o banco anterior está em `.replaced-*`).
    if (restoreTraces(dataDir).length > 0) throw new JournalError("restore-interrupted");
  }
  const db = openDatabase(file, false);
  let head: JournalHead;
  let ops: JournalOp[] | null;
  try {
    checkIntegrity(db);
    migrate(db, false, now);
    ({ ops, head } = readChain(db));
    // PD-20: banco sem nenhuma linha ao lado de rastros de restauração é o que uma versão antiga do
    // código cria quando inicia no meio da troca. Os dados estão nos rastros, não aqui.
    if (head.seq === 0 && restoreTraces(dataDir).length > 0) throw new JournalError("restore-interrupted");
  } catch (error) {
    db.close();
    throw error instanceof JournalError ? error : new JournalError("open-failed", { cause: error });
  }
  const insert = db.prepare("INSERT INTO journal (seq, recorded_at, payload, prev_hash, hash) VALUES (?, ?, ?, ?, ?)");
  let closed = false;

  return Object.freeze({
    file,
    takeOps(): readonly JournalOp[] {
      if (ops === null) throw new JournalError("ops-already-taken");
      const taken = Object.freeze(ops);
      ops = null;
      return taken;
    },
    head: () => head,
    hashAt(seq: number): string | null {
      if (seq === 0) return GENESIS_HASH;
      const row = db.prepare("SELECT hash FROM journal WHERE seq = ?").get(seq) as { hash: string } | undefined;
      return row?.hash ?? null;
    },
    commit(entries: readonly JournalOp[], apply: () => void): void {
      if (closed) throw new JournalError("closed");
      if (entries.length === 0) {
        apply();
        return;
      }
      const payload = JSON.stringify({ ops: entries });
      const seq = head.seq + 1;
      const recordedAt = now().toISOString();
      const hash = rowHash(head.hash, seq, recordedAt, payload);
      db.exec("BEGIN IMMEDIATE");
      try {
        insert.run(seq, recordedAt, payload, head.hash, hash);
        apply();
        db.exec("COMMIT");
      } catch (error) {
        if (db.isTransaction) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // A exceção original prevalece; a memória é restaurada por quem chamou.
          }
        }
        throw error;
      }
      head = { seq, hash };
    },
    close(): void {
      if (closed) return;
      closed = true;
      db.close();
    },
  });
}

/** Estado reconstruído a partir das operações (última escrita vence; mensagens e eventos acumulam). */
export interface ReducedJournal {
  readonly events: ReadonlyArray<{ readonly stored: StoredEvent; readonly origin: "append" | "planning" }>;
  readonly conversations: readonly ConversationDto[];
  readonly messages: readonly MessageDto[];
  readonly tasks: readonly TaskRecord[];
  readonly idempotency: ReadonlyArray<{ readonly key: string; readonly hash: string; readonly response: unknown; readonly expiresAt: number }>;
}

export function reduceJournal(ops: readonly JournalOp[]): ReducedJournal {
  const events: Array<{ stored: StoredEvent; origin: "append" | "planning" }> = [];
  const conversations = new Map<string, ConversationDto>();
  const messages: MessageDto[] = [];
  const tasks = new Map<string, TaskRecord>();
  const idempotency = new Map<string, { key: string; hash: string; response: unknown; expiresAt: number }>();
  for (const op of ops) {
    switch (op.op) {
      case "events":
        for (const stored of op.entries) events.push({ stored, origin: op.origin });
        break;
      case "conversation":
        conversations.set(op.dto.id, op.dto);
        break;
      case "messages":
        messages.push(...op.messages);
        break;
      case "task":
        tasks.set(op.record.id, op.record);
        break;
      case "idempotency":
        idempotency.set(op.key, { key: op.key, hash: op.hash, response: op.response, expiresAt: op.expiresAt });
        break;
    }
  }
  return { events, conversations: [...conversations.values()], messages, tasks: [...tasks.values()], idempotency: [...idempotency.values()] };
}

export interface VerifyResult {
  readonly schemaVersion: number;
  readonly head: JournalHead;
  readonly rows: number;
  readonly ops: number;
}

/**
 * Confere um arquivo de banco (backup ou banco parado): integridade, esquema e cadeia. Somente leitura.
 * `immutable`: o SQLite também não cria `-wal`/`-shm` ao lado (só para arquivo que ninguém altera).
 */
export function verifyDatabase(file: string, options: { immutable?: boolean } = {}): VerifyResult {
  if (!assertPlainFileOrAbsent(file)) throw new JournalError("file-missing");
  let source: string | URL = file;
  if (options.immutable === true) {
    source = pathToFileURL(file);
    source.searchParams.set("immutable", "1");
  }
  const db = openDatabase(source, true);
  try {
    checkIntegrity(db);
    migrate(db, true, () => new Date());
    const { ops, head } = readChain(db);
    return Object.freeze({ schemaVersion: SCHEMA_VERSION, head, rows: head.seq, ops: ops.length });
  } catch (error) {
    throw error instanceof JournalError ? error : new JournalError("verify-failed", { cause: error });
  } finally {
    db.close();
  }
}

export interface BackupManifest {
  readonly format: typeof BACKUP_FORMAT;
  readonly schemaVersion: number;
  readonly headSeq: number;
  readonly headHash: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly createdAt: string;
}

export const manifestPathFor = (backupFile: string): string => `${backupFile}.manifest.json`;

/**
 * O modo POSIX dá a grupo ou outros algum dos acessos de `mask`? No Windows o modo do Node não
 * representa a ACL (o arquivo herda a da pasta): lá esta conferência não prova nada e é omitida.
 */
export const grantsOthers = (mode: number, mask: number): boolean => process.platform !== "win32" && (mode & mask) !== 0;

/**
 * Pasta privada (0700) para preparar o backup, DENTRO do diretório de dados: quem pode mexer ali
 * já alcança o próprio banco, então a cópia não ganha nenhum leitor novo. Na pasta de destino, o
 * dono dela poderia trocar a pasta de preparo antes de o SQLite gravar (CodeQL 5, 2026-12-28).
 */
function createBackupStage(dataDir: string): string {
  const root = realpathSync(dataDir);
  const owner = lstatSync(root);
  if (grantsOthers(owner.mode, 0o022)) throw new JournalError("data-dir-permissions");
  const stage = mkdtempSync(path.join(root, ".backup-"));
  const stats = lstatSync(stage);
  if (!stats.isDirectory() || stats.uid !== owner.uid || grantsOthers(stats.mode, 0o077)) {
    rmdirSync(stage);
    throw new JournalError("data-dir-permissions");
  }
  return stage;
}

/** Arquivo final criado por NÓS (exclusivo, 0600), usado só pelo descritor. */
interface ReservedFile {
  readonly file: string;
  readonly fd: number;
  readonly dev: bigint;
  readonly ino: bigint;
}

/** Desfaz uma reserva: esvazia pelo descritor (vale mesmo que o nome tenha sido trocado) e só apaga o nome se ainda for o nosso arquivo. */
function discardReserved(reserved: ReservedFile): void {
  try {
    ftruncateSync(reserved.fd, 0);
  } finally {
    closeSync(reserved.fd);
  }
  let current;
  try {
    current = lstatSync(reserved.file, { bigint: true });
  } catch {
    return; // o nome já não existe
  }
  if (current.dev === reserved.dev && current.ino === reserved.ino) unlinkSync(reserved.file);
}

/** Confere pelo descritor que o arquivo é comum, sem outro vínculo e sem acesso de terceiros. */
function assertPrivate(reserved: ReservedFile): void {
  const stats = fstatSync(reserved.fd, { bigint: true });
  if (!stats.isFile() || stats.nlink !== 1n) throw new JournalError("backup-destination-changed");
  if (grantsOthers(Number(stats.mode), 0o077)) throw new JournalError("backup-permissions");
}

/**
 * Cria o arquivo final com criação EXCLUSIVA (`wx`: qualquer coisa já existente no nome, inclusive
 * arquivo vazio, hardlink ou link pendente, recusa) e confere tudo ANTES de receber dados.
 */
function reserveFile(file: string): ReservedFile {
  let fd: number;
  try {
    fd = openSync(file, "wx+", 0o600);
  } catch (error) {
    throw new JournalError((error as { code?: unknown }).code === "EEXIST" ? "backup-exists" : "backup-destination-unavailable");
  }
  const stats = fstatSync(fd, { bigint: true });
  const reserved: ReservedFile = { file, fd, dev: stats.dev, ino: stats.ino };
  try {
    assertPrivate(reserved);
  } catch (error) {
    discardReserved(reserved);
    throw error;
  }
  return reserved;
}

/** Grava pelo descritor, relê do disco e confere que o nome final ainda é o nosso arquivo. */
function fillReserved(reserved: ReservedFile, data: Buffer): void {
  writeFileSync(reserved.fd, data);
  fsyncSync(reserved.fd);
  const back = Buffer.alloc(data.length + 1);
  let length = 0;
  while (length < back.length) {
    const read = readSync(reserved.fd, back, length, back.length - length, length);
    if (read === 0) break;
    length += read;
  }
  if (length !== data.length || sha256(back.subarray(0, length)) !== sha256(data)) throw new JournalError("backup-write-mismatch");
  assertPrivate(reserved);
  const named = lstatSync(reserved.file, { bigint: true });
  if (!named.isFile() || named.dev !== reserved.dev || named.ino !== reserved.ino) throw new JournalError("backup-destination-changed");
}

/** Publica o par banco + manifesto sem sobrescrever nada; qualquer falha desfaz os dois. */
function publishBackup(destFile: string, bytes: Buffer, manifest: BackupManifest, forbiddenRoot: string | undefined): void {
  const reserved: ReservedFile[] = [];
  try {
    // Os dois nomes são reservados antes de qualquer dado.
    const database = reserveFile(destFile);
    reserved.push(database);
    const description = reserveFile(manifestPathFor(destFile));
    reserved.push(description);
    // Repetida depois de criar: a pasta pode ter virado junção para dentro do repositório.
    if (forbiddenRoot !== undefined && isInsideRoot(path.dirname(destFile), forbiddenRoot)) throw new JournalError("backup-inside-repository");
    fillReserved(database, bytes);
    fillReserved(description, Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"));
  } catch (error) {
    let undone = true;
    for (const item of reserved) {
      try {
        discardReserved(item);
      } catch {
        undone = false;
      }
    }
    if (!undone) throw new JournalError("backup-cleanup-failed");
    throw error instanceof JournalError ? error : new JournalError("backup-publish-failed");
  }
  for (const item of reserved) closeSync(item.fd);
}

/** Copia o banco para a pasta privada, converte para arquivo único e confere integridade e cabeça. */
function stageBackup(source: DatabaseSync, stage: string, head: JournalHead): Buffer {
  const staged = path.join(stage, "backup.sqlite");
  try {
    source.prepare("VACUUM INTO ?").run(staged);
  } catch {
    throw new JournalError("backup-failed");
  }
  chmodSync(staged, 0o600);
  const copy = new DatabaseSync(staged, { allowExtension: false });
  try {
    copy.exec("PRAGMA journal_mode = DELETE;");
  } finally {
    copy.close();
  }
  const verified = verifyDatabase(staged);
  if (verified.head.seq !== head.seq || verified.head.hash !== head.hash) throw new JournalError("backup-head-mismatch");
  return readFileSync(staged);
}

/**
 * Backup com o runtime PARADO (o bloqueio exclusivo impede abrir o banco em uso). O SQLite nunca
 * grava no caminho de destino: `VACUUM INTO` vai para uma pasta privada, a cópia é conferida ali e
 * só então publicada em arquivos novos, 0600, criados com exclusividade. O manifesto leva o SHA-256
 * dos bytes conferidos e a cabeça da cadeia. Destino existente → recusa (nunca sobrescreve).
 *
 * Limite: um processo com a MESMA conta do runtime lê o banco original; nada aqui protege disso. No
 * Windows, quem lê o backup é quem a ACL herdada da pasta de destino permitir: use uma pasta privada.
 */
export function backupDatabase(dataDir: string, destFile: string, options: OpenJournalOptions = {}): BackupManifest {
  const now = options.now ?? (() => new Date());
  if (!path.isAbsolute(destFile) || isDevicePathOrUnc(destFile)) throw new JournalError("backup-path-not-absolute");
  if (options.forbiddenRoot !== undefined && isInsideRoot(path.dirname(destFile), options.forbiddenRoot)) throw new JournalError("backup-inside-repository");
  // Backup de diretório sem banco não cria um banco vazio.
  if (!assertPlainFileOrAbsent(path.join(dataDir, JOURNAL_FILE))) throw new JournalError("database-missing");
  // A trava vai do preparo à limpeza: `sweepLeftovers` depende disso para saber que uma pasta
  // `.backup-*` não tem dono vivo, e nenhuma restauração troca o banco no meio.
  return withDataDirLock(dataDir, options.forbiddenRoot, () => {
    if (!assertPlainFileOrAbsent(path.join(dataDir, JOURNAL_FILE))) throw new JournalError("database-missing");
    const journal = openJournalLocked(dataDir, { now });
    const head = journal.head();
    journal.close();
    const source = openDatabase(path.join(dataDir, JOURNAL_FILE), false);
    try {
      return stageAndPublish(source, dataDir, destFile, head, now, options.forbiddenRoot);
    } finally {
      source.close();
    }
  });
}

function stageAndPublish(source: DatabaseSync, dataDir: string, destFile: string, head: JournalHead, now: () => Date, forbiddenRoot: string | undefined): BackupManifest {
  const stage = createBackupStage(dataDir);
  let manifest: BackupManifest;
  try {
    const bytes = stageBackup(source, stage, head);
    manifest = Object.freeze({
      format: BACKUP_FORMAT,
      schemaVersion: SCHEMA_VERSION,
      headSeq: head.seq,
      headHash: head.hash,
      sha256: sha256(bytes),
      bytes: bytes.length,
      createdAt: now().toISOString(),
    });
    publishBackup(destFile, bytes, manifest, forbiddenRoot);
  } finally {
    // Só a nossa pasta privada, de nome aleatório; `rmSync` não segue links. Se não sair, o erro
    // aparece: resta uma cópia das conversas no diretório de dados.
    try {
      rmSync(stage, { recursive: true, force: true });
    } catch {
      throw new JournalError("backup-cleanup-failed");
    }
  }
  return manifest;
}

function readManifest(backupFile: string): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPathFor(backupFile), "utf8"));
  } catch {
    throw new JournalError("manifest-missing-or-invalid");
  }
  const keys = ["format", "schemaVersion", "headSeq", "headHash", "sha256", "bytes", "createdAt"];
  if (!isObject(parsed) || !hasExactKeys(parsed, keys) || parsed.format !== BACKUP_FORMAT || !Number.isSafeInteger(parsed.schemaVersion) || !Number.isSafeInteger(parsed.headSeq)
    || typeof parsed.headHash !== "string" || !HEX64.test(parsed.headHash) || typeof parsed.sha256 !== "string" || !HEX64.test(parsed.sha256) || !Number.isSafeInteger(parsed.bytes) || typeof parsed.createdAt !== "string") {
    throw new JournalError("manifest-missing-or-invalid");
  }
  return parsed as unknown as BackupManifest;
}

/** O conteúdo exato de um arquivo de banco parado e sem WAL pendente. */
interface ContentId {
  readonly sha256: string;
  readonly bytes: number;
}

export const MARKER_FORMAT = "agentes-runtime-restore";
/** A versão 1 era um arquivo vazio (`a3653f5`): não dizia que banco esperar. */
export const MARKER_VERSION = 2;
const MARKER_MAX_BYTES = 8192;

/**
 * Conteúdo de `RESTORE_MARKER` (PD-20). Diz, antes de qualquer arquivo mudar, quais são os DOIS únicos
 * bancos que podem estar no lugar enquanto a restauração não terminou: o restaurado ou o anterior.
 *
 * O banco é identificado pelo SHA-256 dos bytes, não por inode: o inode é reaproveitado, muda quando a
 * pasta é copiada e não diz nada sobre o conteúdo. A comparação é exata porque nenhum banco é aberto
 * para escrita por este código enquanto o marcador existe. O andamento da operação não é gravado:
 * poderia ficar atrasado em relação ao disco. Ele é deduzido do conteúdo que está no lugar.
 */
export interface RestoreMarker {
  readonly format: typeof MARKER_FORMAT;
  readonly version: typeof MARKER_VERSION;
  /** Identifica a operação e dá nome à cópia: `.restore-<operation>.sqlite`. */
  readonly operation: string;
  readonly startedAt: string;
  readonly target: typeof JOURNAL_FILE;
  readonly expected: ContentId & JournalHead;
  /** Banco que estava no lugar. `trusted: false` = já não se sabia de onde ele vinha: nunca é aceito. */
  readonly previous: (ContentId & { readonly trusted: boolean; readonly preservedAs: string }) | null;
}

const isContentId = (value: Record<string, unknown>): boolean => typeof value.sha256 === "string" && HEX64.test(value.sha256) && Number.isSafeInteger(value.bytes) && (value.bytes as number) > 0;

/**
 * Lê o marcador sem conferir pelo nome e abrir depois (CodeQL 14, js/file-system-race): abre UMA vez e
 * confere o descritor. O nome só é olhado depois, para recusar link (o Windows não tem `O_NOFOLLOW`) e
 * arquivo trocado. `O_NONBLOCK` impede que um FIFO trave a abertura. `null` = o nome não existe.
 */
function readMarkerFile(file: string): Buffer | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    // Link (mesmo sem destino) e diretório também falham aqui: o motivo vem do nome, nunca vira ausência.
    const present = assertPlainFileOrAbsent(file);
    if (!present && (error as { code?: unknown }).code === "ENOENT") return null;
    throw new JournalError("restore-marker-invalid", { cause: error });
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    // Nome comum e com a MESMA identidade do descritor: o arquivo aberto também é comum.
    if (!assertPlainFileOrAbsent(file)) throw new JournalError("restore-marker-invalid");
    const named = lstatSync(file, { bigint: true });
    if (opened.nlink !== 1n || named.dev !== opened.dev || named.ino !== opened.ino) throw new JournalError("restore-marker-invalid");
    // Um byte além do limite basta para saber que o arquivo é grande demais.
    const buffer = Buffer.alloc(MARKER_MAX_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, length);
      if (read === 0) break;
      length += read;
    }
    return buffer.subarray(0, length);
  } catch (error) {
    throw error instanceof JournalError ? error : new JournalError("restore-marker-invalid", { cause: error });
  } finally {
    closeSync(fd);
  }
}

/** Marcador ausente → `null`. Presente e não entendido → erro com o motivo; nunca é tratado como ausente. */
export function readRestoreMarker(dataDir: string): RestoreMarker | null {
  const data = readMarkerFile(path.join(dataDir, RESTORE_MARKER));
  if (data === null) return null;
  if (data.length === 0) throw new JournalError("restore-marker-legacy");
  let value: unknown;
  try {
    value = data.length > MARKER_MAX_BYTES ? null : JSON.parse(data.toString("utf8"));
  } catch (error) {
    throw new JournalError("restore-marker-invalid", { cause: error });
  }
  if (!isObject(value) || value.format !== MARKER_FORMAT) throw new JournalError("restore-marker-invalid");
  if (value.version !== MARKER_VERSION) throw new JournalError("restore-marker-unsupported");
  const { expected, previous } = value;
  const valid = hasExactKeys(value, ["format", "version", "operation", "startedAt", "target", "expected", "previous"])
    && typeof value.operation === "string" && /^[0-9a-f]{16}$/.test(value.operation) && typeof value.startedAt === "string" && value.target === JOURNAL_FILE
    && isObject(expected) && hasExactKeys(expected, ["sha256", "bytes", "seq", "hash"]) && isContentId(expected)
    && Number.isSafeInteger(expected.seq) && (expected.seq as number) >= 0 && typeof expected.hash === "string" && HEX64.test(expected.hash)
    && (previous === null || (isObject(previous) && hasExactKeys(previous, ["sha256", "bytes", "trusted", "preservedAs"]) && isContentId(previous)
      && typeof previous.trusted === "boolean" && typeof previous.preservedAs === "string"));
  if (!valid) throw new JournalError("restore-marker-invalid");
  return value as unknown as RestoreMarker;
}

/** Arquivos que o SQLite põe ao lado do banco e reproduziria sobre QUALQUER banco com aquele nome. */
const SIDECARS = ["-wal", "-shm", "-journal"] as const;
const sidecarsWithData = (file: string, suffixes: readonly string[] = SIDECARS): boolean =>
  suffixes.some((suffix) => assertPlainFileOrAbsent(`${file}${suffix}`) && lstatSync(`${file}${suffix}`).size > 0);

function assertNoOrphans(file: string): void {
  if (sidecarsWithData(file)) throw new JournalError("orphan-wal");
}

/** Tudo o que uma restauração, terminada ou não, deixa no diretório de dados. */
const restoreTraces = (dataDir: string): string[] => readdirSync(dataDir).filter((name) => name.startsWith(".restore-") || name.startsWith(`${JOURNAL_FILE}.replaced-`));

function contentOf(file: string): ContentId {
  const data = readFileSync(file);
  return { sha256: sha256(data), bytes: data.length };
}
const sameContent = (a: ContentId, b: ContentId): boolean => a.sha256 === b.sha256 && a.bytes === b.bytes;

/** Qual dos bancos do marcador está no lugar? `unknown` = nenhum deles, ou há dados pendentes ao lado. */
function databaseInPlace(marker: RestoreMarker, file: string): "restored" | "previous" | "unknown" {
  // Sem WAL pendente os bytes do arquivo são o banco inteiro; com ele, o arquivo não conta tudo.
  if (sidecarsWithData(file, ["-wal", "-journal"])) return "unknown";
  const current = contentOf(file);
  if (sameContent(current, marker.expected)) return "restored";
  return marker.previous?.trusted === true && sameContent(current, marker.previous) ? "previous" : "unknown";
}

/**
 * Há um banco no lugar. Se há também um marcador, a última restauração não terminou: só segue com a
 * prova de que o banco é o restaurado ou o anterior intacto. Só então o marcador sai, e antes de o
 * banco ser aberto para escrita. Sem a prova, nada é tocado e o marcador fica.
 */
function settlePendingRestore(dataDir: string, file: string): void {
  const marker = readRestoreMarker(dataDir);
  if (marker === null) return;
  const state = databaseInPlace(marker, file);
  if (state === "unknown") throw new JournalError("restore-database-unknown");
  const { head } = verifyDatabase(file, { immutable: true });
  if (state === "restored" && (head.seq !== marker.expected.seq || head.hash !== marker.expected.hash)) throw new JournalError("restore-database-unknown");
  // O anterior estava vazio e a restauração não aconteceu: os dados estão no backup, não aqui.
  if (state === "previous" && head.seq === 0) throw new JournalError("restore-interrupted");
  if (!removeRestoreMarker(dataDir)) throw new JournalError("restore-marker-stuck");
}

/** `false` se o sistema não deixou apagar. */
function removeRestoreMarker(dataDir: string): boolean {
  try {
    rmSync(path.join(dataDir, RESTORE_MARKER), { force: true });
  } catch {
    return false;
  }
  try {
    syncDirectory(dataDir);
  } catch {
    // Já saiu. Se uma queda de energia o trouxer de volta, a próxima abertura confere o banco de novo.
  }
  return true;
}

/** Pede ao sistema para gravar os nomes da pasta. O Windows não oferece isso para diretórios. */
function syncDirectory(dir: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Cria um arquivo novo (0600 desde o primeiro byte), grava e confere. Falhou → não sobra nada. */
function writeNewFile(file: string, data: Buffer, failure: string): void {
  let reserved: ReservedFile | null = null;
  try {
    reserved = reserveFile(file);
    fillReserved(reserved, data);
  } catch (error) {
    if (reserved !== null) {
      try {
        discardReserved(reserved);
      } catch {
        throw new JournalError("restore-cleanup-failed", { cause: error });
      }
    }
    throw new JournalError(failure, { cause: error });
  }
  closeSync(reserved.fd);
}

/**
 * Põe o marcador no lugar de uma vez (rascunho + renomeação): ou o anterior, ou o novo inteiro. Um
 * marcador que não entendemos é copiado para `.restore-unknown-<operation>` antes: nunca some.
 */
function writeRestoreMarker(dataDir: string, marker: RestoreMarker, archiveCurrent: boolean): void {
  const file = path.join(dataDir, RESTORE_MARKER);
  if (archiveCurrent) writeNewFile(path.join(dataDir, `.restore-unknown-${marker.operation}`), readFileSync(file), "restore-marker-unavailable");
  const draft = path.join(dataDir, `.restore-${marker.operation}.marker`);
  writeNewFile(draft, Buffer.from(`${JSON.stringify(marker, null, 2)}\n`, "utf8"), "restore-marker-unavailable");
  try {
    renameSync(draft, file);
    syncDirectory(dataDir);
  } catch (error) {
    rmSync(draft, { force: true });
    throw new JournalError("restore-marker-unavailable", { cause: error });
  }
}

/** Banco atual parado, consolidado num arquivo só. */
interface StoredDatabase extends ContentId {
  readonly version: string;
}

/** Confere que o banco atual não está em uso, consolida o WAL nele e registra o conteúdo exato. */
function consolidate(file: string): StoredDatabase {
  if (lstatSync(file).size === 0) assertNoOrphans(file);
  openDatabase(file, false).close();
  if (sidecarsWithData(file, ["-wal", "-journal"])) throw new JournalError("current-wal-not-consolidated");
  clearSpentSidecars(file);
  const version = fileVersion(file);
  return { ...contentOf(file), version };
}

/** Apaga o que não tem dado: `-wal` e `-journal` vazios e o `-shm`, um índice que o SQLite refaz. */
function clearSpentSidecars(file: string): void {
  if (sidecarsWithData(file, ["-wal", "-journal"])) throw new JournalError("orphan-wal");
  for (const suffix of SIDECARS) rmSync(`${file}${suffix}`, { force: true });
}

export interface RestoreResult {
  readonly manifest: BackupManifest;
  /** Banco anterior preservado (renomeado), quando havia um e `replace` foi pedido. */
  readonly preserved: string | null;
  /** `false`: a restauração terminou, mas o marcador não pôde sair; o runtime tenta de novo ao abrir. */
  readonly markerRemoved: boolean;
}

/**
 * Restauração com o runtime PARADO, sob a trava do diretório de dados. Confere manifesto, SHA-256,
 * integridade e cabeça da cadeia do backup; grava uma cópia no diretório de dados, confere a cópia e só
 * então troca por renomeação. Banco existente: só com `replace: true`, e o anterior é PRESERVADO com
 * sufixo `.replaced-<data>` (nunca apagado).
 *
 * Falha antes da troca → o banco atual não é tocado. Falha durante a troca → ela é desfeita. Se não
 * sobrar no lugar um banco conhecido, `RESTORE_MARKER` fica e o runtime recusa iniciar: ele só aceita
 * o banco restaurado ou o anterior, pelo conteúdo (`settlePendingRestore`).
 */
export function restoreDatabase(backupFile: string, dataDir: string, options: { replace?: boolean; now?: () => Date; forbiddenRoot?: string } = {}): RestoreResult {
  const now = options.now ?? (() => new Date());
  const manifest = readManifest(backupFile);
  if (!assertPlainFileOrAbsent(backupFile)) throw new JournalError("backup-missing");
  if (manifest.schemaVersion > SCHEMA_VERSION) throw new JournalError("schema-newer-or-unknown");

  return withDataDirLock(dataDir, options.forbiddenRoot, () => {
    const target = path.join(dataDir, JOURNAL_FILE);
    const exists = assertPlainFileOrAbsent(target);
    if (exists && options.replace !== true) throw new JournalError("target-exists");
    // Achado 1 (Alta): WAL/SHM órfãos seriam reproduzidos sobre o banco restaurado.
    if (!exists) assertNoOrphans(target);
    // Um banco vazio ao lado de rastros nunca abre (`openJournalLocked`): recusa antes de mexer.
    if (manifest.headSeq === 0 && (exists || restoreTraces(dataDir).length > 0)) throw new JournalError("backup-empty");

    const pending = inspectPending(dataDir, exists ? target : null);
    const operation = randomBytes(8).toString("hex");
    const startedAt = now().toISOString();
    const previous = exists ? consolidate(target) : null;
    const preserved = exists ? `${target}.replaced-${startedAt.replace(/[:.]/g, "-")}` : null;
    writeRestoreMarker(dataDir, {
      format: MARKER_FORMAT,
      version: MARKER_VERSION,
      operation,
      startedAt,
      target: JOURNAL_FILE,
      expected: { sha256: manifest.sha256, bytes: manifest.bytes, seq: manifest.headSeq, hash: manifest.headHash },
      previous: previous === null || preserved === null ? null : { sha256: previous.sha256, bytes: previous.bytes, trusted: pending.trusted, preservedAs: path.basename(preserved) },
    }, pending.unreadable);
    const state = { previousInPlace: exists };
    try {
      const copy = copyVerified(backupFile, path.join(dataDir, `.restore-${operation}.sqlite`), manifest);
      swapIn(copy, target, previous, preserved, manifest, state);
    } catch (error) {
      // Voltou tudo ao que era: o marcador sai, a não ser que já não se soubesse que banco era aquele.
      // Se não sair, a próxima abertura confere o banco anterior pelo conteúdo e tenta de novo.
      if (state.previousInPlace && pending.trusted) removeRestoreMarker(dataDir);
      throw error;
    }
    return Object.freeze({ manifest, preserved, markerRemoved: removeRestoreMarker(dataDir) });
  });
}

/** Restauração anterior sem fim: o banco no lugar é um dos que ela previa? Olhado ANTES de tocar nele. */
function inspectPending(dataDir: string, target: string | null): { trusted: boolean; unreadable: boolean } {
  try {
    const marker = readRestoreMarker(dataDir);
    return { trusted: marker === null || (target !== null && databaseInPlace(marker, target) !== "unknown"), unreadable: false };
  } catch (error) {
    if (error instanceof JournalError && error.code.startsWith("restore-marker-")) return { trusted: false, unreadable: true };
    throw error;
  }
}

interface VerifiedCopy {
  readonly file: string;
  /** `fileVersion` de antes da conferência: igual na hora da troca, é o conteúdo conferido. */
  readonly version: string;
}

/** Apaga a cópia só se ainda for o arquivo que criamos, com o conteúdo que gravamos. */
function discardCopy(copy: VerifiedCopy): void {
  let current: string;
  try {
    current = fileVersion(copy.file);
  } catch {
    return; // já não existe
  }
  // Sem a data dos metadados: a renomeação a muda no Linux. Alterada por outro → fica para uma pessoa.
  const written = (version: string): string => version.split(":", 4).join(":");
  if (written(current) === written(copy.version)) unlinkSync(copy.file);
}

/** Achado 4 (TOCTOU): toda a verificação é feita na CÓPIA que será usada, não no original. */
function copyVerified(backupFile: string, file: string, manifest: BackupManifest): VerifiedCopy {
  let data: Buffer;
  try {
    data = readFileSync(backupFile);
  } catch (error) {
    throw new JournalError("backup-unreadable", { cause: error });
  }
  if (data.length !== manifest.bytes || sha256(data) !== manifest.sha256) throw new JournalError("backup-checksum-mismatch");
  // Gravada e sincronizada antes da troca: uma queda de energia não pode deixar no lugar um banco de 0 byte.
  writeNewFile(file, data, "restore-copy-failed");
  const copy: VerifiedCopy = { file, version: fileVersion(file) };
  try {
    const verified = verifyDatabase(file, { immutable: true });
    if (verified.head.seq !== manifest.headSeq || verified.head.hash !== manifest.headHash) throw new JournalError("backup-head-mismatch");
  } catch (error) {
    discardCopy(copy);
    throw error;
  }
  return copy;
}

/** Põe a cópia conferida no lugar do banco. Qualquer falha desfaz as renomeações já feitas. */
function swapIn(copy: VerifiedCopy, target: string, previous: StoredDatabase | null, preserved: string | null, manifest: BackupManifest, state: { previousInPlace: boolean }): void {
  const moved: Array<readonly [string, string]> = [];
  const move = (from: string, to: string): void => {
    // No POSIX a renomeação sobrescreve em silêncio.
    if (existsSync(to)) throw new JournalError("restore-destination-exists");
    renameSync(from, to);
    moved.push([from, to]);
  };
  const before = state.previousInPlace;
  let inUse: DatabaseSync | null = null;
  const release = (): void => {
    inUse?.close();
    inUse = null;
  };
  try {
    if (previous !== null && preserved !== null) {
      // Uma versão antiga do runtime não conhece a trava do diretório. No POSIX dá para renomear um banco
      // aberto, e ela gravaria no arquivo preservado: o bloqueio do banco fica conosco até ele sair do
      // lugar. No Windows, o sistema não renomeia arquivo aberto, nem por nós: a troca falha e é desfeita.
      inUse = openDatabase(target, false);
      if (process.platform === "win32") release();
      if (fileVersion(target) !== previous.version) throw new JournalError("current-database-changed");
    }
    let unchanged = false;
    try {
      unchanged = fileVersion(copy.file) === copy.version;
    } catch {
      // sumiu
    }
    if (!unchanged) throw new JournalError("restore-copy-changed");
    state.previousInPlace = false;
    if (preserved !== null) {
      move(target, preserved);
      release();
    }
    // Alguém criou um banco aqui no intervalo? Então o que estiver ao lado é dele.
    if (existsSync(target)) throw new JournalError("restore-destination-exists");
    clearSpentSidecars(target);
    move(copy.file, target);
    syncDirectory(path.dirname(target));
    // Conferência final: o banco que o runtime vai abrir é, byte a byte, o do manifesto.
    if (!sameContent(contentOf(target), manifest)) throw new JournalError("restored-content-mismatch");
    const reopened = verifyDatabase(target, { immutable: true });
    if (reopened.head.seq !== manifest.headSeq || reopened.head.hash !== manifest.headHash) throw new JournalError("restored-head-mismatch");
  } catch (error) {
    try {
      release();
      for (const [from, to] of moved.reverse()) {
        // Um `-wal` ao lado do banco novo é de quem o abriu: seria reproduzido sobre o anterior.
        const foreign = existsSync(target) ? SIDECARS.some((suffix) => existsSync(`${target}${suffix}`)) : sidecarsWithData(target);
        if (foreign || existsSync(from)) throw new JournalError("restore-destination-exists");
        renameSync(to, from);
      }
      syncDirectory(path.dirname(target));
    } catch {
      // O marcador fica: o runtime recusa iniciar. O banco anterior está em `.replaced-*`.
      throw new JournalError("restore-interrupted", { cause: error });
    }
    state.previousInPlace = before;
    discardCopy(copy);
    throw error instanceof JournalError ? error : new JournalError("restore-failed", { cause: error });
  }
}
