import assert from "node:assert/strict";
import { test } from "node:test";

import { createCodeAnnouncer } from "../src/execution/announce.ts";

test("revisão da PR #4, P7: o código de aprovação só é escrito num terminal interativo", () => {
  const lines: string[] = [];
  createCodeAnnouncer(true, (line) => lines.push(line))("exec_1", "ABCD2345");
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /ABCD2345/);
  const redirected: string[] = [];
  createCodeAnnouncer(false, (line) => redirected.push(line))("exec_1", "ABCD2345");
  assert.equal(redirected.length, 1, "o aviso existe (a pessoa sabe por que não consegue aprovar)");
  assert.doesNotMatch(redirected[0]!, /ABCD2345/, "nunca o código num log redirecionado");
  assert.match(redirected[0]!, /OMITIDO/);
});
