// Testes da varredura de segredos. Os valores são montados em tempo de execução
// (concatenação), para que nenhum arquivo do repositório contenha um formato real.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fingerprint, RULES, scanText } from "./secret-scan.mjs";

const j = (...parts) => parts.join("");
const SAMPLES = {
  "private-key": j("-----BEGIN ", "PRIVATE KEY-----"),
  "aws-access-key-id": j("AKIA", "Q7RZ3MXK2WPLN5VD"),
  "github-token": j("ghp", "_", "R8kq2ZxV7mN4pL9sT3wY6bC1dF5gH0jK8aE2"),
  "github-fine-grained-token": j("github", "_pat_", "11AB".repeat(16)),
  "anthropic-api-key": j("sk-", "ant-", "api03-Zq8xV2mN7pL4sT9w"),
  "openai-api-key": j("sk-", "proj-", "Q7rZ3mXk2WpLn5VdR8kq2ZxV7mN4pL9s"),
  "google-api-key": j("AIza", "Sy", "Q7rZ3mXk2WpLn5VdR8kq2ZxV7mN4pL9", "sT"),
  "slack-token": j("xox", "b-", "1234567890-abcdefghij"),
  "stripe-live-key": j("sk_", "live_", "Q7rZ3mXk2WpLn5VdR8kq"),
  "npm-token": j("npm_", "Q7rZ3mXk2WpLn5VdR8kq2ZxV7mN4pL9sT3wY"),
  "azure-storage-key": j("AccountKey=", "Q".repeat(86), "=="),
  "jwt": j("eyJ", "hbGciOiJIUzI1NiJ9", ".", "eyJ", "zdWIiOiIxMjM0NTY3ODkwIn0", ".", "SflKxwRJSMeKKF2QT4fwpM"),
  "url-with-password": j("postgres", "://admin:", "s3nh4Forte", "@db.interno:5432/app"),
};

test("cada regra detecta o seu formato, e só nomes de regra (nunca o valor) saem do resultado", () => {
  assert.deepEqual(Object.keys(SAMPLES).sort(), RULES.map(([name]) => name).sort(), "toda regra tem amostra");
  for (const [rule, value] of Object.entries(SAMPLES)) {
    const hits = scanText(`const x = "${value}";`);
    assert.ok(hits.some((hit) => hit.rule === rule), rule);
    assert.ok(!JSON.stringify(hits).includes(value), `${rule}: valor não aparece no resultado`);
  }
});

test("texto comum, tokens de teste do projeto e URLs sem senha não disparam", () => {
  for (const text of [
    "const WRITE_TOKEN = \"teste-token-escrita-ABCDEFGHIJKLMNOPQRSTUVWXYZ012345\";",
    "https://github.com/org/repo/pull/3",
    "git@github.com:org/repo.git",
    "sha256:3f1c0e9a8b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e",
    "AKIA em minúsculas: akiaq7rz3mxk2wpln5vd",
  ]) assert.deepEqual(scanText(text), [], text);
});

test("permissão por impressão digital EXATA: outro valor na mesma linha continua sendo achado", () => {
  const fixture = SAMPLES["github-token"];
  const real = j("ghp", "_", "Z9yX8wV7uT6sR5qP4oN3mL2kJ1iH0gF9eD8c");
  const allowed = new Set([fingerprint(fixture)]);
  assert.deepEqual(scanText(fixture, allowed), []);
  const hits = scanText(`${fixture} ${real}`, allowed);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].fingerprint, fingerprint(real));
});

test("CLI num repositório temporário: achado → código 1, sem o valor no log; limpo → 0", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "agentes-secret-scan-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./secret-scan.mjs", import.meta.url));
  const run = () => spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8" });
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: dir }).status, 0, args.join(" "));
  git("init", "-q");
  writeFileSync(path.join(dir, "limpo.txt"), "nada aqui\n");
  git("add", "limpo.txt");
  assert.equal(run().status, 0);
  const secret = SAMPLES["aws-access-key-id"];
  writeFileSync(path.join(dir, "config.env"), `CHAVE=${secret}\n`);
  git("add", "config.env");
  const found = run();
  assert.equal(found.status, 1);
  assert.match(found.stderr, /config\.env:1: aws-access-key-id \[[0-9a-f]{12}\]/);
  assert.ok(!`${found.stdout}${found.stderr}`.includes(secret), "o valor nunca é impresso");
});
