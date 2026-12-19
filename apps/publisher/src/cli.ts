/**
 * CLI do Publisher.
 *
 *   npm run snapshot                       ENSAIO: coleta do runtime local, monta, valida e grava em out/
 *   npm run publish:copy -- --to <dir>     copia o ensaio validado para a cópia de trabalho do
 *                                          repositório de dados, após confirmação digitada
 *
 * Nada é publicado automaticamente. O Publisher não executa `git`, não faz
 * push e não usa credenciais de publicação. Nunca imprime o token.
 */

import { createInterface } from "node:readline/promises";

import { collect } from "./collect.ts";
import { buildPublicSnapshot } from "./build.ts";
import { loadPublisherConfig, PublisherError, REPO_ROOT } from "./config.ts";
import { publishToDataRepo } from "./publish.ts";
import { storeSnapshot } from "./store.ts";

async function snapshotCommand(): Promise<void> {
  const config = loadPublisherConfig(process.env);
  const data = await collect(config);
  const built = buildPublicSnapshot(data, { now: new Date(), protectedValues: [config.token, REPO_ROOT, config.outDir] });
  const result = storeSnapshot(config.outDir, built.serialized, data.catalogIds);
  const s = built.snapshot;
  console.log(
    [
      "Snapshot gerado em modo de ensaio (nada foi publicado).",
      `  diretório: ${config.outDir}`,
      `  arquivo:   ${result.snapshotPath}  (sha256 ${result.sha256.slice(0, 16)}…)`,
      `  publishedAt: ${s.publishedAt} | runtime ${s.runtime.version} | uptime ${s.runtime.uptimeBand}`,
      `  agentes: ${s.agents.length} | eventos: ${s.events.total} | histórico: ${result.index.entries.length} entrada(s)`,
      "Inspecione latest.json antes de qualquer publicação.",
    ].join("\n"),
  );
}

async function publishCommand(args: string[]): Promise<void> {
  const flag = args.indexOf("--to");
  const targetDir = flag >= 0 ? args[flag + 1] : undefined;
  if (!targetDir) throw new PublisherError("uso: npm run publish:copy -- --to <cópia de trabalho do repositório de dados>");
  if (!process.stdin.isTTY) throw new PublisherError("a publicação exige terminal interativo para a confirmação humana");
  const config = loadPublisherConfig(process.env);
  // Os ids do catálogo vêm do runtime em execução (mesma fonte do snapshot).
  const data = await collect(config);
  const result = await publishToDataRepo({
    outDir: config.outDir,
    targetDir,
    catalogIds: data.catalogIds,
    protectedValues: [config.token, REPO_ROOT, config.outDir],
    confirm: async (summary) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(`${summary} `);
      } finally {
        rl.close();
      }
    },
  });
  console.log(
    [
      `Gravados ${result.copied} snapshot(s); ${result.skipped} já existiam com o mesmo conteúdo; mais recente: ${result.latest}.`,
      "Nada foi enviado. No repositório de dados, revise e publique manualmente:",
      "  git status && git diff",
      "  git add latest.json index.json snapshots && git commit -m \"data: snapshot\" && git push",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const [command = "snapshot", ...rest] = process.argv.slice(2);
  try {
    if (command === "snapshot") await snapshotCommand();
    else if (command === "publish") await publishCommand(rest);
    else throw new PublisherError(`comando desconhecido: ${command} (use snapshot ou publish)`);
  } catch (error) {
    console.error(error instanceof PublisherError ? `falha (nada foi publicado): ${error.message}` : "falha inesperada (nada foi publicado)");
    process.exitCode = 1;
  }
}

await main();
