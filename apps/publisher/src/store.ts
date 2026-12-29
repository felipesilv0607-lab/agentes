/**
 * Gravação local do ensaio, com o mesmo layout do repositório público de dados:
 *
 *   latest.json                       último snapshot válido
 *   index.json                        histórico (mais recente primeiro, até 200 entradas)
 *   snapshots/AAAA/MM/<instante>.json cada snapshot publicado
 *
 * Falha fechada: tudo é validado ANTES de qualquer escrita; cada arquivo é
 * gravado em arquivo temporário e renomeado. Um índice existente inválido
 * interrompe a operação sem tocar em nada (o último snapshot válido permanece).
 * Links simbólicos e junctions no destino são recusados.
 */

import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  AGENT_STATUSES,
  MAX_PUBLIC_INDEX_BYTES,
  MAX_PUBLIC_INDEX_ENTRIES,
  MAX_PUBLIC_SNAPSHOT_BYTES,
  PUBLIC_INDEX_KIND,
  PUBLIC_SNAPSHOT_SCHEMA_VERSION,
  parsePublicSnapshot,
  parsePublicSnapshotIndex,
  publicSnapshotPathFor,
} from "../../../packages/contracts/src/index.ts";
import type { AgentStatus, PublicSnapshotDto, PublicSnapshotIndexDto } from "../../../packages/contracts/src/index.ts";
import { PublisherError } from "./config.ts";

export const sha256 = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const samePath = (a: string, b: string): boolean => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** Recusa diretório que seja (ou passe por) link simbólico/junction. Cria se não existir. */
export function ensureRealDirectory(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const stats = lstatSync(dir);
  if (!stats.isDirectory() || stats.isSymbolicLink() || !samePath(realpathSync(dir), path.resolve(dir))) {
    throw new PublisherError("diretório de destino é link simbólico, junction ou não é diretório");
  }
}

/** @internal Só para testes: pontos em que outro processo pode agir, para provar as corridas sem depender do tempo. */
export interface ReadRegularProbe {
  readonly beforeOpen?: () => void;
  readonly beforeRead?: () => void;
}

/**
 * Lê um arquivo regular (nunca link) com limite de tamanho. `null` se não existe.
 * Sem TOCTOU (alerta CodeQL js/file-system-race; revisão da PR #3): o arquivo conferido por
 * `lstat` é o MESMO aberto (`fstat`: dev/ino), e o conteúdo vem do descritor, lido no máximo
 * até `maxBytes + 1` (crescer depois da conferência também é recusado).
 */
