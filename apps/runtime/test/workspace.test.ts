/**
 * Workspace Manager e changeset (ADR 0004, S4/S8/S9/S10/S12; ADR 0005, P3/P4).
 * Repositório Git temporário real; caminhos hostis criados no sistema de
 * arquivos real (junction, hardlink). Nenhum contêiner nem executor.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";
import { readTar, writeTar } from "../src/sandbox/tar.ts";
import * as changesetModule from "../src/workspace/changeset.ts";
import { collectChangesetFromTar, validateChangeset } from "../src/workspace/changeset.ts";
// Coleta do workspace no HOST só existe como auxiliar de teste (V-I10): a produção coleta pelo tar.
import { collectChangesetFromHostForTests as collectChangeset } from "./sandboxHostCollector.ts";
import { GitTreeError, listTree, resolveCommit, resolveGitBinary } from "../src/workspace/gitTree.ts";
import { createWorkspace, exportWorkspaceArchive, removeTree, sha256Hex, WorkspaceError } from "../src/workspace/workspaceManager.ts";
import type { Workspace } from "../src/workspace/workspaceManager.ts";

const catalog = loadRuntimeCatalog(DEFAULT_REPO_ROOT);
const isolated = createPermissionEngine(catalog.agents, { isolationEnabled: true });

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

const realTemp = (prefix: string): string => realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));

interface Fixture {
  repo: string;
  parent: string;
  outside: string;
  base: string;
}

function makeFixture(t: { after(fn: () => void): void }, extra?: (repo: string) => void): Fixture {
  const repo = realTemp("ws-repo-");
  const parent = realTemp("ws-parent-");
  const outside = realTemp("ws-outside-");
  t.after(() => {
    for (const dir of [parent, repo, outside]) {
      removeTree(dir);
      rmSync(dir, { recursive: true, force: true });
    }
  });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "teste");
  git(repo, "config", "user.email", "teste@example.invalid");
  git(repo, "config", "core.autocrlf", "false");
  const files: Record<string, string> = {
    "README.md": "leia\n",
    "docs/a.md": "documento\n",
    "apps/runtime/src/x.ts": "export const x = 1;\n",
    "standards/p.md": "politica\n",
    ".env": "SEGREDO=nao-exportar\n",
    "scripts/run.sh": "echo ok\n",
  };
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), content);
  }
  git(repo, "add", "-f", "-A");
  git(repo, "update-index", "--chmod=+x", "scripts/run.sh");
  const linkTarget = git(repo, "hash-object", "-w", "--stdin");
  git(repo, "update-index", "--add", "--cacheinfo", `120000,${linkTarget},lnk`);
  git(repo, "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`);
  extra?.(repo);
  git(repo, "commit", "-q", "-m", "base");
  return { repo, parent, outside, base: resolveCommit(repo, "HEAD") };
}

const create = (fx: Fixture, agentId = "developer"): Workspace =>
  createWorkspace({ repoRoot: fx.repo, baseCommit: fx.base, agentId, engine: isolated, parentDir: fx.parent });

test("exportação: só objetos do commit-base permitidos à leitura; links, submódulos e segredos ficam de fora", (t) => {
  const fx = makeFixture(t);
  writeFileSync(path.join(fx.repo, "nao-rastreado.txt"), "local\n");
  const ws = create(fx);
  const exported = ws.manifest.entries.map((entry) => entry.path).sort();
  assert.deepEqual(exported, ["README.md", "apps/runtime/src/x.ts", "docs/a.md", "scripts/run.sh", "standards/p.md"]);
  assert.deepEqual(
    [...ws.manifest.excluded].sort((a, b) => a.path.localeCompare(b.path)),
    [{ path: ".env", reason: "secret-path" }, { path: "lnk", reason: "symlink" }, { path: "sub", reason: "submodule" }],
  );
  assert.equal(existsSync(path.join(ws.dir, ".git")), false);
  assert.equal(existsSync(path.join(ws.dir, "nao-rastreado.txt")), false);
  assert.equal(existsSync(path.join(ws.dir, ".env")), false);
  for (const entry of ws.manifest.entries) {
    const data = readFileSync(path.join(ws.dir, entry.path));
    assert.equal(sha256Hex(data), entry.sha256, entry.path);
  }
  assert.equal(ws.manifest.entries.find((entry) => entry.path === "scripts/run.sh")?.executable, true);
  assert.ok(Object.isFrozen(ws.manifest) && Object.isFrozen(ws.manifest.entries));
  assert.equal(ws.manifest.baseCommit, fx.base);
});

test("RV-B-M1: tar de entrada vem dos objetos Git em memória, igual ao do disco, e ignora o working tree", (t) => {
  const fx = makeFixture(t);
  const options = { repoRoot: fx.repo, baseCommit: fx.base, agentId: "developer", engine: isolated };
  // O working tree diverge do commit-base: nada disso pode entrar no tar.
  writeFileSync(path.join(fx.repo, "README.md"), "ALTERADO NO DISCO\n");
  writeFileSync(path.join(fx.repo, "nao-rastreado.txt"), "local\n");
  const parentBefore = readdirSync(fx.parent);
  const exported = exportWorkspaceArchive(options);
  assert.deepEqual(readdirSync(fx.parent), parentBefore, "nenhum diretório criado");
  assert.ok(Object.isFrozen(exported) && Object.isFrozen(exported.manifest));

  const limits = { maxEntries: 100, maxFileBytes: 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 };
  const parsed = readTar(exported.archive, limits);
  assert.deepEqual(parsed.violations, []);
  assert.deepEqual([...parsed.files.keys()].sort(), exported.manifest.entries.map((entry) => entry.path).sort());
  for (const entry of exported.manifest.entries) {
    const file = parsed.files.get(entry.path)!;
    assert.equal(sha256Hex(file.data), entry.sha256, entry.path);
    assert.equal(file.data.length, entry.size, entry.path);
    assert.equal(file.executable, entry.executable, entry.path);
  }
  assert.equal(parsed.files.get("README.md")!.data.toString(), "leia\n", "conteúdo do commit-base, não do disco");
  assert.equal(parsed.files.has(".env"), false);
  assert.equal(parsed.files.has("nao-rastreado.txt"), false);

  // Equivalência com o fluxo de disco (mesma seleção, mesmo manifesto, mesmos bytes do tar).
  const ws = create(fx);
  assert.deepEqual(exported.manifest, ws.manifest);
  const fromDisk = writeTar(ws.manifest.entries.map((entry) => ({ path: entry.path, data: readFileSync(path.join(ws.dir, entry.path)), executable: entry.executable })));
  assert.ok(fromDisk.equals(exported.archive));
});

test("RV-B-M1: exportação em memória aplica as mesmas recusas (caixa, limites) sem tocar o disco", (t) => {
  const fx = makeFixture(t);
  const options = { repoRoot: fx.repo, baseCommit: fx.base, agentId: "developer", engine: isolated };
  assert.throws(() => exportWorkspaceArchive({ ...options, limits: { maxFiles: 2, maxFileBytes: 1024, maxTotalBytes: 1024 * 1024 } }), (error: unknown) => error instanceof WorkspaceError && error.code === "workspace-too-many-files");
  assert.throws(() => exportWorkspaceArchive({ ...options, limits: { maxFiles: 100, maxFileBytes: 4, maxTotalBytes: 1024 * 1024 } }), (error: unknown) => error instanceof WorkspaceError && error.code === "workspace-file-too-large");
  const collide = makeFixture(t, (repo) => {
    const blob = git(repo, "hash-object", "-w", "--stdin");
    git(repo, "update-index", "--add", "--cacheinfo", `100644,${blob},docs/A.md`);
  });
  assert.throws(() => exportWorkspaceArchive({ ...options, repoRoot: collide.repo, baseCommit: collide.base }), (error: unknown) => error instanceof WorkspaceError && error.code === "case-collision-in-base");
});

test("exportação: diretório-pai inexistente, dentro do repositório ou por junction é recusado", (t) => {
  const fx = makeFixture(t);
  const attempt = (parentDir: string): string => {
    try {
      createWorkspace({ repoRoot: fx.repo, baseCommit: fx.base, agentId: "developer", engine: isolated, parentDir });
      return "aceito";
    } catch (error) {
      return error instanceof WorkspaceError ? error.code : String(error);
    }
  };
  assert.equal(attempt(path.join(fx.parent, "nao-existe")), "workspace-parent-missing");
  assert.equal(attempt(path.join(fx.repo, "docs")), "workspace-parent-overlaps-repository");
  // Auditoria de 2026-12-28: `..ws` é um diretório dentro do repositório.
  mkdirSync(path.join(fx.repo, "..ws"));
  assert.equal(attempt(path.join(fx.repo, "..ws")), "workspace-parent-overlaps-repository");
  const junction = path.join(fx.outside, "via-junction");
  symlinkSync(fx.parent, junction, "junction");
  assert.equal(attempt(junction), "workspace-parent-link");
  unlinkSync(junction);
});

test("exportação: nomes que colidem sem diferenciar caixa recusam o workspace inteiro", (t) => {
  const fx = makeFixture(t, (repo) => {
    const blob = git(repo, "hash-object", "-w", "--stdin");
    git(repo, "update-index", "--add", "--cacheinfo", `100644,${blob},docs/A.md`);
  });
  assert.throws(() => create(fx), (error: unknown) => error instanceof WorkspaceError && error.code === "case-collision-in-base");
});

test("git: referência com opção, espaço ou vazia é recusada; ls-tree exige SHA-1 resolvido", (t) => {
  const fx = makeFixture(t);
  for (const ref of ["-x", "--output=/tmp/x", "HEAD stash", "", "a\nb"]) assert.throws(() => resolveCommit(fx.repo, ref), GitTreeError, JSON.stringify(ref));
  assert.throws(() => listTree(fx.repo, "HEAD"), GitTreeError);
  assert.throws(() => resolveCommit(fx.repo, "nao-existe"), GitTreeError);
});

test("changeset: sem alteração não há mudanças; alterações legítimas do developer são válidas", (t) => {
  const fx = makeFixture(t);
  const ws = create(fx);
  const empty = collectChangeset(ws);
  assert.deepEqual([empty.changes, empty.violations], [[], []]);
  // 2026-12-23 (achado 1): `apps/runtime/src/**` é governança; a modificação legítima passa a ser em `docs/`.
  writeFileSync(path.join(ws.dir, "docs/a.md"), "alterado\n");
  writeFileSync(path.join(ws.dir, "docs/novo.md"), "novo\n");
  unlinkSync(path.join(ws.dir, "README.md"));
  const changeset = collectChangeset(ws);
  assert.deepEqual(changeset.violations, []);
  assert.deepEqual(changeset.changes.map((change) => [change.path, change.op]), [
    ["README.md", "deleted"], ["docs/a.md", "modified"], ["docs/novo.md", "added"],
  ]);
  assert.deepEqual(validateChangeset(changeset, isolated), { ok: true, violations: [] });
  // O mesmo changeset com alteração em `apps/runtime/src/` é recusado.
  writeFileSync(path.join(ws.dir, "apps/runtime/src/x.ts"), "export const x = 2;\n");
  const governed = validateChangeset(collectChangeset(ws), isolated);
  assert.equal(governed.ok, false);
  assert.ok(governed.violations.some((v) => v.path === "apps/runtime/src/x.ts"), JSON.stringify(governed.violations));
});

test("changeset: governança, caminho restrito, fora do escopo, caixa e papel somente leitura são recusados", (t) => {
  const fx = makeFixture(t);
  const ws = create(fx);
  writeFileSync(path.join(ws.dir, "standards/p.md"), "politica alterada\n");
  mkdirSync(path.join(ws.dir, ".github/workflows"), { recursive: true });
  writeFileSync(path.join(ws.dir, ".github/workflows/ci.yml"), "on: push\n");
  writeFileSync(path.join(ws.dir, "outro.txt"), "fora\n");
  writeFileSync(path.join(ws.dir, "package.json"), "{}\n");
  const result = validateChangeset(collectChangeset(ws), isolated);
  assert.equal(result.ok, false);
  const reasons = Object.fromEntries(result.violations.map((violation) => [violation.path, violation.reason]));
  assert.deepEqual(reasons, {
    ".github/workflows/ci.yml": "restricted-path",
    "outro.txt": "out-of-scope",
    "package.json": "governance-path",
    "standards/p.md": "governance-path",
  });
  // Mesmo changeset atribuído a um revisor somente leitura.
  const reviewer = createWorkspace({ repoRoot: fx.repo, baseCommit: fx.base, agentId: "code-reviewer", engine: isolated, parentDir: fx.parent });
  writeFileSync(path.join(reviewer.dir, "docs/a.md"), "mudou\n");
  assert.deepEqual(validateChangeset(collectChangeset(reviewer), isolated).violations, [{ path: "docs/a.md", reason: "read-only-agent" }]);
  // Variação só de caixa de um arquivo existente.
  const cased = create(fx);
  unlinkSync(path.join(cased.dir, "docs/a.md"));
  writeFileSync(path.join(cased.dir, "docs/A.md"), "documento\n");
  assert.ok(collectChangeset(cased).violations.some((violation) => violation.path === "docs/A.md" && violation.reason === "case-mismatch"));
});

test("changeset: junction e hardlink criados pelo agente são recusados; a remoção não segue a junction", (t) => {
  const fx = makeFixture(t);
  const secret = path.join(fx.outside, "segredo.txt");
  writeFileSync(secret, "fora do workspace\n");
  const ws = create(fx);
  symlinkSync(fx.outside, path.join(ws.dir, "docs/fuga"), "junction");
  linkSync(secret, path.join(ws.dir, "docs/hard.md"));
  const changeset = collectChangeset(ws);
  assert.deepEqual(
    [...changeset.violations].sort((a, b) => a.path.localeCompare(b.path)),
    [{ path: "docs/fuga", reason: "link" }, { path: "docs/hard.md", reason: "hardlink" }],
  );
  assert.equal(validateChangeset(changeset, isolated).ok, false);
  removeTree(ws.dir);
  assert.equal(existsSync(ws.dir), false);
  assert.equal(readFileSync(secret, "utf8"), "fora do workspace\n", "alvo da junction e do hardlink intacto");
});

test("changeset: binário, segredo conhecido e limites recusam o changeset", (t) => {
  const fx = makeFixture(t);
  const ws = create(fx);
  writeFileSync(path.join(ws.dir, "docs/bin.md"), Buffer.from([0x61, 0x00, 0x62]));
  writeFileSync(path.join(ws.dir, "docs/latin1.md"), Buffer.from([0xe9, 0x0a]));
  writeFileSync(path.join(ws.dir, "docs/token.md"), `chave: ${"ghp_"}${"A1".repeat(18)}\n`);
  writeFileSync(path.join(ws.dir, "docs/pgp.md"), `-----BEGIN PGP ${"PRIVATE"} KEY BLOCK-----\nabc\n`);
  writeFileSync(path.join(ws.dir, "docs/key.md"), `-----BEGIN ${"PRIVATE"} KEY-----\nabc\n`);
  const reasons = validateChangeset(collectChangeset(ws), isolated).violations.map((violation) => `${violation.path}:${violation.reason}`).sort();
  assert.deepEqual(reasons, ["docs/bin.md:binary", "docs/key.md:secret:private-key", "docs/latin1.md:binary", "docs/pgp.md:secret:private-key", "docs/token.md:secret:github-token"]);
  const limits = { maxChangedFiles: 1, maxFileBytes: 4, maxTotalBytes: 4 };
  const limited = create(fx);
  writeFileSync(path.join(limited.dir, "docs/um.md"), "1\n");
  writeFileSync(path.join(limited.dir, "docs/dois.md"), "texto grande\n");
  const collected = collectChangeset(limited, limits);
  assert.deepEqual(collected.violations, [{ path: "docs/dois.md", reason: "file-too-large" }]);
  writeFileSync(path.join(limited.dir, "docs/dois.md"), "2\n");
  writeFileSync(path.join(limited.dir, "docs/tres.md"), "3\n");
  assert.ok(validateChangeset(collectChangeset(limited, limits), isolated, limits).violations.some((violation) => violation.reason === "too-many-changes"));
});

test("changeset: sem isolamento ativo o motor recusa toda escrita (o executor nunca é ligado por padrão)", (t) => {
  const fx = makeFixture(t);
  const production = createPermissionEngine(catalog.agents, { isolationEnabled: false });
  const ws = createWorkspace({ repoRoot: fx.repo, baseCommit: fx.base, agentId: "developer", engine: production, parentDir: fx.parent });
  writeFileSync(path.join(ws.dir, "docs/a.md"), "mudou\n");
  assert.deepEqual(validateChangeset(collectChangeset(ws), production).violations, [{ path: "docs/a.md", reason: "isolation-unavailable" }]);
});

test("changeset pela saída do sandbox (tar): alteração válida, link, modo executável e governança", (t) => {
  const fx = makeFixture(t);
  const ws = create(fx);
  const read = (entryPath: string): Buffer => readFileSync(path.join(ws.dir, entryPath));
  const files = ws.manifest.entries.map((entry) => ({ path: entry.path, data: read(entry.path), executable: entry.executable }));
  const changed = files
    .filter((file) => file.path !== "README.md")
    .map((file) => (file.path === "docs/a.md" ? { ...file, data: Buffer.from("alterado\n") } : file));
  changed.push({ path: "docs/novo.md", data: Buffer.from("novo\n"), executable: false });
  const output = readTar(writeTar(changed), { maxEntries: 100, maxFileBytes: 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 });
  const changeset = collectChangesetFromTar(ws.manifest, output);
  assert.deepEqual(changeset.changes.map((change) => [change.path, change.op]), [["README.md", "deleted"], ["docs/a.md", "modified"], ["docs/novo.md", "added"]]);
  assert.deepEqual(validateChangeset(changeset, isolated), { ok: true, violations: [] });
  // Modo executável alterado (S12) e arquivo de governança.
  const hostile = files.map((file) => (file.path === "docs/a.md" ? { ...file, executable: true } : file.path === "standards/p.md" ? { ...file, data: Buffer.from("x\n") } : file));
  const hostileSet = collectChangesetFromTar(ws.manifest, readTar(writeTar(hostile), { maxEntries: 100, maxFileBytes: 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 }));
  const reasons = validateChangeset(hostileSet, isolated).violations.map((item) => `${item.path}:${item.reason}`).sort();
  assert.deepEqual(reasons, ["docs/a.md:mode-change", "standards/p.md:governance-path"]);
  // Violações do tar (link vindo do contêiner) invalidam o changeset inteiro.
  const withLink = collectChangesetFromTar(ws.manifest, { files: output.files, violations: [{ path: "docs/lnk", reason: "link" }] });
  assert.equal(validateChangeset(withLink, isolated).ok, false);
});

test("changeset (revisão 2026-12-17): caminho excluído do workspace, conflito arquivo/diretório, caixa em diretório e caminho de segredo", () => {
  const entry = (p: string, data: string) => Object.freeze({ path: p, sha256: sha256Hex(Buffer.from(data)), size: data.length, executable: false });
  const manifest = Object.freeze({
    baseCommit: "a".repeat(40),
    agentId: "developer",
    entries: Object.freeze([entry("docs/a.md", "base\n"), entry("docs/guia/b.md", "base\n")]),
    excluded: Object.freeze([
      Object.freeze({ path: "docs/lnk", reason: "symlink" }),
      Object.freeze({ path: "docs/vendor", reason: "submodule" }),
      Object.freeze({ path: "docs/chaves/id.pem", reason: "read-denied" }),
    ]),
  });
  const limits = { maxEntries: 100, maxFileBytes: 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 };
  const reasonsFor = (files: Record<string, string>): string[] => {
    const all = { "docs/a.md": "base\n", "docs/guia/b.md": "base\n", ...files };
    const tar = readTar(writeTar(Object.entries(all).map(([p, data]) => ({ path: p, data: Buffer.from(data), executable: false }))), limits);
    const set = collectChangesetFromTar(manifest, tar);
    return [...set.violations, ...validateChangeset(set, isolated).violations.filter((v) => !set.violations.includes(v))].map((v) => `${v.path}:${v.reason}`).sort();
  };
  // Escrever onde há link, submódulo ou arquivo nunca exportado substituiria um objeto existente.
  assert.ok(reasonsFor({ "docs/lnk": "x\n" }).includes("docs/lnk:excluded-path"));
  assert.ok(reasonsFor({ "docs/vendor/x.md": "x\n" }).includes("docs/vendor/x.md:excluded-path"));
  assert.ok(reasonsFor({ "docs/chaves/id.pem": "x\n" }).includes("docs/chaves/id.pem:excluded-path"));
  assert.ok(reasonsFor({ "docs/chaves": "x\n" }).includes("docs/chaves:excluded-path"), "arquivo no lugar do diretório de um excluído");
  assert.ok(reasonsFor({ "DOCS/LNK": "x\n" }).includes("DOCS/LNK:excluded-path"), "sem diferenciar caixa");
  // Mesmo caminho como arquivo e diretório.
  assert.ok(reasonsFor({ "docs/novo.md": "x\n", "docs/novo.md/c.md": "y\n" }).includes("docs/novo.md/c.md:file-directory-conflict"));
  // Prefixo de diretório com caixa diferente do commit-base ou de outra entrada.
  assert.ok(reasonsFor({ "docs/Guia/c.md": "x\n" }).includes("docs/Guia/c.md:case-mismatch"));
  assert.ok(reasonsFor({ "docs/Nova/x.md": "x\n", "docs/nova/y.md": "y\n" }).some((r) => r.endsWith(":case-mismatch")));
  // Caminho de segredo (lista de leitura negada) não é criado, mesmo dentro do escopo.
  assert.ok(reasonsFor({ "docs/secrets.txt": "nada\n" }).includes("docs/secrets.txt:secret-path"));
  // Controle: alteração legítima continua válida.
  assert.deepEqual(reasonsFor({ "docs/guia/c.md": "novo\n" }), []);
});

test("re-revisão 2026-12-17: arquivos novos que só diferem em caixa são recusados; grafias de diretório já existentes no commit-base não geram falso positivo", () => {
  const entry = (p: string) => Object.freeze({ path: p, sha256: sha256Hex(Buffer.from("base\n")), size: 5, executable: false });
  const manifest = Object.freeze({ baseCommit: "a".repeat(40), agentId: "developer", entries: Object.freeze([entry("docs/Guia/a.md"), entry("docs/guia/b.md")]), excluded: Object.freeze([]) });
  const file = (p: string, data: string) => [p, Object.freeze({ path: p, data: Buffer.from(data), executable: false })] as const;
  const base = [file("docs/Guia/a.md", "base\n"), file("docs/guia/b.md", "base\n")];
  const reasons = (...extra: (readonly [string, { path: string; data: Buffer; executable: boolean }])[]): string[] =>
    collectChangesetFromTar(manifest, { files: new Map([...base, ...extra]), violations: [] }).violations.map((v) => `${v.path}:${v.reason}`);
  assert.deepEqual(reasons(file("docs/guia/c.md", "novo\n")), [], "grafia existente no commit-base é aceita");
  assert.deepEqual(reasons(file("docs/Guia/c.md", "novo\n")), []);
  assert.ok(reasons(file("docs/GUIA/c.md", "novo\n")).includes("docs/GUIA/c.md:case-mismatch"), "grafia nova de diretório existente");
  assert.ok(reasons(file("docs/x.md", "1\n"), file("docs/X.md", "2\n")).some((r) => r.endsWith(":case-mismatch")), "dois arquivos novos que só diferem em caixa");
});

test("V-I10: produção coleta só pelo tar; a coleta do host é exclusiva de teste e não é importável por src", () => {
  assert.deepEqual(Object.keys(changesetModule).filter((name) => /^collect/.test(name)), ["collectChangesetFromTar"]);
  const srcRoot = path.join(DEFAULT_REPO_ROOT, "apps/runtime/src");
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|mts|js|mjs)$/.test(entry.name)) {
        const text = readFileSync(full, "utf8");
        if (/sandboxHostCollector|collectChangesetFromHostForTests|\bcollectChangeset\b(?!FromTar)/.test(text) && !full.endsWith(path.join("workspace", "changeset.ts"))) offenders.push(full);
        if (/from\s+["'][^"']*\/test\//.test(text)) offenders.push(`${full} (importa test/)`);
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(offenders, []);
  // changeset.ts menciona o nome antigo só no comentário histórico; não importa node:fs.
  const changesetSource = readFileSync(path.join(srcRoot, "workspace", "changeset.ts"), "utf8");
  assert.doesNotMatch(changesetSource, /from\s+["']node:fs["']/);
  assert.doesNotMatch(changesetSource, /export\s+function\s+collectChangeset\b(?!FromTar)/);
});

test("RV-B-I2: o git é resolvido só em diretório absoluto do PATH; entrada relativa ou vazia é ignorada", (t) => {
  const name = process.platform === "win32" ? "git.exe" : "git";
  const sep = process.platform === "win32" ? ";" : ":";
  const cwd = process.cwd();
  const dir = mkdtempSync(path.join(tmpdir(), "agentes-git-"));
  t.after(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(path.join(dir, name), "");
  process.chdir(dir);
  // Um git plantado no diretório atual não é achado por entradas relativas.
  assert.equal(resolveGitBinary(["", ".", "./", "bin"].join(sep)), null);
  assert.equal(resolveGitBinary(""), null);
  // Diretório absoluto: caminho absoluto devolvido.
  const found = resolveGitBinary(["relativo", dir].join(sep));
  assert.equal(found, path.join(dir, name));
  assert.ok(found !== null && path.isAbsolute(found));
  // Cache por valor de PATH (revisão de 2026-12-23): outro PATH → outra resolução.
  const other = mkdtempSync(path.join(tmpdir(), "agentes-git2-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  writeFileSync(path.join(other, name), "");
  assert.equal(resolveGitBinary(other), path.join(other, name));
  assert.equal(resolveGitBinary(dir), path.join(dir, name));
  assert.equal(resolveGitBinary(""), null);
  // O processo real encontra um git absoluto (o CI e a máquina local têm git).
  const real = resolveGitBinary();
  assert.ok(real !== null && path.isAbsolute(real));
});
