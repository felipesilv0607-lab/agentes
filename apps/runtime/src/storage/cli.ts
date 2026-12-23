/**
 * CLI de manutenção do journal (Bloco 7; ADR 0007, proposta). Sempre com o
 * runtime PARADO: o bloqueio exclusivo do banco recusa a abertura em uso.
 *
 *   node src/storage/cli.ts verify  <arquivo.sqlite>
 *   node src/storage/cli.ts backup  <diretório de dados> <arquivo de backup novo>
 *   node src/storage/cli.ts restore <arquivo de backup> <diretório de dados> [--replace]
 *
 * Saída: só códigos, contagens e a cabeça da cadeia; nunca conteúdo de conversas.
 * Caminhos precisam ser absolutos.
 */

import { DEFAULT_REPO_ROOT } from "../config.ts";
import { backupDatabase, JournalError, restoreDatabase, verifyDatabase } from "./journal.ts";

function run(args: readonly string[]): string {
  const [command, first, second, ...rest] = args;
  const absolute = (value: string | undefined): string => {
    if (value === undefined || !/^(?:[A-Za-z]:[\\/]|\/)/.test(value)) throw new JournalError("path-not-absolute");
    return value;
  };
  if (command === "verify" && second === undefined) {
    const result = verifyDatabase(absolute(first));
    return `ok: esquema ${result.schemaVersion}, ${result.rows} linhas, ${result.ops} operações, cabeça ${result.head.hash}`;
  }
  if (command === "backup" && rest.length === 0) {
    const manifest = backupDatabase(absolute(first), absolute(second), { forbiddenRoot: DEFAULT_REPO_ROOT });
    return `ok: backup com ${manifest.headSeq} linhas, sha256 ${manifest.sha256}, cabeça ${manifest.headHash}`;
  }
  if (command === "restore" && (rest.length === 0 || (rest.length === 1 && rest[0] === "--replace"))) {
    const result = restoreDatabase(absolute(first), absolute(second), { replace: rest[0] === "--replace", forbiddenRoot: DEFAULT_REPO_ROOT });
    return `ok: restaurado (${result.manifest.headSeq} linhas)${result.preserved ? "; banco anterior preservado com sufixo .replaced-*" : ""}`;
  }
  throw new JournalError("usage: verify <arquivo> | backup <dados> <destino> | restore <backup> <dados> [--replace]");
}

try {
  console.log(run(process.argv.slice(2)));
} catch (error) {
  console.error(error instanceof JournalError ? error.message : "falha inesperada");
  process.exitCode = 1;
}
