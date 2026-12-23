/**
 * Workspace Manager (ADR 0004, S4/S9/S12; ADR 0005, P3/P4).
 *
 * Cria um workspace DESCARTÁVEL a partir dos objetos Git do commit-base:
 * - o universo de leitura é a árvore Git do commit (arquivos não rastreados,
 *   ignorados ou locais nunca entram);
 * - cada caminho passa pela decisão de leitura do Permission Engine do agente
 *   (caminho inseguro e leitura negada ficam de fora e são registrados);
 * - links simbólicos (`120000`), submódulos (`160000`) e modos desconhecidos
 *   nunca são exportados; nomes que colidem sem diferenciar caixa recusam a
 *   exportação inteira (o Windows não os distingue);
 * - o diretório é novo (`mkdtemp`) dentro de um diretório-pai controlado pelo
 *   runtime, fora do repositório; todo arquivo é criado com `wx` (nunca
 *   sobrescreve nem segue link existente).
 *
 * O manifesto (SHA-256 de cada arquivo exportado) é a referência da coleta do
 * changeset, feita FORA do agente e só depois que ele parou (ADR 0005, P4.3).
 */

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { PermissionEngine } from "../permissions/engine.ts";
import { writeTar } from "../sandbox/tar.ts";
import { listTree, readBlobs } from "./gitTree.ts";

export interface WorkspaceLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
}

/** Valores iniciais (ADR 0004, seções 6.2 e 11); a medir com I14–I17. */
export const DEFAULT_WORKSPACE_LIMITS: WorkspaceLimits = Object.freeze({ maxFiles: 5000, maxFileBytes: 2 * 1024 * 1024, maxTotalBytes: 64 * 1024 * 1024 });

export interface ManifestEntry {
  readonly path: string;
  readonly sha256: string;
  readonly size: number;
  readonly executable: boolean;
}

export interface ExcludedEntry {
  readonly path: string;
  /** Código estável: `symlink`, `submodule`, `unsupported-mode`, ou a regra do Permission Engine. */
  readonly reason: string;
}

export interface WorkspaceManifest {
  readonly baseCommit: string;
  readonly agentId: string;
  readonly entries: readonly ManifestEntry[];
  readonly excluded: readonly ExcludedEntry[];
}

export interface Workspace {
  /** Diretório real (sem link) do workspace. */
  readonly dir: string;
  readonly manifest: WorkspaceManifest;
}

export class WorkspaceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export interface CreateWorkspaceOptions {
  readonly repoRoot: string;
  /** SHA-1 já resolvido (`resolveCommit`). */
  readonly baseCommit: string;
  readonly agentId: string;
  readonly engine: PermissionEngine;
  /** Diretório-pai controlado pelo runtime, fora do repositório. */
  readonly parentDir: string;
  readonly limits?: WorkspaceLimits;
}

export const sha256Hex = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");

const samePath = (a: string, b: string): boolean => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
const isInside = (child: string, parent: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Diretório-pai precisa existir, ser diretório real (sem link no caminho) e ficar fora do repositório. */
function checkedParent(parentDir: string, repoRoot: string): string {
  const resolved = path.resolve(parentDir);
  let real: string;
  try {
    real = realpathSync.native(resolved);
  } catch {
    throw new WorkspaceError("workspace-parent-missing");
  }
  if (!samePath(real, resolved)) throw new WorkspaceError("workspace-parent-link");
  if (!lstatSync(real).isDirectory()) throw new WorkspaceError("workspace-parent-not-directory");
  const repoReal = realpathSync.native(path.resolve(repoRoot));
  if (isInside(real, repoReal) || isInside(repoReal, real)) throw new WorkspaceError("workspace-parent-overlaps-repository");
  return real;
}

export type ExportWorkspaceOptions = Omit<CreateWorkspaceOptions, "parentDir">;

export interface SelectedFile {
  readonly path: string;
  readonly data: Buffer;
  readonly executable: boolean;
}

/**
 * Seleção comum às duas exportações: árvore do commit-base, decisão de leitura
 * do Permission Engine, exclusões e limites. Tudo em memória (objetos Git).
 */
function selectWorkspaceFiles(options: ExportWorkspaceOptions): { files: SelectedFile[]; manifest: WorkspaceManifest } {
  const limits = options.limits ?? DEFAULT_WORKSPACE_LIMITS;
  const excluded: ExcludedEntry[] = [];
  const selected: { path: string; sha: string; executable: boolean }[] = [];
  const seenFolded = new Map<string, string>();

  for (const entry of listTree(options.repoRoot, options.baseCommit)) {
    const folded = entry.path.toLowerCase();
    const previous = seenFolded.get(folded);
    if (previous !== undefined) throw new WorkspaceError("case-collision-in-base");
    seenFolded.set(folded, entry.path);
    if (entry.mode === "120000") {
      excluded.push({ path: entry.path, reason: "symlink" });
      continue;
    }
    if (entry.mode === "160000" || entry.type === "commit") {
      excluded.push({ path: entry.path, reason: "submodule" });
      continue;
    }
    if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) {
      excluded.push({ path: entry.path, reason: "unsupported-mode" });
      continue;
    }
    const decision = options.engine.evaluate(options.agentId, { kind: "read", path: entry.path });
    if (!decision.allowed || decision.path !== entry.path) {
      excluded.push({ path: entry.path, reason: decision.rule });
      continue;
    }
    selected.push({ path: entry.path, sha: entry.sha, executable: entry.mode === "100755" });
  }
  if (selected.length > limits.maxFiles) throw new WorkspaceError("workspace-too-many-files");

  const blobs = readBlobs(options.repoRoot, selected.map((item) => item.sha), limits.maxTotalBytes);
  const files: SelectedFile[] = [];
  const entries: ManifestEntry[] = [];
  for (const item of selected) {
    const data = blobs.get(item.sha);
    if (data === undefined) throw new WorkspaceError("blob-missing");
    if (data.length > limits.maxFileBytes) throw new WorkspaceError("workspace-file-too-large");
    files.push({ path: item.path, data, executable: item.executable });
    entries.push(Object.freeze({ path: item.path, sha256: sha256Hex(data), size: data.length, executable: item.executable }));
  }
  const manifest: WorkspaceManifest = Object.freeze({
    baseCommit: options.baseCommit,
    agentId: options.agentId,
    entries: Object.freeze(entries),
    excluded: Object.freeze(excluded.map((item) => Object.freeze(item))),
  });
  return { files, manifest };
}

