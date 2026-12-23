/**
 * Tar mínimo do Sandbox Runner (ADR 0005, P4; ADR 0004, S8/S12).
 *
 * O workspace entra no contêiner e volta dele SÓ como fluxo tar, sem montagem
 * do host: links, hardlinks e arquivos especiais criados pelo agente nunca se
 * materializam no sistema de arquivos do Windows; aparecem aqui como entradas
 * tipadas e são recusados.
 *
 * Leitor estrito (a saída do contêiner é NÃO CONFIÁVEL): soma de verificação de
 * cada cabeçalho; só arquivo regular (`0`/NUL) e diretório (`5`) viram dados;
 * nome longo GNU (`L`) e PAX (`x`, só a chave `path` e chaves de tempo) aceitos;
 * qualquer outro tipo vira violação; caminho inseguro, repetido ou fora dos
 * limites vira violação; truncamento ou excesso lança erro.
 */

import { unsafePathReason } from "../permissions/paths.ts";

export interface TarFile {
  readonly path: string;
  readonly data: Buffer;
  readonly executable: boolean;
}

export interface TarViolation {
  readonly path: string;
  readonly reason: string;
}

export interface TarReadResult {
  readonly files: ReadonlyMap<string, TarFile>;
  readonly violations: readonly TarViolation[];
}

export interface TarReadLimits {
  readonly maxEntries: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
}

export class TarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TarError";
  }
}

const BLOCK = 512;
const UID = 10001;

function octal(value: number, width: number): Buffer {
  const text = value.toString(8).padStart(width - 1, "0");
  if (text.length > width - 1) throw new TarError("valor grande demais para o cabeçalho");
  return Buffer.from(`${text}\0`, "ascii");
}

function header(name: Buffer, size: number, type: string, mode: number): Buffer {
  const block = Buffer.alloc(BLOCK);
  name.copy(block, 0, 0, Math.min(name.length, 100));
  octal(mode, 8).copy(block, 100);
  octal(UID, 8).copy(block, 108);
  octal(UID, 8).copy(block, 116);
  octal(size, 12).copy(block, 124);
  octal(0, 12).copy(block, 136);
  block.write(type, 156, "ascii");
  block.write("ustar  \0", 257, "ascii"); // GNU (nomes longos por `L`)
  block.fill(0x20, 148, 156);
  let sum = 0;
  for (const byte of block) sum += byte;
  Buffer.from(`${sum.toString(8).padStart(6, "0")}\0 `, "ascii").copy(block, 148);
  return block;
}

const pad = (size: number): Buffer => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

/** Grava arquivos regulares (caminhos já validados pelo Workspace Manager). */
export function writeTar(files: readonly TarFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const file of files) {
    if (unsafePathReason(file.path) !== null) throw new TarError("caminho inseguro na exportação");
    const name = Buffer.from(file.path, "utf8");
    if (name.length > 99) {
      const long = Buffer.concat([name, Buffer.from([0])]);
      parts.push(header(Buffer.from("././@LongLink", "ascii"), long.length, "L", 0o644), long, pad(long.length));
    }
    parts.push(header(name, file.data.length, "0", file.executable ? 0o755 : 0o644), file.data, pad(file.data.length));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

function readOctal(block: Buffer, offset: number, width: number): number {
  const text = block.subarray(offset, offset + width).toString("ascii").replace(/[\0 ]+$/, "").trim();
  if (text === "") return 0;
  if (!/^[0-7]+$/.test(text)) throw new TarError("campo numérico inválido");
  const value = Number(`0o${text}`);
  if (!Number.isSafeInteger(value)) throw new TarError("campo numérico inválido");
  return value;
}

function cString(block: Buffer, offset: number, width: number): Buffer {
  const slice = block.subarray(offset, offset + width);
  const end = slice.indexOf(0);
  return end < 0 ? slice : slice.subarray(0, end);
}

const fatalUtf8 = new TextDecoder("utf-8", { fatal: true });

function parsePax(data: Buffer): string | null {
  let path: string | null = null;
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space < 0) throw new TarError("PAX inválido");
    const length = Number(data.subarray(offset, space).toString("ascii"));
    if (!Number.isSafeInteger(length) || length <= 0 || offset + length > data.length || data[offset + length - 1] !== 0x0a) throw new TarError("PAX inválido");
    const record = fatalUtf8.decode(data.subarray(space + 1, offset + length - 1));
    const eq = record.indexOf("=");
    if (eq <= 0) throw new TarError("PAX inválido");
    const key = record.slice(0, eq);
    if (key === "path") path = record.slice(eq + 1);
    else if (!["mtime", "atime", "ctime"].includes(key)) throw new TarError("chave PAX não permitida");
    offset += length;
  }
  return path;
}

