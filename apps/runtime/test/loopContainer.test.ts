/**
 * Lançador em contêiner (sem Docker): constantes que precisam acompanhar o contrato.
 * O comportamento real é provado em `loopContainer.docker.ts` (`npm run test:sandbox`).
 */
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_EXECUTION_BUDGET } from "../../../packages/contracts/src/execution.ts";
import { LOOP_CONTAINER_LIFETIME_SECONDS, parseIsolationProbe, stageLoopModules } from "../src/sandbox/loopContainer.ts";

test("teto de vida do contêiner = orçamento Z23 + 2 min (o Coordinator para antes; o teto é a reserva fora do Node)", () => {
  assert.equal(LOOP_CONTAINER_LIFETIME_SECONDS, DEFAULT_EXECUTION_BUDGET.wallClockMs / 1000 + 120);
});

test("imagem dos testes Docker: uma ÚNICA fonte fixada por digest (nenhum outro digest literal nos testes)", () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const files = [...readdirSync(dir).map((name) => path.join(dir, name)), ...readdirSync(path.join(dir, "fixtures")).map((name) => path.join(dir, "fixtures", name))].filter((file) => /\.(ts|mjs)$/.test(file));
  const holders = files.filter((file) => /@sha256:[0-9a-f]{64}/.test(readFileSync(file, "utf8")));
  assert.deepEqual(holders.map((file) => path.basename(file)), ["sandboxImage.ts"]);
  const text = readFileSync(path.join(dir, "fixtures/sandboxImage.ts"), "utf8");
  assert.equal(text.match(/SANDBOX_TEST_IMAGE = "[a-z0-9._/-]+@sha256:[0-9a-f]{64}"/g)?.length, 1);
});

