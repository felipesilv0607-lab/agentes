/**
 * AUXILIAR DE TESTE — nunca usar em produção (V-I10, decisão humana de 2026-12-17).
 *
 * Coleta o changeset de um workspace materializado NO HOST. Percorre a árvore
 * com `lstat` (não segue o último componente) e confere cada arquivo por `fstat`
 * contra o `lstat` (mesmo dispositivo e inode), mas percorre os DIRETÓRIOS por
 * caminho: se outro processo trocar um diretório intermediário por junction
 * durante a coleta, conteúdo de FORA do workspace entra no resultado sem
 * violação (provado em `sandbox.toctou.ts`). Por isso esta coleta saiu de
 * `apps/runtime/src` e a produção coleta só a saída do Sandbox Runner pelo
 * leitor de tar estrito (`collectChangesetFromTar`).
 *
 * Usada pelos testes para exercitar a validação do changeset sobre workspaces
 * reais. O resultado passa pelo MESMO coletor de produção
 * (`collectChangesetFromTar`), de modo que a semântica de comparação com o
 * manifesto, caixa, caminhos excluídos e limites não é duplicada aqui.
 * `src` não pode importar este arquivo (raízes fechadas em `ioBoundary.test.ts`).
 */

import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import path from "node:path";

import { unsafePathReason } from "../src/permissions/paths.ts";
import type { TarFile, TarViolation } from "../src/sandbox/tar.ts";
import { collectChangesetFromTar, DEFAULT_CHANGESET_LIMITS } from "../src/workspace/changeset.ts";
import type { Changeset, ChangesetLimits } from "../src/workspace/changeset.ts";
import type { Workspace } from "../src/workspace/workspaceManager.ts";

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

/** SÓ PARA TESTE: coleta do workspace no host (vulnerável a V-I10 por desenho). */
export function collectChangesetFromHostForTests(workspace: Workspace, limits: ChangesetLimits = DEFAULT_CHANGESET_LIMITS): Changeset {
  const violations: TarViolation[] = [];
  const files = new Map<string, TarFile>();
  const base = new Map(workspace.manifest.entries.map((entry) => [entry.path, entry]));
  const walk = (dir: string, prefix: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const full = path.join(dir, name);
      if (unsafePathReason(rel)) {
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
      // No host o bit executável não é confiável (Windows): repete o do commit-base, sem comparar.
      else files.set(rel, { path: rel, data: content, executable: base.get(rel)?.executable ?? false });
    }
  };
  walk(workspace.dir, "");
  return collectChangesetFromTar(workspace.manifest, { files, violations }, limits);
}
