/**
 * Leitura da árvore Git do commit-base como DADO (ADR 0005, P4.1; ADR 0004, S4).
 *
 * - Usa só `rev-parse --verify`, `ls-tree -r -z --full-tree` e `cat-file --batch`:
 *   nenhum desses comandos aplica filtros (`filter.*`, `export-subst`, LFS, fim
 *   de linha) nem lê a árvore de trabalho; o conteúdo vem dos objetos.
 * - Ambiente neutro: sem configuração global/sistema, sem prompt, sem bloqueios
 *   opcionais; `core.fsmonitor`, `core.hooksPath` e `protocol.allow` desligados
 *   na linha de comando (a configuração local não consegue executar programas
 *   nesses comandos).
 * - Argumentos sempre como lista (sem shell); commit sempre um SHA-1 de 40
 *   dígitos já resolvido.
 */

import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";

export interface TreeEntry {
  /** Modo Git (`100644`, `100755`, `120000` link, `160000` submódulo, ...). */
  readonly mode: string;
  readonly type: string;
  readonly sha: string;
  /** Caminho relativo à raiz, com `/`. */
  readonly path: string;
}

export class GitTreeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitTreeError";
  }
}

const SHA1 = /^[0-9a-f]{40}$/;
const NEUTRAL_CONFIG = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=", "-c", "protocol.allow=never", "-c", "core.quotePath=false"];
/** Limite de saída de `ls-tree` (protege contra árvores gigantes). */
const MAX_LIST_BYTES = 64 * 1024 * 1024;

function neutralEnv(): Record<string, string> {
  const env: Record<string, string> = {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    LC_ALL: "C",
  };
  // Só o necessário para localizar o executável do git.
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP"]) {
    const value = process.env[key];
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

/**
 * Caminho ABSOLUTO do `git`, procurado só em diretórios absolutos do PATH (nunca
 * no diretório atual nem em entrada relativa; no Windows, só `git.exe`). RV-B-I2
 * (2026-12-18): o nome solto dependia da busca do sistema; mesmo critério do
 * cliente Docker (`resolveDockerBinary`). Ausente → falha fechada.
 */
/** Cache do último resultado positivo, válido só para o mesmo valor de PATH (revisão de 2026-12-23). */
let gitBinary: { readonly path: string; readonly forPath: string } | undefined;
export function resolveGitBinary(searchPath: string | undefined = process.env.PATH ?? process.env.Path): string | null {
  if (gitBinary !== undefined && gitBinary.forPath === (searchPath ?? "")) return gitBinary.path;
  const name = process.platform === "win32" ? "git.exe" : "git";
  for (const dir of (searchPath ?? "").split(process.platform === "win32" ? ";" : ":")) {
    if (dir === "" || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, name);
    try {
      if (statSync(candidate).isFile()) {
        gitBinary = { path: candidate, forPath: searchPath ?? "" };
        return candidate;
      }
    } catch {
      // não existe neste diretório
    }
  }
  return null;
}

function git(repoRoot: string, args: readonly string[], input?: string): Buffer {
  const binary = resolveGitBinary();
  if (binary === null) throw new GitTreeError("git não encontrado em diretório absoluto do PATH");
  const result = spawnSync(binary, [...NEUTRAL_CONFIG, ...args], {
    cwd: repoRoot,
    env: neutralEnv(),
    input,
    maxBuffer: MAX_LIST_BYTES,
    windowsHide: true,
    shell: false,
  });
  if (result.error || result.status !== 0) throw new GitTreeError(`git ${args[0]} falhou`);
  return result.stdout;
}

/** Resolve uma referência para o SHA-1 do commit (recusa nomes com opção). */
export function resolveCommit(repoRoot: string, ref: string): string {
  if (typeof ref !== "string" || ref.length === 0 || ref.length > 256 || ref.startsWith("-") || /[\0-\x20\x7f]/.test(ref)) {
    throw new GitTreeError("referência inválida");
  }
  const sha = git(repoRoot, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).toString("utf8").trim();
  if (!SHA1.test(sha)) throw new GitTreeError("commit não resolvido");
  return sha;
}

/** Entradas da árvore completa do commit (sem ler a árvore de trabalho). */
export function listTree(repoRoot: string, commit: string): TreeEntry[] {
  if (!SHA1.test(commit)) throw new GitTreeError("commit precisa ser SHA-1 resolvido");
  const raw = git(repoRoot, ["ls-tree", "-r", "-z", "--full-tree", commit]).toString("utf8");
  const entries: TreeEntry[] = [];
  for (const record of raw.split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const head = tab > 0 ? record.slice(0, tab).split(" ") : [];
    const [mode, type, sha] = head;
    if (head.length !== 3 || mode === undefined || type === undefined || sha === undefined || !SHA1.test(sha)) throw new GitTreeError("saída inesperada de ls-tree");
    entries.push(Object.freeze({ mode, type, sha, path: record.slice(tab + 1) }));
  }
  return entries;
}

/** Conteúdo bruto dos blobs, pelo SHA (sem filtros). */
export function readBlobs(repoRoot: string, shas: readonly string[], maxTotalBytes: number): Map<string, Buffer> {
  const unique = [...new Set(shas)];
  for (const sha of unique) if (!SHA1.test(sha)) throw new GitTreeError("SHA inválido");
  const blobs = new Map<string, Buffer>();
  if (unique.length === 0) return blobs;
  const out = git(repoRoot, ["cat-file", "--batch"], `${unique.join("\n")}\n`);
  let offset = 0;
  let total = 0;
  for (const expected of unique) {
    const newline = out.indexOf(0x0a, offset);
    if (newline < 0) throw new GitTreeError("saída inesperada de cat-file");
    const [sha, type, sizeText] = out.subarray(offset, newline).toString("utf8").split(" ");
    const size = Number(sizeText);
    if (sha !== expected || type !== "blob" || !Number.isSafeInteger(size) || size < 0) throw new GitTreeError("objeto inesperado em cat-file");
    total += size;
    if (total > maxTotalBytes) throw new GitTreeError("conteúdo do commit-base excede o limite");
    const start = newline + 1;
    const end = start + size;
    if (end + 1 > out.length || out[end] !== 0x0a) throw new GitTreeError("saída truncada de cat-file");
    blobs.set(sha, Buffer.from(out.subarray(start, end)));
    offset = end + 1;
  }
  if (offset !== out.length) throw new GitTreeError("saída extra de cat-file");
  return blobs;
}

