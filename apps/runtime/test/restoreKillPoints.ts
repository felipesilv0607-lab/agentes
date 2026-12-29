/** PD-20: mata um processo real de restauração em cada operação de arquivo (não é queda de energia: o sistema continua de pé). */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { DEFAULT_REPO_ROOT } from "../src/config.ts";
import { verifyDatabase } from "../src/storage/journal.ts";
import type { JournalError } from "../src/storage/journal.ts";
import { db, headOf, names, preserved, recovers, replacedHeads, scene, tempDir } from "./restoreHelpers.ts";
import type { Scene } from "./restoreHelpers.ts";

/**
 * Processo real que restaura e morre (SIGKILL) antes ou depois da N-ésima operação de `node:fs`. `at` = 0: só conta.
 * Operação que falha também é um ponto: abrir o marcador ausente lança ENOENT (CodeQL 14).
 */
function restoreKilledAt(s: Scene, at: number, when: "before" | "after"): Promise<string> {
  const url = pathToFileURL(path.join(DEFAULT_REPO_ROOT, "apps/runtime/src/storage/journal.ts")).href;
  const script = `import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const m = await import(${JSON.stringify(url)}); const say = fs.writeSync; let n = 0;
    const die = (name) => { say(1, name); process.kill(process.pid, "SIGKILL"); for (;;); };
    for (const name of ["openSync", "writeFileSync", "fsyncSync", "closeSync", "renameSync", "rmSync", "unlinkSync"]) {
      const real = fs[name];
      fs[name] = (...a) => { const hit = (n += 1) === ${at}; if (hit && ${when === "before"}) die(name); try { return real(...a); } finally { if (hit) die(name); } };
    }
    syncBuiltinESMExports(); m.restoreDatabase(process.argv[1], process.argv[2], { replace: true }); say(1, String(n));`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, s.backup, s.data], { stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
  return new Promise((resolve) => child.once("close", () => resolve(said)));
}

export function killEverywhere(replace: boolean): void {
  test(`PD-20: processo morto antes e depois de CADA operação de arquivo (${replace ? "com" : "sem"} banco anterior)`, async (t) => {
    const make = (): Scene => (replace ? scene() : { ...scene(), data: tempDir() });
    const total = Number(await restoreKilledAt(make(), 0, "before"));
    assert.ok(total >= 15, `operações contadas: ${total}`);
    const points = Array.from({ length: total }, (_, index) => index + 1).flatMap((at) => [[at, "before"], [at, "after"]] as const);
    const outcomes: Record<string, number> = {};
    const check = async ([at, when]: readonly [number, "before" | "after"]): Promise<void> => {
      const s = make();
      const where = `${when} ${at} (${await restoreKilledAt(s, at, when)})`;
      assert.match(where, /Sync\)$/, `${where}: morreu no ponto escolhido`);
      const started = names(s.data).some((name) => name.startsWith(".restore-")) || preserved(s.data).length > 0;
      let outcome: string;
      if (!replace && !started && !existsSync(db(s.data))) outcome = "nada começou";
      else {
        try {
          const head = headOf(s.data);
          outcome = head.hash === s.restored.hash ? "restaurado" : head.hash === s.current.hash && replace ? "anterior" : "ERRADO";
        } catch (error) {
          outcome = (error as JournalError).code;
        }
        assert.ok(["restaurado", "anterior", "restore-interrupted"].includes(outcome), `${where}: ${outcome}`);
      }
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      if (replace) {
        const kept = [...(existsSync(db(s.data)) ? [verifyDatabase(db(s.data)).head] : []), ...replacedHeads(s.data)];
        assert.ok(kept.some((head) => head.hash === s.current.hash), `${where}: o banco anterior existe`);
      }
      recovers(s);
    };
    const queue = [...points];
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) await check(next);
    }));
    t.diagnostic(`${points.length} pontos: ${JSON.stringify(outcomes)}`);
    assert.ok((outcomes["restore-interrupted"] ?? 0) > 0 && (outcomes.restaurado ?? 0) > 0, "os dois lados da troca foram atingidos");
  });
}
