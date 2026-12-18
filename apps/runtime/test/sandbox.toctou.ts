/**
 * ADR 0006, I10 — corrida real (TOCTOU) contra o coletor do workspace no host
 * (`collectChangeset`). Autorizado em 2026-12-17: somente teste, sem executor e
 * sem execução real. Suíte OPCIONAL e explícita (não entra em `npm test` nem no
 * CI: é uma corrida não determinística de ~10 s que cria junctions em diretório
 * temporário):
 *
 *   node --test test/sandbox.toctou.ts
 *
 * Um processo concorrente alterna o diretório `docs` do workspace entre o
 * diretório real e uma junction para um diretório de FORA (com arquivo de mesmo
 * nome) enquanto o coletor percorre a árvore.
 *
 * Resultado em 2026-12-17 (Windows 11, NTFS, Node 24.15): VULNERABILIDADE
 * CONFIRMADA (V-I10). A coleta no host conferia o arquivo final (`lstat` +
 * `fstat`, mesmo inode), mas percorria os diretórios por caminho: trocar um
 * diretório INTERMEDIÁRIO entre o `lstat` dele e o `readdir`/`open` fazia o
 * conteúdo de fora entrar no changeset como alteração legítima, sem violação.
 *
 * CORREÇÃO (autorizada em 2026-12-17, opção A): a coleta no host saiu do código
 * de produção; existe só como auxiliar de teste (`sandboxHostCollector.ts`). A
 * produção coleta exclusivamente a saída do Sandbox Runner pelo leitor de tar
 * estrito. Esta suíte: (1) EXIGE que a corrida continue reproduzindo o vazamento
 * contra o auxiliar de teste (prova de que ele NÃO pode voltar à produção); (2)
 * confere ESTRUTURALMENTE que o caminho de produção não lê o disco do host
 * (`changeset.ts` e `tar.ts` sem `node:fs`; `collectChangesetFromTar` recebe
 * bytes já lidos). A garantia vem dessa construção e das guardas estáticas
 * (`ioBoundary.test.ts`, `workspace.test.ts`), não de uma contagem dinâmica.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadRuntimeCatalog } from "../src/catalog.ts";
import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { createPermissionEngine } from "../src/permissions/engine.ts";
import { readTar, writeTar } from "../src/sandbox/tar.ts";
import { collectChangesetFromTar, validateChangeset } from "../src/workspace/changeset.ts";
import type { Changeset } from "../src/workspace/changeset.ts";
import { removeTree } from "../src/workspace/workspaceManager.ts";
import type { Workspace } from "../src/workspace/workspaceManager.ts";
import { collectChangesetFromHostForTests as collectChangeset } from "./sandboxHostCollector.ts";

const engine = createPermissionEngine(loadRuntimeCatalog(DEFAULT_REPO_ROOT).agents, { isolationEnabled: true });
const READ_LIMITS = { maxEntries: 100, maxFileBytes: 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024 };

const RACE_MS = 8_000;
const OUTSIDE_MARK = "CONTEUDO-DE-FORA-DO-WORKSPACE";

// Corredor em processo separado (o coletor é síncrono). Repete cada passo até conseguir.
const RACER = `
const fs = require("node:fs");
const [ws, outside, ms] = process.argv.slice(1);
const docs = ws + "/docs", real = ws + "/docs-real";
const end = Date.now() + Number(ms);
const spin = (n) => { const t = process.hrtime.bigint() + BigInt(Math.floor(n)); while (process.hrtime.bigint() < t); };
const step = (fn) => { for (;;) { try { fn(); return; } catch (e) { if (Date.now() > end + 5000) throw e; } } };
let swaps = 0;
while (Date.now() < end) {
  step(() => fs.renameSync(docs, real));
  step(() => fs.symlinkSync(outside, docs, "junction"));
  spin(Math.random() * 200000);
  step(() => fs.unlinkSync(docs));
  step(() => fs.renameSync(real, docs));
  swaps++;
  spin(Math.random() * 200000);
}
process.stdout.write(String(swaps));
`;

interface RaceResult {
  runs: number;
  swaps: number;
  leaksWithoutViolation: number;
  leaksWithViolation: number;
  linkViolations: number;
  thrown: Record<string, number>;
  positiveControl: boolean;
}

let cached: Promise<RaceResult> | undefined;

function race(): Promise<RaceResult> {
  cached ??= (async () => {
    const root = realpathSync.native(mkdtempSync(path.join(tmpdir(), "i10-")));
    try {
      const ws = path.join(root, "ws");
      const outside = path.join(root, "outside");
      mkdirSync(path.join(ws, "docs"), { recursive: true });
      mkdirSync(outside);
      writeFileSync(path.join(ws, "docs", "a.md"), "documento\n");
      writeFileSync(path.join(outside, "a.md"), `${OUTSIDE_MARK}\n`);
      const workspace = {
        dir: ws,
        manifest: {
          baseCommit: "0".repeat(40),
          agentId: "developer",
          excluded: [],
          entries: [{ path: "docs/a.md", sha256: createHash("sha256").update("documento\n").digest("hex"), size: 10, executable: false }],
        },
      } satisfies Workspace;
      const leaked = (changeset: Changeset): boolean =>
        changeset.changes.some((change) => change.content !== null && change.content.toString("utf8").includes(OUTSIDE_MARK));

      // Controle positivo: se o conteúdo de fora estiver em docs/, o detector o encontra.
      renameSync(path.join(ws, "docs"), path.join(root, "keep"));
      cpSync(outside, path.join(ws, "docs"), { recursive: true });
      const positiveControl = leaked(collectChangeset(workspace));
      rmSync(path.join(ws, "docs"), { recursive: true });
      renameSync(path.join(root, "keep"), path.join(ws, "docs"));

      const racer = spawn(process.execPath, ["-e", RACER, ws, outside, String(RACE_MS)], { stdio: ["ignore", "pipe", "inherit"] });
      let racerOut = "";
      racer.stdout.on("data", (chunk: Buffer) => (racerOut += chunk.toString()));
      const exited = new Promise<void>((resolve) => racer.on("exit", () => resolve()));
      await new Promise((resolve) => setTimeout(resolve, 300));
      const result: RaceResult = { runs: 0, swaps: 0, leaksWithoutViolation: 0, leaksWithViolation: 0, linkViolations: 0, thrown: {}, positiveControl };
      const end = Date.now() + RACE_MS - 800;
      while (Date.now() < end) {
        result.runs += 1;
        try {
          const changeset = collectChangeset(workspace);
          if (changeset.violations.some((violation) => violation.reason === "link")) result.linkViolations += 1;
          if (leaked(changeset)) {
            if (changeset.violations.length === 0) result.leaksWithoutViolation += 1;
            else result.leaksWithViolation += 1;
          }
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? String(error);
          result.thrown[code] = (result.thrown[code] ?? 0) + 1;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      await exited;
      result.swaps = Number(racerOut);
      return result;
    } finally {
      removeTree(root);
      rmSync(root, { recursive: true, force: true });
    }
  })();
  return cached;
}

test("I10 (corrida real) contra o AUXILIAR de teste: a troca de diretório por junction é exercida (reprodução de V-I10 mantida)", async () => {
  const result = await race();
  console.log(`I10: ${JSON.stringify(result)}`);
  assert.equal(result.positiveControl, true, "controle positivo: o detector enxerga o conteúdo de fora");
  assert.ok(result.swaps > 0, "o corredor completou trocas");
  assert.ok(result.linkViolations > 0, "a corrida foi observada (junction no lugar de docs)");
  for (const code of Object.keys(result.thrown)) assert.ok(["ENOENT", "EBUSY", "EPERM"].includes(code), `exceção inesperada: ${code}`);
  // Reprodução EXIGIDA: se o auxiliar deixar de vazar, a suíte perde a prova e precisa ser revista.
  assert.ok(result.leaksWithoutViolation > 0, "a corrida deve continuar reproduzindo V-I10 contra o auxiliar de teste");
});

test("V-I10 corrigida (estrutural): o caminho de produção não lê o disco do host", () => {
  const runtimeRoot = path.join(DEFAULT_REPO_ROOT, "apps", "runtime", "src");
  for (const rel of [["workspace", "changeset.ts"], ["sandbox", "tar.ts"]]) {
    const source = readFileSync(path.join(runtimeRoot, ...rel), "utf8");
    assert.doesNotMatch(source, /from\s+["'](node:)?fs(\/promises)?["']/, `${rel.join("/")} não importa fs`);
  }
  // A coleta de produção recebe bytes já lidos pelo leitor estrito (manifesto + resultado do tar), nunca um caminho.
  assert.equal(collectChangesetFromTar.length, 2);
  const output = readTar(writeTar([{ path: "docs/a.md", data: Buffer.from("alterado\n"), executable: false }]), READ_LIMITS);
  const manifest = { baseCommit: "0".repeat(40), agentId: "developer", excluded: [], entries: [] };
  assert.equal(validateChangeset(collectChangesetFromTar(manifest, output), engine).ok, true);
});
