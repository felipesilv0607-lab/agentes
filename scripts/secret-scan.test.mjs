// Testes da varredura de segredos. Os valores são montados em tempo de execução
// (concatenação), para que nenhum arquivo do repositório contenha um formato real.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { readFileSync } from "node:fs";
import { scanForLeaks } from "../apps/publisher/src/scan.ts";
import { createContentGuard } from "../apps/runtime/src/models/contentGuard.ts";
import { validateChangeset } from "../apps/runtime/src/workspace/changeset.ts";
import { decodeForScan, fingerprint, parseAllowList, parseHistoryAllowList, RULES, scanText } from "./secret-scan.mjs";

const j = (...parts) => parts.join("");

test("revisão da PR #3, A1: private-key nunca entra na lista geral; cabeçalhos RSA/OPENSSH/genérico sempre detectados com a lista real", () => {
  assert.equal(parseAllowList(`${fingerprint(j("-----BEGIN ", "RSA PRIVATE KEY-----"))} private-key valor fictício do teste\n`), null);
  const real = parseAllowList(readFileSync(new URL("./secret-scan-allow.sha256", import.meta.url), "utf8"));
  assert.ok(real !== null, "lista real no formato");
  for (const kind of ["", "RSA ", "EC ", "DSA ", "OPENSSH ", "PGP ", "ENCRYPTED "]) {
    const header = j("-----BEGIN ", kind, "PRIVATE KEY-----");
    assert.deepEqual(scanText(`${header}\nMIIEow`, real).map((hit) => hit.rule), ["private-key"], kind || "genérico");
  }
});

test("auditoria de 2026-12-28: chave privada de qualquer tipo, PGP, SSH2, PuTTY e age; chave pública e certificado não", () => {
  for (const value of [
    j("-----BEGIN ", "ANY PRIVATE KEY-----"),
    j("-----BEGIN ", "X25519 PRIVATE KEY-----"),
    j("-----BEGIN ", "PGP PRIVATE KEY BLOCK-----"),
    j("---- BEGIN ", "SSH2 ENCRYPTED PRIVATE KEY ----"),
    j("PuTTY-User-", "Key-File-3: ssh-ed25519"),
    j("AGE-SECRET-", "KEY-1", "Q7RZ3MXK2WPLN5VDR8KQ2Z"),
  ]) assert.deepEqual(scanText(value).map((hit) => hit.rule), ["private-key"], value.slice(0, 20));
  for (const value of ["-----BEGIN PUBLIC KEY-----", "-----BEGIN CERTIFICATE-----", "-----BEGIN OPENSSH PUBLIC KEY-----"]) assert.deepEqual(scanText(value), [], value);
  // A impressão digital do cabeçalho comum não mudou: as exceções do histórico continuam exatas.
  const header = j("-----BEGIN ", "RSA PRIVATE KEY-----");
  assert.equal(scanText(`x ${header} y`)[0].fingerprint, fingerprint(header));
});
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
  "gitlab-token": j("glpat", "-", "Q7rZ3mXk2WpLn5VdR8kq"),
  "huggingface-token": j("hf", "_", "Q7rZ3mXk2WpLn5VdR8kq2ZxV7mN4pL9s"),
  "slack-webhook": j("https://hooks.slack", ".com/services/", "T0000/B0000/Q7rZ3mXk2WpLn5VdR8kq"),
  "sendgrid-api-key": j("SG", ".", "Q7rZ3mXk2WpLn5Vd", ".", "R8kq2ZxV7mN4pL9sT3wY"),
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
  const allowed = new Map([[fingerprint(fixture), new Set(["github-token"])]]);
  assert.deepEqual(scanText(fixture, allowed), []);
  const hits = scanText(`${fixture} ${real}`, allowed);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].fingerprint, fingerprint(real));
  // A permissão vale só para a regra registrada.
  assert.equal(scanText(fixture, new Map([[fingerprint(fixture), new Set(["jwt"])]])).length, 1);
});

