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
import { LOOP_CONTAINER_LIFETIME_SECONDS, parseIsolationProbe, stageLoopModules, sweepContainers } from "../src/sandbox/loopContainer.ts";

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

// Revisão da PR #4, P8 (observado): "ausente" logo após um tempo-limite pode ser "ainda não criado".
const fakeCall = (script: Array<{ status: number | null; stdout: string; timedOut?: boolean }>) => {
  const calls: string[][] = [];
  let index = 0;
  const call = async (args: readonly string[]) => {
    calls.push([...args]);
    if (args[0] === "rm") return { status: 0, stdout: "", stderr: "", timedOut: false };
    const step = script[Math.min(index, script.length - 1)]!;
    index += 1;
    return { status: step.status, stdout: step.stdout, stderr: "", timedOut: step.timedOut ?? false };
  };
  return { calls, call: call as never };
};
const ID = "a".repeat(64);
const PROBE = "name=^agentes-loop-probe-0123abcd-0000-4000-8000-0123456789ab$";

test("revisão cruzada M1: sweepContainers recusa filtro vazio, amplo ou de outra instância (nada é listado nem removido)", async () => {
  for (const filters of [[], ["label=agentes.sandbox=1"], ["label=agentes.role=loop-probe"], ["label=agentes.instance=outra"], ["name=^agentes-loop-probe-.*$"], [PROBE, "label=agentes.role=loop"]]) {
    const fake = fakeCall([{ status: 0, stdout: `${ID}\n` }]);
    await assert.rejects(sweepContainers(filters, fake.call, 100, 0, 10), /sem escopo/, JSON.stringify(filters));
    assert.equal(fake.calls.length, 0, "nenhuma chamada ao motor");
  }
});

test("P8: contêiner que aparece DEPOIS de uma leitura vazia (create atrasado) é removido antes de confirmar", async () => {
  const fake = fakeCall([{ status: 0, stdout: "" }, { status: 0, stdout: `${ID}\n` }, { status: 0, stdout: "" }]);
  assert.equal(await sweepContainers([PROBE], fake.call, 2_000, 60, 10), true);
  assert.deepEqual(fake.calls.filter((args) => args[0] === "rm"), [["rm", "--force", ID]]);
});

test("P8: leitura que falha, expira ou traz saída inesperada nunca confirma a ausência", async () => {
  for (const step of [{ status: 1, stdout: "" }, { status: null, stdout: "", timedOut: true }, { status: 0, stdout: "Cannot connect to the Docker daemon" }]) {
    const fake = fakeCall([step]);
    assert.equal(await sweepContainers([PROBE], fake.call, 120, 20, 10), false, JSON.stringify(step));
    assert.equal(fake.calls.some((args) => args[0] === "rm"), false, "nada removido às cegas");
  }
});

test("P8: ausência estável confirma; sem período de quietude basta uma leitura vazia", async () => {
  const stable = fakeCall([{ status: 0, stdout: "" }]);
  assert.equal(await sweepContainers([PROBE], stable.call, 2_000, 30, 10), true);
  assert.ok(stable.calls.length >= 2, "mais de uma leitura antes de confirmar");
  const once = fakeCall([{ status: 0, stdout: "" }]);
  assert.equal(await sweepContainers([PROBE], once.call, 2_000, 0, 10), true);
  assert.equal(once.calls.length, 1);
});