export function readRegular(file: string, maxBytes: number, probe: ReadRegularProbe = {}): string | null {
  let before;
  try {
    before = lstatSync(file, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!before.isFile() || before.isSymbolicLink()) throw new PublisherError(`não é arquivo regular: ${path.basename(file)}`);
  if (before.size > BigInt(maxBytes)) throw new PublisherError(`arquivo grande demais: ${path.basename(file)}`);
  // Revisão cruzada, L-3: O_NONBLOCK (onde existe) impede que um FIFO trocado no lugar trave a
  // abertura; arquivo que some entre a conferência e a abertura continua "não existe" (null).
  let fd: number;
  probe.beforeOpen?.();
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new PublisherError(`arquivo trocado durante a leitura: ${path.basename(file)}`);
    // Buffer do tamanho conferido (+1 para detectar crescimento), nunca maior que o limite.
    const buffer = Buffer.alloc(Math.min(Number(opened.size) + 1, maxBytes + 1));
    probe.beforeRead?.();
    let total = 0;
    while (total < buffer.length) {
      const read = readSync(fd, buffer, total, buffer.length - total, null);
      if (read === 0) break;
      total += read;
    }
    if (total > maxBytes) throw new PublisherError(`arquivo grande demais: ${path.basename(file)}`);
    // Cresceu depois da conferência (o buffer tem 1 byte de folga): recusado, nunca truncado.
    if (total > Number(opened.size)) throw new PublisherError(`arquivo alterado durante a leitura: ${path.basename(file)}`);
    return buffer.subarray(0, total).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function writeAtomic(root: string, relative: string, content: string): void {
  const target = path.join(root, ...relative.split("/"));
  const dir = path.dirname(target);
  mkdirSync(dir, { recursive: true });
  if (!samePath(realpathSync(dir), path.resolve(dir))) throw new PublisherError(`diretório com link simbólico ou junction: ${relative}`);
  if (existsSync(target) && (lstatSync(target).isSymbolicLink() || !lstatSync(target).isFile())) throw new PublisherError(`destino não é arquivo regular: ${relative}`);
  const temp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, content, { encoding: "utf8", flag: "wx" });
    renameSync(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function statusCounts(snapshot: PublicSnapshotDto): Record<AgentStatus, number> {
  const counts = Object.fromEntries(AGENT_STATUSES.map((status) => [status, 0])) as Record<AgentStatus, number>;
  for (const agent of snapshot.agents) counts[agent.status] += 1;
  return counts;
}

/** Lê e valida o índice existente; `null` se não existir. Inválido → erro (nada é sobrescrito). */
export function readIndex(root: string): PublicSnapshotIndexDto | null {
  const text = readRegular(path.join(root, "index.json"), MAX_PUBLIC_INDEX_BYTES);
  if (text === null) return null;
  try {
    return parsePublicSnapshotIndex(JSON.parse(text));
  } catch (error) {
    throw new PublisherError(`index.json existente é inválido; nada foi gravado (${error instanceof Error ? error.message : "erro"})`);
  }
}

/** Única serialização pública: JSON do DTO validado, 2 espaços, terminado em quebra de linha. */
export function serializePublicSnapshot(snapshot: PublicSnapshotDto): string {
  return `${JSON.stringify(snapshot, null, 2)}\n`;
}

export interface CanonicalSnapshot {
  snapshot: PublicSnapshotDto;
  /** Texto reserializado a partir do DTO validado: é o ÚNICO texto que pode ser gravado. */
  canonical: string;
}

/**
 * Valida um snapshot serializado e devolve o DTO e sua forma canônica.
 *
 * O texto recebido nunca é gravado: só o DTO construído campo a campo pelo
 * parser estrito do contrato, reserializado. Além disso, o texto recebido
 * precisa ser IDÊNTICO à forma canônica; qualquer diferença (chave JSON
 * duplicada, escape `\u`, ordem de chaves, espaços, campo extra) indica texto
 * que não foi produzido pelo Publisher e falha fechado (revisão RV-B-L1: o
 * `JSON.parse` fica com o último valor de uma chave duplicada, e a varredura
 * de vazamentos no texto cru não enxerga conteúdo escrito com escapes).
 */
export function canonicalSnapshot(serialized: string, catalogIds: readonly string[]): CanonicalSnapshot {
  if (typeof serialized !== "string") throw new PublisherError("snapshot precisa ser texto");
  if (Buffer.byteLength(serialized, "utf8") > MAX_PUBLIC_SNAPSHOT_BYTES) throw new PublisherError("snapshot maior que o limite");
  let snapshot: PublicSnapshotDto;
  try {
    snapshot = parsePublicSnapshot(JSON.parse(serialized), catalogIds);
  } catch (error) {
    throw new PublisherError(`snapshot inválido; nada foi gravado (${error instanceof Error ? error.message : "erro"})`);
  }
  const canonical = serializePublicSnapshot(snapshot);
  if (canonical !== serialized) throw new PublisherError("snapshot fora da forma canônica (chave duplicada, escape, ordem ou campo não produzido pelo Publisher); nada foi gravado");
  return { snapshot, canonical };
}

export interface StoreResult {
  snapshotPath: string;
  sha256: string;
  index: PublicSnapshotIndexDto;
}

/**
 * Grava o snapshot e atualiza o índice. Revalida o texto com o parser estrito
 * e exige a forma canônica antes de escrever; o que é gravado (e o hash do
 * índice) vem SEMPRE da reserialização do DTO validado, nunca do texto recebido.
 */
export function storeSnapshot(root: string, serialized: string, catalogIds: readonly string[]): StoreResult {
  const { snapshot, canonical } = canonicalSnapshot(serialized, catalogIds);
  ensureRealDirectory(root);
  const previous = readIndex(root);
  const relative = publicSnapshotPathFor(snapshot.publishedAt);
  const hash = sha256(canonical);
  const entry = { publishedAt: snapshot.publishedAt, path: relative, sha256: hash, agentsByStatus: statusCounts(snapshot), eventsTotal: snapshot.events.total };
  if (previous && (previous.entries[0] as { publishedAt: string }).publishedAt > snapshot.publishedAt) {
    throw new PublisherError("já existe snapshot mais recente no histórico; nada foi gravado (relógio fora de ordem?)");
  }
  const entries = [entry, ...(previous?.entries ?? []).filter((item) => item.path !== relative)].slice(0, MAX_PUBLIC_INDEX_ENTRIES);
  let index: PublicSnapshotIndexDto;
  try {
    index = parsePublicSnapshotIndex({ schemaVersion: PUBLIC_SNAPSHOT_SCHEMA_VERSION, kind: PUBLIC_INDEX_KIND, updatedAt: snapshot.publishedAt, latest: relative, entries });
  } catch (error) {
    throw new PublisherError(`índice resultante inválido; nada foi gravado (${error instanceof Error ? error.message : "erro"})`);
  }
  const indexText = `${JSON.stringify(index, null, 2)}\n`;
  if (Buffer.byteLength(indexText, "utf8") > MAX_PUBLIC_INDEX_BYTES) throw new PublisherError("índice maior que o limite");

  // Ordem: arquivo histórico → latest → índice. Uma falha no meio deixa o
  // estado anterior consistente (o índice antigo continua apontando para
  // arquivos que existem).
  writeAtomic(root, relative, canonical);
  writeAtomic(root, "latest.json", canonical);
  writeAtomic(root, "index.json", indexText);
  return { snapshotPath: relative, sha256: hash, index };
}