test("revisão cruzada (M1): linha longa, UTF-16, NUL isolado; binário de fato é pulado", () => {
  const key = SAMPLES["aws-access-key-id"];
  const has = (buffer) => { const text = decodeForScan(buffer); return text !== null && scanText(text).some((hit) => hit.rule === "aws-access-key-id"); };
  assert.ok(has(Buffer.from(`${"x".repeat(30000)} ${key}`)), "linha com mais de 20000 caracteres");
  assert.ok(has(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`K=${key}`, "utf16le")])), "UTF-16LE com BOM");
  const be = Buffer.from(`K=${key}`, "utf16le"); be.swap16();
  assert.ok(has(Buffer.concat([Buffer.from([0xfe, 0xff]), be])), "UTF-16BE com BOM");
  assert.ok(has(Buffer.from(`K=${key}`, "utf16le")), "UTF-16LE sem BOM");
  assert.ok(has(Buffer.concat([Buffer.from("a\0b "), Buffer.from(key)])), "NUL antes da chave");
  assert.equal(decodeForScan(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d, 0, 0, 0, 0, 0x49, 0x48, 0, 0])), null, "binário");
});

test("lista de permissões: formato estrito, regra conhecida, sem duplicatas", () => {
  const sha = "a".repeat(64);
  assert.equal(parseAllowList(`# comentário\n${sha} jwt valor fictício do teste X\n`).get(sha)?.has("jwt"), true);
  for (const bad of [`${sha} regra-inexistente motivo longo aqui`, `${sha} jwt curto`, `${sha.slice(1)} jwt motivo longo aqui`, `${sha} jwt motivo longo aqui\n${sha} jwt motivo longo aqui`]) {
    assert.equal(parseAllowList(bad), null, bad);
  }
});

test("CLI num repositório temporário: achado → código 1, sem o valor no log; nomes como 1:x são lidos pelo blob", (t) => {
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
  // Revisão cruzada (M1): `git show :1:x` leria o estágio 1; a leitura pelo id do objeto não.
  if (process.platform !== "win32") {
    git("rm", "-q", "--cached", "config.env");
    writeFileSync(path.join(dir, "1:x.env"), `CHAVE=${secret}\n`);
    git("add", "1:x.env");
    assert.match(run().stderr, /1:x\.env:1: aws-access-key-id/);
  }
});

test("auditoria de 2026-12-28: nome de arquivo da árvore é varrido e nunca é impresso quando é o segredo", (t) => {
  const { dir, git } = historyRepo(t);
  const name = SAMPLES["aws-access-key-id"];
  writeFileSync(path.join(dir, name), `${SAMPLES["github-token"]}\n`);
  git("add", name);
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./secret-scan.mjs", import.meta.url))], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /nome de arquivo \(blob [0-9a-f]{12}\): aws-access-key-id/);
  assert.match(run.stderr, /blob [0-9a-f]{12}:1: github-token/);
  assert.ok(!run.stderr.includes(name), "sem o valor no log");
});

test("auditoria de 2026-12-28: configuração local (textconv, showRoot, refs/replace) não esconde o histórico", (t) => {
  const header = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  for (const label of ["textconv", "showRoot", "replace"]) {
    const { dir, git, history } = historyRepo(t);
    writeFileSync(path.join(dir, "raiz.txt"), `${header}\n`);
    git("add", "raiz.txt");
    assert.equal(git("commit", "-q", "-m", "raiz"), 0);
    git("rm", "-q", "raiz.txt");
    writeFileSync(path.join(dir, "b.txt"), "b\n");
    git("add", "b.txt");
    assert.equal(git("commit", "-q", "-m", "remove"), 0);
    if (label === "textconv") {
      writeFileSync(path.join(dir, ".git", "info", "attributes"), "*.txt diff=oculto\n");
      git("config", "diff.oculto.textconv", "git --version");
    } else if (label === "showRoot") git("config", "log.showRoot", "false");
    else assert.equal(git("replace", "--graft", "HEAD"), 0);
    const run = history();
    assert.equal(run.status, 1, `${label}: ${run.stdout}${run.stderr}`);
  }
});

