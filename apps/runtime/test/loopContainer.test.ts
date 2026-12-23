/**
 * Lançador em contêiner (sem Docker): constantes que precisam acompanhar o contrato.
 * O comportamento real é provado em `loopContainer.docker.ts` (`npm run test:sandbox`).
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_EXECUTION_BUDGET } from "../../../packages/contracts/src/execution.ts";
import { LOOP_CONTAINER_LIFETIME_SECONDS } from "../src/sandbox/loopContainer.ts";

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
