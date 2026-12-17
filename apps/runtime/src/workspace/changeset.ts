/**
 * Changeset Collector e Validator (ADR 0004, S7/S8/S10/S12; ADR 0005, P4.3).
 *
 * Coleta: FORA do agente e só depois que ele parou. Percorre o workspace com
 * `lstat` (nunca segue links) e recusa link simbólico, junction, hardlink
 * (`nlink > 1`), arquivo especial e nome inseguro. Cada arquivo é aberto e
 * conferido por `fstat` contra o `lstat` (mesmo dispositivo e inode): uma troca
 * durante a coleta é recusada. Qualquer recusa invalida o changeset inteiro.
 *
 * Validação: cada caminho alterado passa pela decisão de ESCRITA do Permission
 * Engine do agente (governança, caminho restrito, escopo, caixa); conteúdo
 * binário ou com segredo conhecido é recusado; limites de quantidade e tamanho.
 * O changeset nunca é aplicado aqui: aplicação é ação humana (S11).
 */

import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import path from "node:path";

import { READ_DENY_GLOBS } from "../permissions/engine.ts";
import type { PermissionEngine } from "../permissions/engine.ts";
import { compileScope, unsafePathReason } from "../permissions/paths.ts";
import { sha256Hex } from "./workspaceManager.ts";
import type { Workspace, WorkspaceManifest } from "./workspaceManager.ts";
import type { TarReadResult } from "../sandbox/tar.ts";

export interface ChangesetLimits {
  readonly maxChangedFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
}

/** ADR 0004, seção 11: até 200 arquivos; tamanho total limitado. */
export const DEFAULT_CHANGESET_LIMITS: ChangesetLimits = Object.freeze({ maxChangedFiles: 200, maxFileBytes: 1024 * 1024, maxTotalBytes: 4 * 1024 * 1024 });

export type ChangeOperation = "added" | "modified" | "deleted";

export interface Change {
  readonly path: string;
  readonly op: ChangeOperation;
  readonly beforeSha256: string | null;
  readonly afterSha256: string | null;
  /** Conteúdo novo (ausente em `deleted`). Nunca vai para eventos, logs ou status. */
  readonly content: Buffer | null;
}

export interface Violation {
  readonly path: string;
  /** Código estável. */
  readonly reason: string;
}

export interface Changeset {
  readonly baseCommit: string;
  readonly agentId: string;
  readonly changes: readonly Change[];
  /** Recusas da coleta; não vazio = changeset inválido. */
  readonly violations: readonly Violation[];
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly violations: readonly Violation[];
}

const isSecretPath = compileScope(READ_DENY_GLOBS, true);

/**
 * Padrões de segredos conhecidos (lista conservadora; achado recusa o changeset).
 * HEURÍSTICA, não barreira: codificação, concatenação ou formatos fora da lista
 * passam (achado S-C9). A contenção real é o workspace sem segredos e sem rede.
 */
const SECRET_PATTERNS: readonly [string, RegExp][] = [
  ["private-key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ["aws-access-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["github-token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ["anthropic-key", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ["openai-key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
];

const utf8 = new TextDecoder("utf-8", { fatal: true });

function readRegularFile(file: string, expected: { dev: number; ino: number }, maxBytes: number): Buffer | "changed" | "too-large" {
  const fd = openSync(file, "r");
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || stats.dev !== expected.dev || stats.ino !== expected.ino || stats.nlink !== 1) return "changed";
    if (stats.size > maxBytes) return "too-large";
    const buffer = Buffer.alloc(stats.size + 1);
    let read = 0;
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, read);
      if (n === 0) break;
      read += n;
    }
    if (read > stats.size) return "too-large";
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** Coleta o changeset do workspace contra o manifesto do commit-base. */
export function collectChangeset(workspace: Workspace, limits: ChangesetLimits = DEFAULT_CHANGESET_LIMITS): Changeset {
  const violations: Violation[] = [];
  const found = new Map<string, Buffer>();
  const base = new Map(workspace.manifest.entries.map((entry) => [entry.path, entry]));
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const full = path.join(dir, name);
      const reason = unsafePathReason(rel);
      if (reason) {
        violations.push({ path: rel, reason: "unsafe-path" });
        continue;
      }
      const stats = lstatSync(full);
      if (stats.isSymbolicLink()) {
        violations.push({ path: rel, reason: "link" });
        continue;
      }
      if (stats.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!stats.isFile()) {
        violations.push({ path: rel, reason: "special-file" });
        continue;
      }
      if (stats.nlink !== 1) {
        violations.push({ path: rel, reason: "hardlink" });
        continue;
      }
      // Arquivo do commit-base pode ser maior que o limite de changeset: o limite vale só para conteúdo novo ou alterado.
      const content = readRegularFile(full, { dev: stats.dev, ino: stats.ino }, Math.max(limits.maxFileBytes, base.get(rel)?.size ?? 0));
      if (content === "changed") violations.push({ path: rel, reason: "changed-during-collection" });
      else if (content === "too-large") violations.push({ path: rel, reason: "file-too-large" });
      else found.set(rel, content);
    }
  };
  walk(workspace.dir, "");
  // No sistema de arquivos do host o bit executável não é confiável (Windows): não comparado aqui.
  return diffAgainstManifest(workspace.manifest, new Map([...found].map(([rel, data]) => [rel, { data, executable: null }])), violations, limits);
}