test("exceções do histórico: presas a commit, impressão digital, regra e máximo; formato estrito", () => {
  const c = "a".repeat(40);
  const h = "b".repeat(64);
  const ok = parseHistoryAllowList(`# x\n${c} ${h} private-key 1 valor fictício removido\n`);
  assert.equal(ok?.get(`${c}:${h}:private-key`), 1);
  for (const bad of [
    `${c.slice(1)} ${h} private-key 1 motivo longo o bastante`, // commit abreviado
    `${c} ${h} regra-inexistente 1 motivo longo o bastante`,
    `${c} ${h} private-key 0 motivo longo o bastante`,
    `${c} ${h} private-key 10 motivo longo o bastante`,
    `${c} ${h} private-key 1 curto`,
    `${c} ${h} private-key 1 motivo longo o bastante\n${c} ${h} private-key 1 motivo longo o bastante`,
  ]) assert.equal(parseHistoryAllowList(bad), null, bad);
  // O arquivo real só contém exceções de commits completos (nada vale para a árvore).
  const real = parseHistoryAllowList(readFileSync(new URL("./secret-scan-history-allow.sha256", import.meta.url), "utf8"));
  // Contagem EXATA (L-1 somou 4 de mensagens do A1): crescer exige mexer aqui, de propósito.
  assert.ok(real !== null && real.size === 8, String(real?.size));
});

test("CLI --history: o mesmo valor fictício em OUTRO commit continua reprovando", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "agentes-secret-scan-h-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./secret-scan.mjs", import.meta.url));
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: dir }).status, 0, args.join(" "));
  git("init", "-q");
  git("config", "user.email", "teste@example.invalid");
  git("config", "user.name", "teste");
  const header = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  writeFileSync(path.join(dir, "a.txt"), `${header}\n`);
  git("add", "a.txt");
  git("commit", "-q", "-m", "x");
  git("rm", "-q", "a.txt");
  git("commit", "-q", "-m", "y");
  assert.equal(spawnSync(process.execPath, [script], { cwd: dir }).status, 0, "árvore limpa");
  const run = spawnSync(process.execPath, [script, "--history"], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /histórico [0-9a-f]{12} .*private-key/);
});

const historyRepo = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "agentes-secret-scan-m-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    return result.status;
  };
  git("init", "-q", "-b", "principal");
  git("config", "user.email", "teste@example.invalid");
  git("config", "user.name", "teste");
  git("config", "commit.gpgsign", "false");
  const script = fileURLToPath(new URL("./secret-scan.mjs", import.meta.url));
  const history = () => spawnSync(process.execPath, [script, "--history"], { cwd: dir, encoding: "utf8" });
  return { dir, git, history };
};

test("revisão da PR #3, B3: chave introduzida SÓ na resolução de um merge é detectada no --history", (t) => {
  const { dir, git, history } = historyRepo(t);
  const header = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  writeFileSync(path.join(dir, "x.txt"), "base\n");
  git("add", "x.txt");
  assert.equal(git("commit", "-q", "-m", "base"), 0);
  git("switch", "-q", "-c", "lado");
  writeFileSync(path.join(dir, "x.txt"), "lado\n");
  assert.equal(git("commit", "-q", "-am", "lado"), 0);
  git("switch", "-q", "principal");
  writeFileSync(path.join(dir, "x.txt"), "principal\n");
  assert.equal(git("commit", "-q", "-am", "principal"), 0);
  assert.notEqual(git("merge", "-q", "lado"), 0, "conflito esperado");
  writeFileSync(path.join(dir, "x.txt"), `${header}\n`);
  git("add", "x.txt");
  assert.equal(git("commit", "-q", "-m", "merge"), 0);
  git("rm", "-q", "x.txt");
  assert.equal(git("commit", "-q", "-m", "remove"), 0);
  const run = history();
  assert.equal(run.status, 1, run.stdout);
  assert.match(run.stderr, /histórico [0-9a-f]{12} .*private-key/);
});

