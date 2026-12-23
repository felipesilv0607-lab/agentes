/**
 * I1 (revisão do passo 9): o check-bundle recusa as marcas do chat (rotas, cabeçalho de
 * idempotência e a resposta fixa do orquestrador) em qualquer arquivo do build.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/check-bundle.mjs");

function check(js: string): { status: number | null; out: string } {
  const dist = mkdtempSync(path.join(tmpdir(), "agentes-cb-"));
  try {
    mkdirSync(path.join(dist, "assets"));
    writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>x</title>");
    writeFileSync(path.join(dist, "assets", "index.js"), js);
    const env = { ...process.env };
    delete env.AGENTES_RUNTIME_TOKEN;
    delete env.AGENTES_RUNTIME_WRITE_TOKEN;
    const run = spawnSync(process.execPath, [script, "--dist", dist, "--mode", "demo"], { encoding: "utf8", env });
    return { status: run.status, out: `${run.stdout}${run.stderr}` };
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
}

test("check-bundle: marcas do chat no bundle fazem a verificação falhar", () => {
  const clean = check("console.log('ok')");
  for (const marker of ["/api/conversations", "idempotency-key", "executores bloqueados (A-M3", "/api/executions", "AGENTES_RUNTIME_EXECUTION_ENABLED"]) {
    assert.doesNotMatch(clean.out, new RegExp(`contém "${marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `controle sem ${marker}`);
    const dirty = check(`const x = ${JSON.stringify(`${marker} …`)};`);
    assert.equal(dirty.status, 1, marker);
    assert.ok(dirty.out.includes(`contém "${marker}"`), `${marker}: ${dirty.out}`);
  }
});