/**
 * Coleta o changeset da saída do Sandbox Runner (tar já lido pelo leitor
 * estrito): as violações do tar (links, especiais, caminhos inseguros) entram no
 * changeset e o invalidam; o bit executável é comparado com o commit-base (S12).
 */
export function collectChangesetFromTar(manifest: WorkspaceManifest, output: TarReadResult, limits: ChangesetLimits = DEFAULT_CHANGESET_LIMITS): Changeset {
  const violations: Violation[] = output.violations.map((item) => ({ path: item.path, reason: item.reason }));
  const found = new Map([...output.files].map(([rel, file]) => [rel, { data: file.data, executable: file.executable as boolean | null }]));
  return diffAgainstManifest(manifest, found, violations, limits);
}

/** Prefixos de diretório de um caminho (`a/b/c` → `a`, `a/b`). */
function dirPrefixes(rel: string): string[] {
  const parts = rel.split("/");
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
}

/**
 * Coerência da árvore final (achados S-C6/S-C8 da revisão de 2026-12-17):
 * - caminho EXCLUÍDO do workspace (link, submódulo, leitura negada, modo não
 *   suportado) continua existindo no repositório: o agente nunca o viu, então
 *   escrever nele, abaixo dele (submódulo/link de diretório) ou num prefixo dele
 *   substituiria um objeto existente → `excluded-path`;
 * - um mesmo caminho não pode ser arquivo e diretório → `file-directory-conflict`;
 * - prefixos de diretório que só diferem em maiúsculas/minúsculas (entre si ou
 *   em relação ao commit-base) se fundem no Windows → `case-mismatch`.
 */
function treeViolations(manifest: WorkspaceManifest, found: ReadonlyMap<string, unknown>): Violation[] {
  const out: Violation[] = [];
  const excluded = new Set(manifest.excluded.map((item) => item.path.toLowerCase()));
  const excludedPrefixes = new Set(manifest.excluded.flatMap((item) => dirPrefixes(item.path.toLowerCase())));
  // Grafias de diretório já existentes no commit-base são todas aceitas (sem falso
  // positivo em repositório que já tenha `Docs/` e `docs/`); grafia nova de um
  // diretório existente, ou duas grafias novas do mesmo diretório, são recusadas.
  const dirCase = new Map<string, Set<string>>();
  const known = (dir: string): void => {
    const key = dir.toLowerCase();
    const set = dirCase.get(key) ?? new Set<string>();
    set.add(dir);
    dirCase.set(key, set);
  };
  for (const entry of manifest.entries) dirPrefixes(entry.path).forEach(known);
  for (const item of manifest.excluded) dirPrefixes(item.path).forEach(known);
  const foundFolded = new Set([...found.keys()].map((rel) => rel.toLowerCase()));
  const fileCase = new Map<string, string>();
  for (const rel of found.keys()) {
    const folded = rel.toLowerCase();
    // Dois arquivos que só diferem em caixa (vindos de sistema que diferencia caixa) se sobrescrevem no Windows.
    const twin = fileCase.get(folded);
    if (twin !== undefined) {
      out.push({ path: rel, reason: "case-mismatch" });
      continue;
    }
    fileCase.set(folded, rel);
    const prefixes = dirPrefixes(rel);
    if (excluded.has(folded) || excludedPrefixes.has(folded) || prefixes.some((dir) => excluded.has(dir.toLowerCase()))) {
      out.push({ path: rel, reason: "excluded-path" });
      continue;
    }
    if (prefixes.some((dir) => foundFolded.has(dir.toLowerCase()))) {
      out.push({ path: rel, reason: "file-directory-conflict" });
      continue;
    }
    for (const dir of prefixes) {
      const seen = dirCase.get(dir.toLowerCase());
      if (seen === undefined) dirCase.set(dir.toLowerCase(), new Set([dir]));
      else if (!seen.has(dir)) {
        out.push({ path: rel, reason: "case-mismatch" });
        break;
      }
    }
  }
  return out;
}