test("revisão da PR #3, B3: linha de conteúdo que começa com \"++\" não é confundida com o cabeçalho +++", (t) => {
  const { dir, git, history } = historyRepo(t);
  writeFileSync(path.join(dir, "y.txt"), `++ ${["-----BEGIN", "PRIVATE", "KEY-----"].join(" ")}\n`);
  git("add", "y.txt");
  assert.equal(git("commit", "-q", "-m", "y"), 0);
  git("rm", "-q", "y.txt");
  assert.equal(git("commit", "-q", "-m", "remove"), 0);
  const run = history();
  assert.equal(run.status, 1, run.stdout);
});

test("revisão da PR #3, B3: merge sem conteúdo novo não gera achado repetido nem falso", (t) => {
  const { dir, git, history } = historyRepo(t);
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  git("add", "a.txt");
  assert.equal(git("commit", "-q", "-m", "a"), 0);
  git("switch", "-q", "-c", "lado");
  writeFileSync(path.join(dir, "b.txt"), "b\n");
  git("add", "b.txt");
  assert.equal(git("commit", "-q", "-m", "b"), 0);
  git("switch", "-q", "principal");
  writeFileSync(path.join(dir, "c.txt"), "c\n");
  git("add", "c.txt");
  assert.equal(git("commit", "-q", "-m", "c"), 0);
  assert.equal(git("merge", "-q", "--no-edit", "lado"), 0);
  const run = history();
  assert.equal(run.status, 0, run.stderr);
});

test("revisão cruzada, L-1: --history vê mensagem de commit, mensagem de tag anotada e nome de arquivo", (t) => {
  const header = ["-----BEGIN", "PRIVATE", "KEY-----"].join(" ");
  const cases = [
    ["mensagem do commit", (dir, git) => { writeFileSync(path.join(dir, "a.txt"), "a\n"); git("add", "a.txt"); assert.equal(git("commit", "-q", "-m", `texto ${header}`), 0); }],
    ["mensagem da tag", (dir, git) => { writeFileSync(path.join(dir, "a.txt"), "a\n"); git("add", "a.txt"); assert.equal(git("commit", "-q", "-m", "a"), 0); assert.equal(git("tag", "-a", "v1", "-m", `texto ${header}`), 0); }],
    ["caminho", (dir, git) => { const name = SAMPLES["aws-access-key-id"]; writeFileSync(path.join(dir, name), "a\n"); git("add", name); assert.equal(git("commit", "-q", "-m", "a"), 0); git("rm", "-q", name); assert.equal(git("commit", "-q", "-m", "remove"), 0); }],
  ];
  for (const [label, build] of cases) {
    const { dir, git, history } = historyRepo(t);
    build(dir, git);
    const run = history();
    assert.equal(run.status, 1, `${label}: ${run.stdout}`);
    assert.ok(run.stderr.includes(label), `${label}: ${run.stderr}`);
    assert.ok(!run.stderr.includes(SAMPLES["aws-access-key-id"]) && !run.stderr.includes("BEGIN"), "sem o valor no log");
  }
});

