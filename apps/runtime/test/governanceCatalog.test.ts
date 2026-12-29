/**
 * V-I10 (ADR 0006, I10; autorizado em 2026-12-18): a leitura do catálogo pelo
 * runtime fica restrita a `packages/agent-catalog/agents.json` e
 * `packages/agent-catalog/instructions/<id>.md`, sem link, junction, hardlink ou
 * caminho fora da raiz real. Arquivo de governança (`apps/runtime/test/governance*.test.ts`):
 * agentes não podem enfraquecê-lo.
 */

import assert from "node:assert/strict";
import { cpSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CATALOG_DIR, loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";

const NINE = [
  "coordinator", "developer", "code-reviewer", "security-reviewer",
  "architect", "qa-engineer", "devops-engineer", "documentation-engineer", "accessibility-ux-reviewer",
];
const MARK = "CONTEUDO-DE-FORA-DO-CATALOGO";

function tempRoot(t: { after(fn: () => void): void }): { root: string; catalog: string; instructions: string; outside: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "agentes-gov-catalog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const catalog = path.join(root, "packages", "agent-catalog");
  mkdirSync(catalog, { recursive: true });
  cpSync(path.join(DEFAULT_REPO_ROOT, CATALOG_DIR, "agents.json"), path.join(catalog, "agents.json"));
  cpSync(path.join(DEFAULT_REPO_ROOT, CATALOG_DIR, "instructions"), path.join(catalog, "instructions"), { recursive: true });
  const outside = path.join(root, "outside");
  mkdirSync(outside);
  for (const id of NINE) writeFileSync(path.join(outside, `${id}.md`), `${MARK} ${id}\n`);
  cpSync(path.join(catalog, "agents.json"), path.join(outside, "agents.json"));
  return { root, catalog, instructions: path.join(catalog, "instructions"), outside };
}

/** Cria link de diretório (junction no Windows, link simbólico no Linux). */
const dirLink = (target: string, at: string) => symlinkSync(target, at, "junction");

test("positivo: carrega os nove agentes do repositório real e de uma cópia (inclusive raiz com `..`)", (t) => {
  assert.deepEqual(loadRuntimeCatalog(DEFAULT_REPO_ROOT).ids, NINE);
  const { root, instructions } = tempRoot(t);
  writeFileSync(path.join(instructions, "LEIA-ME.txt"), "arquivos que não terminam em .md continuam ignorados\n");
  const catalog = loadRuntimeCatalog(`${root}${path.sep}packages${path.sep}..`);
  assert.deepEqual(catalog.ids, NINE);
  assert.equal(catalog.get("developer")?.instructions, readFileSync(path.join(instructions, "developer.md"), "utf8"));
});

test("negativo: hardlink de instrução para arquivo de fora é recusado (antes vazava o conteúdo)", (t) => {
  const { root, instructions, outside } = tempRoot(t);
  unlinkSync(path.join(instructions, "developer.md"));
  linkSync(path.join(outside, "developer.md"), path.join(instructions, "developer.md"));
  assert.throws(() => loadRuntimeCatalog(root), /um único vínculo: packages\/agent-catalog\/instructions\/developer\.md/);
});

test("negativo: hardlink em agents.json é recusado", (t) => {
  const { root, catalog, outside } = tempRoot(t);
  unlinkSync(path.join(catalog, "agents.json"));
  linkSync(path.join(outside, "agents.json"), path.join(catalog, "agents.json"));
  assert.throws(() => loadRuntimeCatalog(root), /um único vínculo: packages\/agent-catalog\/agents\.json/);
});

test("negativo: junction/link no diretório instructions é recusado", (t) => {
  const { root, instructions, outside } = tempRoot(t);
  renameSync(instructions, `${instructions}-real`);
  dirLink(outside, instructions);
  assert.throws(() => loadRuntimeCatalog(root), /link simbólico ou junction: packages\/agent-catalog\/instructions/);
});

test("negativo: junction/link em packages/agent-catalog e em packages é recusado", (t) => {
  const { root, catalog } = tempRoot(t);
  const alt = path.join(root, "alt");
  renameSync(catalog, alt);
  dirLink(alt, catalog);
  assert.throws(() => loadRuntimeCatalog(root), /link simbólico ou junction: packages\/agent-catalog\/agents\.json/);
  unlinkSync(catalog);
  const packages = path.join(root, "packages");
  const altPackages = path.join(root, "alt-packages");
  mkdirSync(path.join(altPackages), { recursive: true });
  renameSync(alt, path.join(altPackages, "agent-catalog"));
  rmSync(packages, { recursive: true });
  dirLink(altPackages, packages);
  assert.throws(() => loadRuntimeCatalog(root), /link simbólico ou junction: packages\/agent-catalog\/agents\.json/);
});

test("negativo: link simbólico de arquivo é recusado (pulado sem privilégio no Windows)", (t) => {
  const { root, instructions, outside } = tempRoot(t);
  unlinkSync(path.join(instructions, "developer.md"));
  try {
    symlinkSync(path.join(outside, "developer.md"), path.join(instructions, "developer.md"), "file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") return t.skip("sem privilégio para link simbólico de arquivo");
    throw error;
  }
  assert.throws(() => loadRuntimeCatalog(root), /link simbólico ou junction: packages\/agent-catalog\/instructions\/developer\.md/);
});

test("negativo: nome de instrução fora do formato de id é recusado antes da leitura", (t) => {
  for (const name of ["Novo.md", "..md", "a b.md", "-x.md", "x_y.md", "dev..md"]) {
    const { root, instructions } = tempRoot(t);
    writeFileSync(path.join(instructions, name), "texto\n");
    assert.throws(() => loadRuntimeCatalog(root), /nome de instrução fora do formato de id/, name);
  }
});

test("negativo: limites de quantidade e de tamanho; tipos errados", (t) => {
  {
    const { root, instructions } = tempRoot(t);
    for (let i = 0; i < 60; i += 1) writeFileSync(path.join(instructions, `extra-${i}.md`), "x\n");
    assert.throws(() => loadRuntimeCatalog(root), /instruções demais/);
  }
  {
    const { root, instructions } = tempRoot(t);
    writeFileSync(path.join(instructions, "developer.md"), `${"a".repeat(1024 * 1024)}\n`);
    assert.throws(() => loadRuntimeCatalog(root), /arquivo grande demais: packages\/agent-catalog\/instructions\/developer\.md/);
  }
  {
    const { root, catalog } = tempRoot(t);
    rmSync(path.join(catalog, "agents.json"));
    mkdirSync(path.join(catalog, "agents.json"));
    assert.throws(() => loadRuntimeCatalog(root), /não é arquivo regular: packages\/agent-catalog\/agents\.json/);
  }
  {
    const { root, instructions } = tempRoot(t);
    rmSync(instructions, { recursive: true });
    writeFileSync(instructions, "não sou diretório\n");
    assert.throws(() => loadRuntimeCatalog(root), /componente não é diretório: packages\/agent-catalog\/instructions/);
  }
});

test("estrutural: catalog.ts não tem leitor genérico de caminho e só lê o catálogo", () => {
  const source = readFileSync(path.join(DEFAULT_REPO_ROOT, "apps", "runtime", "src", "catalog.ts"), "utf8");
  assert.doesNotMatch(source, /readFileSync|createReadStream|opendirSync|readdirSync\([^d]/, "sem leitura por caminho arbitrário");
  const exported = [...source.matchAll(/^export\s+(?:const|function|interface|class|type)\s+(\w+)/gm)].map((match) => match[1]).sort();
  assert.deepEqual(exported, ["CATALOG_DIR", "RuntimeCatalog", "loadRuntimeCatalog"]);
  // Os únicos caminhos montados partem das partes fixas do catálogo.
  assert.match(source, /const CATALOG_PARTS = \["packages", "agent-catalog"\] as const;/);
  const calls = [...source.matchAll(/readCatalogFile\(([^)]*)\)/g)].map((match) => match[1] ?? "");
  assert.deepEqual(calls.filter((args) => !args.startsWith("realRoot: string")), [
    "realRoot, [...CATALOG_PARTS, \"agents.json\"]",
    "realRoot, [...CATALOG_PARTS, \"instructions\", name]",
  ]);
});