function diffAgainstManifest(manifest: WorkspaceManifest, found: ReadonlyMap<string, { data: Buffer; executable: boolean | null }>, violations: Violation[], limits: ChangesetLimits): Changeset {
  const base = new Map(manifest.entries.map((entry) => [entry.path, entry]));
  const changes: Change[] = [];
  const foldedBase = new Map(manifest.entries.map((entry) => [entry.path.toLowerCase(), entry.path]));
  violations.push(...treeViolations(manifest, found));
  for (const [rel, file] of found) {
    const content = file.data;
    const before = base.get(rel);
    const after = sha256Hex(content);
    if (file.executable !== null && file.executable !== (before?.executable ?? false)) violations.push({ path: rel, reason: "mode-change" });
    if (after !== before?.sha256 && content.length > limits.maxFileBytes) {
      violations.push({ path: rel, reason: "file-too-large" });
      continue;
    }
    if (before === undefined) {
      const caseTwin = foldedBase.get(rel.toLowerCase());
      if (caseTwin !== undefined) violations.push({ path: rel, reason: "case-mismatch" });
      changes.push(Object.freeze({ path: rel, op: "added", beforeSha256: null, afterSha256: after, content }));
    } else if (before.sha256 !== after) {
      changes.push(Object.freeze({ path: rel, op: "modified", beforeSha256: before.sha256, afterSha256: after, content }));
    }
  }
  for (const entry of manifest.entries) {
    if (!found.has(entry.path) && !violations.some((violation) => violation.path === entry.path)) {
      changes.push(Object.freeze({ path: entry.path, op: "deleted", beforeSha256: entry.sha256, afterSha256: null, content: null }));
    }
  }
  changes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return Object.freeze({
    baseCommit: manifest.baseCommit,
    agentId: manifest.agentId,
    changes: Object.freeze(changes),
    violations: Object.freeze(violations.map((item) => Object.freeze(item))),
  });
}

/** Valida o changeset: qualquer violação o invalida por inteiro. */
export function validateChangeset(changeset: Changeset, engine: PermissionEngine, limits: ChangesetLimits = DEFAULT_CHANGESET_LIMITS): ValidationResult {
  const violations: Violation[] = [...changeset.violations];
  if (changeset.changes.length > limits.maxChangedFiles) violations.push({ path: "", reason: "too-many-changes" });
  let total = 0;
  for (const change of changeset.changes) {
    const decision = engine.evaluate(changeset.agentId, { kind: "write", target: "isolated-workspace", path: change.path });
    if (!decision.allowed || decision.path !== change.path) violations.push({ path: change.path, reason: decision.rule });
    // Caminho de segredo/credencial (lista de leitura negada) também não é criado nem alterado (S-C7).
    if (isSecretPath(change.path)) violations.push({ path: change.path, reason: "secret-path" });
    if (change.content === null) continue;
    total += change.content.length;
    if (change.content.includes(0)) {
      violations.push({ path: change.path, reason: "binary" });
      continue;
    }
    let text: string;
    try {
      text = utf8.decode(change.content);
    } catch {
      violations.push({ path: change.path, reason: "binary" });
      continue;
    }
    for (const [name, pattern] of SECRET_PATTERNS) {
      if (pattern.test(text)) violations.push({ path: change.path, reason: `secret:${name}` });
    }
  }
  if (total > limits.maxTotalBytes) violations.push({ path: "", reason: "changeset-too-large" });
  return Object.freeze({ ok: violations.length === 0, violations: Object.freeze(violations.map((item) => Object.freeze(item))) });
}