test("paridade: todo formato desta varredura também é recusado pelo Model Gateway, pelo changeset e pelo Publisher", () => {
  const fill = (size) => "a1B2".repeat(30).slice(0, size);
  const samples = {
    "private-key": [j("-----BEGIN ", "RSA PRIVATE KEY-----")],
    "aws-access-key-id": [j("AK", "IA", "ABCD1234EFGH5678"), j("AS", "IA", "ABCD1234EFGH5678")],
    "github-token": [j("gh", "p_", fill(36))],
    "github-fine-grained-token": [j("github", "_pat_", fill(60))],
    "gitlab-token": [j("gl", "pat-", fill(20))],
    "anthropic-api-key": [j("sk-", "ant-", fill(20))],
    "openai-api-key": [j("sk-", fill(32)), j("sk-", "proj-", fill(32)), j("sk-", "svcacct-", fill(32))],
    "huggingface-token": [j("h", "f_", fill(30))],
    "google-api-key": [j("AI", "za", fill(35))],
    "slack-token": ["a", "b", "p", "o", "s", "r"].map((kind) => j("xo", "x", kind, "-", fill(12))),
    "slack-webhook": [j("https://hooks.slack", ".com/services/", fill(24))],
    "sendgrid-api-key": [j("S", "G.", fill(16), ".", fill(16))],
    "stripe-live-key": [j("sk", "_live_", fill(20)), j("rk", "_live_", fill(20))],
    "npm-token": [j("np", "m_", fill(36))],
    "azure-storage-key": [j("Account", "Key=", fill(80), "==")],
    jwt: [j("ey", "J", fill(10), ".ey", "J", fill(10), ".", fill(10))],
    "url-with-password": [j("postgres://", "usuario:", fill(8), "@banco.local/x")],
  };
  assert.deepEqual(Object.keys(samples).sort(), RULES.map(([name]) => name).sort(), "regra nova exige amostra aqui e nas quatro guardas");
  const guard = createContentGuard();
  // Motor que permite tudo: só o conteúdo pode reprovar o changeset.
  const engine = { evaluate: (_agent, action) => ({ allowed: true, rule: "teste", path: action.path }) };
  const changeset = (text) => validateChangeset({ baseCommit: "0".repeat(40), agentId: "developer", violations: [], changes: [{ path: "docs/a.md", op: "added", beforeSha256: null, afterSha256: null, content: Buffer.from(text) }] }, engine);
  for (const [rule, values] of Object.entries(samples)) {
    for (const value of values) {
      const text = `linha comum\nvalor: ${value} fim`;
      assert.ok(scanText(text).some((hit) => hit.rule === rule), `varredura: ${rule}`);
      assert.notEqual(guard.check(text), null, `Model Gateway: ${rule}`);
      assert.ok(changeset(text).violations.some((item) => item.reason.startsWith("secret:")), `changeset: ${rule}`);
      assert.ok(scanForLeaks(text).length > 0, `Publisher: ${rule}`);
    }
  }
  const plain = "Texto comum: https://example.com/a?b=c e o arquivo docs/a.md";
  assert.equal(guard.check(plain), null);
  assert.equal(changeset(plain).ok, true);
  assert.deepEqual(scanForLeaks(plain), []);
});

test("custo: conteúdo hostil do agente não prende o runtime nas guardas (expressões sem custo quadrático)", () => {
  const engine = { evaluate: (_agent, action) => ({ allowed: true, rule: "teste", path: action.path }) };
  const guard = createContentGuard();
  for (const unit of ["a.", j("-ey", "Jaaaaaaaaaa"), "SG.aaaaaaaaaaaaaaaa ", "a://b"]) {
    const text = unit.repeat(Math.ceil(262144 / unit.length));
    const started = performance.now();
    validateChangeset({ baseCommit: "0", agentId: "developer", violations: [], changes: [{ path: "a", op: "added", beforeSha256: null, afterSha256: null, content: Buffer.from(text) }] }, engine);
    guard.check(text.slice(0, 64_000));
    scanForLeaks(text.slice(0, 64_000));
    // Com custo quadrático, o primeiro caso leva cerca de 30 s; hoje, dezenas de milissegundos.
    assert.ok(performance.now() - started < 5_000, unit);
  }
});
