/**
 * Verificação de segurança do build publicado (`dist/`), executada no CI depois
 * de cada build:
 *
 *   node scripts/check-bundle.mjs [--dist dist] [--mode demo|published] [--data-origin https://…]
 *
 * Falha (saída 1) se:
 * - o bundle contém o caminho do proxy local, o runtime em loopback ou o nome
 *   da variável do token (o modo LOCAL nunca entra em build);
 * - o valor de AGENTES_RUNTIME_TOKEN ou de AGENTES_RUNTIME_WRITE_TOKEN (se definidos no
 *   ambiente) aparece em algum arquivo; o nome do token de escrita ou do flag do chat aparece (A2);
 * - a CSP não existe, contém `unsafe-inline`/`unsafe-eval`, ou o `connect-src`
 *   difere do esperado para o modo ('self' em DEMO; 'self' + origem dos dados em PUBLICADO).
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

function arg(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : fallback;
}

const dist = path.resolve(arg("--dist", "dist"));
const mode = arg("--mode", "demo");
const dataOrigin = arg("--data-origin", "");
const problems = [];

if (mode !== "demo" && mode !== "published") problems.push(`modo inválido: ${mode}`);
if (mode === "published" && !/^https:\/\/[^/]+$/.test(dataOrigin)) problems.push("modo published exige --data-origin https://host");

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}

/**
 * Chat (ADR 0003, seção 10; H6): nenhum build leva rotas de chat, cabeçalhos de escrita nem o
 * orquestrador (o chat DEMO existe só em `npm run dev`). Marcas: rota, cabeçalho de
 * idempotência e a resposta fixa do orquestrador (`packages/orchestrator/src/replies.ts`).
 */
// 5B.7: as rotas de execução também só existem no bundle de `--mode runtime` (desenvolvimento local).
const CHAT_FORBIDDEN = ["/api/conversations", "idempotency-key", "executores bloqueados (A-M3", "/api/executions", "AGENTES_RUNTIME_EXECUTION_ENABLED"];
const FORBIDDEN = ["/runtime-api", "x-agentes-dashboard", "AGENTES_RUNTIME_TOKEN", "AGENTES_RUNTIME_WRITE_TOKEN", "AGENTES_RUNTIME_CHAT_ENABLED", "AGENTES_ANTHROPIC_API_KEY", "AGENTES_OPENAI_API_KEY", ...CHAT_FORBIDDEN];
/** Qualquer endereço de loopback com porta (revisão S-10), não só 127.0.0.1:8787. */
const LOOPBACK_WITH_PORT = /(?:127\.0\.0\.1|localhost|\[::1\]):\d{2,5}/;
const token = process.env.AGENTES_RUNTIME_TOKEN;
const writeToken = process.env.AGENTES_RUNTIME_WRITE_TOKEN;
let textFiles = 0;
for (const file of files(dist)) {
  if (!/\.(html|js|css|json|map|txt|svg)$/i.test(file)) continue;
  textFiles += 1;
  const text = readFileSync(file, "utf8");
  const rel = path.relative(dist, file);
  for (const needle of FORBIDDEN) if (text.includes(needle)) problems.push(`${rel}: contém "${needle}"`);
  const loopback = LOOPBACK_WITH_PORT.exec(text);
  if (loopback) problems.push(`${rel}: contém endereço de loopback (${loopback[0]})`);
  if (token && token.length >= 8 && text.includes(token)) problems.push(`${rel}: contém o valor do token do runtime`);
  if (writeToken && writeToken.length >= 8 && text.includes(writeToken)) problems.push(`${rel}: contém o valor do token de escrita do chat`);
}
if (textFiles === 0) problems.push(`nenhum arquivo de texto em ${dist}`);

const html = readFileSync(path.join(dist, "index.html"), "utf8").replace(/&#39;/g, "'");
const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
if (!csp) {
  problems.push("index.html sem CSP");
} else {
  if (/unsafe-inline|unsafe-eval/.test(csp)) problems.push("CSP contém unsafe-inline ou unsafe-eval");
  if (!csp.includes("script-src 'self';")) problems.push("CSP sem script-src 'self'");
  if (!csp.includes("object-src 'none';")) problems.push("CSP sem object-src 'none'");
  const connect = /connect-src ([^;]+)/.exec(csp)?.[1]?.trim();
  const expected = mode === "published" ? `'self' ${dataOrigin}` : "'self'";
  if (connect !== expected) problems.push(`connect-src inesperado: "${connect}" (esperado "${expected}")`);
  if (/127\.0\.0\.1|localhost|\[::1\]/.test(csp)) problems.push("CSP permite conexão a loopback");
}

if (problems.length > 0) {
  console.error(`check-bundle (${mode}) FALHOU:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`check-bundle (${mode}) ok: ${textFiles} arquivos verificados; connect-src conforme; sem proxy local, loopback ou tokens (leitura e escrita) no bundle.`);