/** Raiz com dois módulos, um diretório externo e um pai de preparo vazio (tudo temporário). */
function stagingFixture(t: { after: (fn: () => void) => void }) {
  const base = mkdtempSync(path.join(tmpdir(), "agentes-stage-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "root");
  const outside = path.join(base, "fora");
  const parent = path.join(base, "preparos");
  for (const dir of [path.join(root, "lib"), outside, parent]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(root, "main.ts"), "principal");
  writeFileSync(path.join(root, "lib", "util.ts"), "util");
  writeFileSync(path.join(outside, "util.ts"), "SEGREDO-DE-FORA");
  return { base, root, outside, parent };
}

test("TOCTOU do preparo: cópia fiel dos módulos, com a mesma estrutura, num diretório novo", (t) => {
  const { root, parent } = stagingFixture(t);
  const dir = stageLoopModules(root, ["main.ts", "lib/util.ts"], parent);
  assert.equal(readFileSync(path.join(dir, "main.ts"), "utf8"), "principal");
  assert.equal(readFileSync(path.join(dir, "lib", "util.ts"), "utf8"), "util");
  assert.deepEqual(readdirSync(parent), [path.basename(dir)]);
});

test("preparo legível pelo uid do contêiner no Linux nativo (0755; revisão da PR #4, M2)", { skip: process.platform === "win32" ? "modo POSIX não se aplica ao Windows" : false }, (t) => {
  const { root, parent } = stagingFixture(t);
  const dir = stageLoopModules(root, ["main.ts"], parent);
  assert.equal(statSync(dir).mode & 0o777, 0o755);
});

test("TOCTOU do preparo: componente INTERMEDIÁRIO que é junção/link é recusado e nada sobra", (t) => {
  const { root, outside, parent } = stagingFixture(t);
  rmSync(path.join(root, "lib"), { recursive: true, force: true });
  // Junção no Windows (não exige privilégio); link simbólico de diretório nos demais.
  symlinkSync(outside, path.join(root, "lib"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => stageLoopModules(root, ["main.ts", "lib/util.ts"], parent), /passa por link/);
  assert.deepEqual(readdirSync(parent), [], "preparo parcial removido");
});

test("TOCTOU do preparo: não-arquivo, nome inválido e módulo repetido (destino exclusivo) são recusados", (t) => {
  const { root, parent } = stagingFixture(t);
  assert.throws(() => stageLoopModules(root, ["lib"], parent), /inválido/);
  mkdirSync(path.join(root, "pasta.ts"));
  assert.throws(() => stageLoopModules(root, ["pasta.ts"], parent), /não é arquivo comum/);
  assert.throws(() => stageLoopModules(root, ["../fora/util.ts"], parent), /inválido/);
  // O destino é criado com "wx": nada já existente é seguido nem sobrescrito.
  assert.throws(() => stageLoopModules(root, ["main.ts", "main.ts"], parent), (error: unknown) => (error as NodeJS.ErrnoException).code === "EEXIST");
  assert.deepEqual(readdirSync(parent), []);
});

test("TOCTOU do preparo: hardlink (vínculo múltiplo) é recusado — passaria por todas as conferências de caminho", (t) => {
  const { root, outside, parent } = stagingFixture(t);
  rmSync(path.join(root, "lib", "util.ts"));
  linkSync(path.join(outside, "util.ts"), path.join(root, "lib", "util.ts"));
  assert.throws(() => stageLoopModules(root, ["lib/util.ts"], parent), /vínculo múltiplo/);
  assert.deepEqual(readdirSync(parent), []);
});

const PROBE_OK = ["ifaces=0", "capeff=0000000000000000", "nnp=1", "seccomp=2", "sock=0", "uid=10001", "self=1", "rootro=1", "loopro=1"];
const probe = (overrides: Record<string, string>, base = PROBE_OK) => parseIsolationProbe(base.map((line) => { const key = line.split("=")[0] as string; return key in overrides ? `${key}=${overrides[key]}` : line; }).join("\n") + "\n");
const NONE = { filesystem: false, childProcesses: false, workers: false, network: false, signals: false };

test("sondagem do isolamento: saída completa e conforme → isolado (e nunca acima do teto)", () => {
  assert.deepEqual(probe({}), { filesystem: true, childProcesses: true, workers: true, network: true, signals: true });
  assert.deepEqual(parseIsolationProbe(PROBE_OK.join("\r\n")), probe({}), "CRLF aceito");
});

test("sondagem do isolamento: cada proteção ausente derruba exatamente o que ela garante", () => {
  assert.equal(probe({ ifaces: "1" }).network, false);
  assert.equal(probe({ ifaces: "1" }).signals, true);
  for (const bad of [{ capeff: "00000000a80425fb" }, { nnp: "0" }, { seccomp: "0" }, { seccomp: "1" }]) {
    const result = probe(bad);
    assert.deepEqual([result.filesystem, result.childProcesses, result.workers, result.signals], [false, false, false, false], JSON.stringify(bad));
  }
  assert.deepEqual([probe({ self: "7" }).signals, probe({ self: "7" }).childProcesses, probe({ self: "7" }).filesystem], [false, false, true]);
  for (const bad of [{ sock: "1" }, { uid: "0" }, { rootro: "0" }, { loopro: "0" }]) assert.equal(probe(bad).filesystem, false, JSON.stringify(bad));
});

test("sondagem do isolamento: saída fora do formato → NADA isolado (falha fechada)", () => {
  assert.deepEqual(parseIsolationProbe(""), NONE);
  assert.deepEqual(parseIsolationProbe(PROBE_OK.slice(1).join("\n")), NONE, "chave ausente");
  assert.deepEqual(parseIsolationProbe([...PROBE_OK, "ifaces=0"].join("\n")), NONE, "chave repetida");
  assert.deepEqual(parseIsolationProbe([...PROBE_OK, "extra=1"].join("\n")), NONE, "chave desconhecida");
  assert.deepEqual(parseIsolationProbe([...PROBE_OK, "aviso qualquer"].join("\n")), NONE, "linha estranha");
  assert.deepEqual(probe({ ifaces: "" }), { ...NONE, filesystem: true, childProcesses: true, workers: true, signals: true }, "contagem vazia não é zero");
});
