/**
 * Etapa de publicação EXPLÍCITA: copia o resultado do ensaio para a cópia de
 * trabalho local do repositório PÚBLICO DE DADOS (separado do repositório de
 * código). Exige confirmação humana digitada.
 *
 * O Publisher NUNCA executa `git`, nunca faz commit/push e nunca usa
 * credenciais. Depois da cópia, o humano revisa `git diff` no repositório de
 * dados e decide se faz commit e push. Antes de copiar, tudo é revalidado:
 * índice, latest e cada snapshot listado (parser estrito + hash).
 */

import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

import { MAX_PUBLIC_SNAPSHOT_BYTES } from "../../../packages/contracts/src/index.ts";
import { PublisherError, REPO_ROOT } from "./config.ts";
import { machineValues, scanForLeaks } from "./scan.ts";
import { canonicalSnapshot, readIndex, readRegular, sha256, storeSnapshot } from "./store.ts";

export const CONFIRMATION_WORD = "PUBLICAR";

export interface PublishOptions {
  outDir: string;
  targetDir: string;
  catalogIds: readonly string[];
  /** Mostra o resumo e devolve o texto digitado pelo humano. */
  confirm: (summary: string) => Promise<string>;
  protectedValues?: readonly string[];
}

const isInside = (child: string, parent: string): boolean => {
  const relative = path.relative(parent, child);
  // `..dados` é um nome dentro do diretório, não um caminho para fora (revisão S2-03).
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

/** Valida o destino: diretório real, cópia de trabalho Git, fora do repositório de código. */
export function validateTarget(targetDir: string, repoRoot = REPO_ROOT): string {
  if (!existsSync(targetDir)) throw new PublisherError("diretório do repositório de dados não existe");
  const stats = lstatSync(targetDir);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new PublisherError("destino precisa ser diretório real (sem link simbólico ou junction)");
  const real = realpathSync(targetDir);
  const realRepo = realpathSync(repoRoot);
  if (isInside(real, realRepo) || isInside(realRepo, real)) {
    throw new PublisherError("o repositório de dados precisa ficar FORA do repositório de código (dados operacionais não se misturam com o código)");
  }
  if (!existsSync(path.join(real, ".git"))) throw new PublisherError("destino não é uma cópia de trabalho Git (crie/clone o repositório de dados antes)");
  return real;
}

export async function publishToDataRepo(options: PublishOptions): Promise<{ copied: number; skipped: number; latest: string }> {
  const target = validateTarget(options.targetDir);
  const index = readIndex(options.outDir);
  if (!index) throw new PublisherError("nenhum snapshot gerado; rode `npm run snapshot` antes");

  // Revalidação completa do que vai sair (não confia no estado do diretório de ensaio).
  const protectedValues = options.protectedValues ?? [];
  const machineWords = machineValues();
  const files: Array<{ relative: string; text: string }> = [];
  for (const entry of index.entries) {
    const text = readRegular(path.join(options.outDir, ...entry.path.split("/")), MAX_PUBLIC_SNAPSHOT_BYTES);
    if (text === null) throw new PublisherError(`snapshot do histórico ausente: ${entry.path}`);
    if (sha256(text) !== entry.sha256) throw new PublisherError(`hash divergente: ${entry.path}`);
    // Só o DTO validado e reserializado sai; texto fora da forma canônica
    // (chave duplicada, escape \u…) é recusado (revisão RV-B-L1).
    let canonical: string;
    try {
      canonical = canonicalSnapshot(text, options.catalogIds).canonical;
    } catch {
      throw new PublisherError(`snapshot inválido ou fora da forma canônica no histórico: ${entry.path}`);
    }
    // A varredura roda sobre o texto que será gravado (o canônico).
    const leaks = scanForLeaks(canonical, { protectedValues, machineWords });
    if (leaks.length > 0) throw new PublisherError(`varredura recusou ${entry.path}: ${leaks.join(", ")}`);
    files.push({ relative: entry.path, text: canonical });
  }
  const latest = files[0] as { relative: string; text: string };
  const latestText = readRegular(path.join(options.outDir, "latest.json"), MAX_PUBLIC_SNAPSHOT_BYTES);
  if (latestText !== latest.text) throw new PublisherError("latest.json não corresponde à entrada mais recente do índice");

  const unexpected = readdirSync(options.outDir).filter((name) => !["latest.json", "index.json", "snapshots"].includes(name));
  if (unexpected.length > 0) throw new PublisherError(`arquivos inesperados no diretório de ensaio: ${unexpected.join(", ")}`);

  const summary = [
    `Destino (repositório de dados): ${target}`,
    `Snapshot mais recente: ${index.entries[0]?.publishedAt} (${latest.relative})`,
    `Entradas no histórico: ${index.entries.length}`,
    "Os arquivos serão COPIADOS para a cópia de trabalho. Nenhum commit ou push será feito.",
    `Digite ${CONFIRMATION_WORD} para confirmar:`,
  ].join("\n");
  const answer = await options.confirm(summary);
  if (answer.trim() !== CONFIRMATION_WORD) throw new PublisherError("publicação cancelada (confirmação não recebida)");

  // A gravação no destino reaproveita as mesmas regras (temporário + rename, sem links, índice validado).
  const existing = readIndex(target);
  const ordered = [...files].reverse(); // do mais antigo ao mais recente
  let copied = 0;
  for (const file of ordered) {
    if (existing?.entries.some((entry) => entry.path === file.relative && entry.sha256 === sha256(file.text))) continue;
    storeSnapshot(target, file.text, options.catalogIds);
    copied += 1;
  }
  // Conta só o que foi efetivamente gravado (revisão C-06).
  return { copied, skipped: files.length - copied, latest: latest.relative };
}
