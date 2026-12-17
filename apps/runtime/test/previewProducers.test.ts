/**
 * V22 (ADR 0003, seções 8 e 13.5): teste estático das importações e dos produtores da prévia de
 * permissão. A prévia (`permissionPreview`, `PREVIEW_BLOCKED_BY`) só aparece no contrato, no
 * produtor autorizado do runtime (`chatService.ts`, que materializa o plano) e no dashboard
 * (cartão do plano e chat DEMO). Nenhum outro módulo — em especial Permission Engine,
 * Task Manager, rotas HTTP, Publisher e orquestrador — a lê ou produz, para que ela nunca seja
 * usada como autorização.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ALLOWED = new Set([
  "packages/contracts/src/chat.ts",
  "apps/runtime/src/chat/chatService.ts",
  "apps/dashboard/src/features/chat/PlanCard.tsx",
  "apps/dashboard/src/services/chat/DemoChatProvider.ts",
]);
const PATTERN = /permissionPreview|PREVIEW_BLOCKED_BY|previewOnly/;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(full));
    else if (/\.(ts|tsx|mts|mjs|js)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("V22: só os produtores autorizados referenciam a prévia de permissão", () => {
  const roots = ["apps/runtime/src", "apps/publisher/src", "apps/dashboard/src", "packages/contracts/src", "packages/orchestrator/src", "packages/agent-catalog"];
  const offenders: string[] = [];
  let scanned = 0;
  for (const root of roots) {
    for (const file of sources(path.join(repo, root))) {
      scanned += 1;
      const rel = path.relative(repo, file).split(path.sep).join("/");
      if (PATTERN.test(readFileSync(file, "utf8")) && !ALLOWED.has(rel)) offenders.push(rel);
    }
  }
  assert.ok(scanned > 50, `arquivos varridos: ${scanned}`);
  assert.deepEqual(offenders, []);
});

test("V22: a Permission Engine e o Task Manager não importam o contrato de chat nem o orquestrador", () => {
  for (const dir of ["apps/runtime/src/permissions", "apps/runtime/src/tasks"]) {
    for (const file of sources(path.join(repo, dir))) {
      const text = readFileSync(file, "utf8");
      assert.doesNotMatch(text, /permissionPreview|previewOnly|packages\/orchestrator/, path.relative(repo, file));
    }
  }
});