/** Normaliza o nome do tar (`./a/b` → `a/b`); `null` = raiz. */
function normalizeName(raw: string): string | null {
  let name = raw;
  while (name.startsWith("./")) name = name.slice(2);
  if (name.endsWith("/")) name = name.slice(0, -1);
  return name === "" || name === "." ? null : name;
}

export function readTar(archive: Buffer, limits: TarReadLimits): TarReadResult {
  const files = new Map<string, TarFile>();
  const seen = new Set<string>();
  const violations: TarViolation[] = [];
  let offset = 0;
  let entries = 0;
  let total = 0;
  let longName: string | null = null;
  let paxName: string | null = null;
  for (;;) {
    if (offset + BLOCK > archive.length) throw new TarError("tar truncado");
    const block = archive.subarray(offset, offset + BLOCK);
    offset += BLOCK;
    if (block.every((byte) => byte === 0)) {
      // Fim do arquivo: tudo depois do primeiro bloco zerado precisa ser zero
      // (só preenchimento). Um tar forjado seguido do tar real não passa.
      if (!archive.subarray(offset).every((byte) => byte === 0)) throw new TarError("dados após o fim do tar");
      break;
    }
    let sum = 0;
    for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 0x20 : (block[i] as number);
    if (readOctal(block, 148, 8) !== sum) throw new TarError("soma de verificação inválida");
    const type = block.toString("latin1", 156, 157);
    const size = readOctal(block, 124, 12);
    const mode = readOctal(block, 100, 8);
    if (offset + size > archive.length) throw new TarError("tar truncado");
    const data = archive.subarray(offset, offset + size);
    offset += size + ((BLOCK - (size % BLOCK)) % BLOCK);
    entries += 1;
    if (entries > limits.maxEntries * 2 + 8) throw new TarError("entradas demais");

    if (type === "L") {
      if (size > 4096) throw new TarError("nome longo demais");
      longName = fatalUtf8.decode(cString(data, 0, data.length));
      continue;
    }
    if (type === "x") {
      if (size > 65536) throw new TarError("PAX grande demais");
      paxName = parsePax(data);
      continue;
    }
    let rawName: string;
    if (paxName !== null) rawName = paxName;
    else if (longName !== null) rawName = longName;
    else {
      const prefix = cString(block, 345, 155);
      const name = cString(block, 0, 100);
      rawName = fatalUtf8.decode(prefix.length > 0 && block.subarray(257, 263).toString("ascii") === "ustar\0" ? Buffer.concat([prefix, Buffer.from("/"), name]) : name);
    }
    longName = null;
    paxName = null;
    const name = normalizeName(rawName);
    if (name === null) continue;
    const unsafe = unsafePathReason(name);
    if (unsafe !== null) {
      violations.push({ path: name, reason: "unsafe-path" });
      continue;
    }
    const folded = name.toLowerCase();
    if (seen.has(folded)) {
      violations.push({ path: name, reason: "duplicate-entry" });
      continue;
    }
    seen.add(folded);
    if (type === "5") continue;
    if (type === "1") {
      violations.push({ path: name, reason: "hardlink" });
      continue;
    }
    if (type === "2") {
      violations.push({ path: name, reason: "link" });
      continue;
    }
    if (type !== "0" && type !== "\0") {
      violations.push({ path: name, reason: "special-file" });
      continue;
    }
    if (size > limits.maxFileBytes) {
      violations.push({ path: name, reason: "file-too-large" });
      continue;
    }
    total += size;
    if (total > limits.maxTotalBytes) throw new TarError("conteúdo total excede o limite");
    if (files.size >= limits.maxEntries) throw new TarError("arquivos demais");
    files.set(name, Object.freeze({ path: name, data: Buffer.from(data), executable: (mode & 0o111) !== 0 }));
  }
  if (longName !== null || paxName !== null) throw new TarError("cabeçalho estendido sem entrada");
  return Object.freeze({ files, violations: Object.freeze(violations.map((item) => Object.freeze(item))) });
}