/**
 * 5B (Z19/Z24, RV-B-M1): os arquivos selecionados, só em memória, a partir dos objetos
 * Git. É a fonte do workspace do Execution Coordinator: nada é gravado nem lido do
 * disco do host além do repositório Git (leitura de objetos).
 */
export function exportWorkspaceFiles(options: ExportWorkspaceOptions): { readonly files: readonly SelectedFile[]; readonly manifest: WorkspaceManifest } {
  const { files, manifest } = selectWorkspaceFiles(options);
  return Object.freeze({ files: Object.freeze(files.map((file) => Object.freeze(file))), manifest });
}

/** Workspace em disco (uso no host: testes e inspeção). Para o contêiner, usar `exportWorkspaceArchive`. */
export function createWorkspace(options: CreateWorkspaceOptions): Workspace {
  const parent = checkedParent(options.parentDir, options.repoRoot);
  const { files, manifest } = selectWorkspaceFiles(options);
  const dir = mkdtempSync(path.join(parent, "ws-"));
  try {
    for (const file of files) {
      const target = path.join(dir, ...file.path.split("/"));
      if (!isInside(target, dir)) throw new WorkspaceError("path-escape");
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, file.data, { flag: "wx", mode: file.executable ? 0o755 : 0o644 });
    }
  } catch (error) {
    removeTree(dir);
    throw error;
  }
  return Object.freeze({ dir, manifest });
}

export interface WorkspaceArchive {
  /** Tar de entrada do contêiner (só arquivos regulares; caminhos validados por `writeTar`). */
  readonly archive: Buffer;
  readonly manifest: WorkspaceManifest;
}

/**
 * RV-B-M1 (ADR 0006, seção 8; tarefa 5B-9): tar de entrada montado DIRETO dos
 * objetos Git em memória, sem gravar nem ler o disco. Elimina a classe de V-I10
 * (troca de diretório por junction/link entre a exportação e a leitura). Mesma
 * seleção e mesmo manifesto de `createWorkspace`; o conteúdo do tar é o que o
 * manifesto descreve, por construção.
 */
export function exportWorkspaceArchive(options: ExportWorkspaceOptions): WorkspaceArchive {
  const { files, manifest } = selectWorkspaceFiles(options);
  let archive: Buffer;
  try {
    archive = writeTar(files);
  } catch {
    throw new WorkspaceError("archive-failed");
  }
  return Object.freeze({ archive, manifest });
}

/**
 * Remove a árvore SEM SEGUIR links: link simbólico ou junction é desfeito (o
 * alvo fica intacto); diretório real é esvaziado e removido.
 */
export function removeTree(target: string): void {
  let stats;
  try {
    stats = lstatSync(target);
  } catch {
    return;
  }
  if (stats.isSymbolicLink()) {
    try {
      unlinkSync(target);
    } catch {
      rmdirSync(target); // junction no Windows: remove só o ponto de junção
    }
    return;
  }
  if (stats.isDirectory()) {
    for (const name of readdirSync(target)) removeTree(path.join(target, name));
    rmdirSync(target);
    return;
  }
  unlinkSync(target);
}
