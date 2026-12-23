#!/usr/bin/env node
/**
 * Varredura de segredos (CI e local), sem dependências e sem rede (2026-12-23).
 *
 * Uso (na raiz do repositório):
 *   node scripts/secret-scan.mjs            arquivos rastreados pelo Git (árvore atual)
 *   node scripts/secret-scan.mjs --history  também todo o histórico alcançável (git log -p)
 *
 * Saída: só o arquivo (ou commit), a linha e o NOME da regra; o valor encontrado nunca é
 * impresso (o log do CI é público). Código de saída: 0 limpo, 1 achado, 2 erro (falha fechada).
 *
 * Permissões: `scripts/secret-scan.allow.json` lista o SHA-256 EXATO de cada valor fictício
 * usado nos testes dos detectores de vazamento (nunca caminhos nem padrões): uma credencial
 * real no mesmo arquivo continua sendo encontrada. O relatório mostra só os 12 primeiros
 * dígitos da impressão digital, para identificar o achado sem expor o valor.
 *
 * Limites: detector por padrões de formatos conhecidos; não encontra segredo sem formato
 * reconhecível (senha comum, chave genérica). Não substitui a varredura do GitHub.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Formatos de credenciais conhecidos. Nomes estáveis: aparecem no relatório. */
export const RULES = Object.freeze([
  ["private-key", /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/],
  ["aws-access-key-id", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["github-token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/],
  ["github-fine-grained-token", /\bgithub_pat_[A-Za-z0-9_]{60,}\b/],
  ["anthropic-api-key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["openai-api-key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["slack-token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["stripe-live-key", /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}/],
  ["npm-token", /\bnpm_[A-Za-z0-9]{36}\b/],
  ["azure-storage-key", /AccountKey=[A-Za-z0-9+/]{80,}={0,2}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["url-with-password", /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s/@]{6,}@[^\s/]+/i],
]);

export const fingerprint = (value) => createHash("sha256").update(value, "utf8").digest("hex");

/** Procura segredos num texto; devolve [{ line, rule, fingerprint }] sem o valor. */
export function scanText(text, allowed = new Set()) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.length > 20000) continue; // minificados/lock gigantes: não há credencial em linha assim nos nossos arquivos
    for (const [rule, pattern] of RULES) {
      for (const match of line.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
        const print = fingerprint(match[0]);
        if (!allowed.has(print)) findings.push({ line: index + 1, rule, fingerprint: print });
      }
    }
  }
  return findings;
}

function git(args) {
  const result = spawnSync("git", args, { encoding: "buffer", maxBuffer: 1024 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) {
    process.stderr.write(`secret-scan: git ${args[0]} falhou (falha fechada)\n`);
    process.exit(2);
  }
  return result.stdout;
}

function isBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

function loadAllowed() {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(new URL("./secret-scan.allow.json", import.meta.url), "utf8"));
  } catch {
    process.stderr.write("secret-scan: secret-scan.allow.json ausente ou inválido (falha fechada)\n");
    process.exit(2);
  }
  const entries = Array.isArray(parsed?.fixtures) ? parsed.fixtures : null;
  if (entries === null || !entries.every((e) => /^[0-9a-f]{64}$/.test(e?.sha256) && typeof e?.reason === "string")) {
    process.stderr.write("secret-scan: secret-scan.allow.json fora do formato (falha fechada)\n");
    process.exit(2);
  }
  return new Set(entries.map((e) => e.sha256));
}

function main(argv) {
  const findings = [];
  const allowed = loadAllowed();
  const files = git(["ls-files", "-z"]).toString("utf8").split("\0").filter(Boolean);
  for (const file of files) {
    const blob = spawnSync("git", ["show", `:${file}`], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true });
    if (blob.status !== 0 || isBinary(blob.stdout)) continue;
    for (const hit of scanText(blob.stdout.toString("utf8"), allowed)) findings.push(`${file}:${hit.line}: ${hit.rule} [${hit.fingerprint.slice(0, 12)}]`);
  }
  if (argv.includes("--history")) {
    const log = git(["log", "--all", "-p", "--no-color", "--no-ext-diff", "--format=commit %H"]).toString("utf8");
    let commit = "?";
    let line = 0;
    for (const text of log.split("\n")) {
      line += 1;
      if (text.startsWith("commit ")) commit = text.slice(7, 19);
      if (!text.startsWith("+") || text.startsWith("+++")) continue;
      for (const hit of scanText(text.slice(1), allowed)) findings.push(`histórico ${commit} (linha ${line} do log): ${hit.rule} [${hit.fingerprint.slice(0, 12)}]`);
    }
  }
  if (findings.length > 0) {
    process.stderr.write(`secret-scan: ${findings.length} possível(is) segredo(s) (valores omitidos):\n${findings.join("\n")}\n`);
    return 1;
  }
  process.stdout.write(`secret-scan ok: ${files.length} arquivos rastreados${argv.includes("--history") ? " e histórico" : ""}, nenhum formato de credencial conhecido.\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2)));
}
