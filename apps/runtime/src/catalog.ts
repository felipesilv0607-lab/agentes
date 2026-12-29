/**
 * Carrega o catálogo neutro diretamente de `packages/agent-catalog`, sem passar
 * pelos adaptadores do Codex nem pelo catálogo do dashboard.
 *
 * Leitura restrita (V-I10, autorizada em 2026-12-17/18): só lê
 * `packages/agent-catalog/agents.json` e `packages/agent-catalog/instructions/<id>.md`
 * (nome no formato de id do catálogo), sempre abaixo do caminho real do
 * repositório. Não há leitor genérico de caminho. Cada arquivo:
 * - não pode ter link simbólico ou junction em nenhum componente a partir da raiz;
 * - precisa ser arquivo regular com um único vínculo (hardlink recusado);
 * - é lido pelo descritor aberto, que precisa ser o mesmo arquivo (volume + inode)
 *   visto antes da abertura, com nova conferência de links e identidade depois da
 *   leitura (uma troca de diretório por junction durante a leitura é recusada,
 *   salvo várias trocas cronometradas entre chamadas: risco residual registrado
 *   na ADR 0006).
 */

import { closeSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import type { BigIntStats } from "node:fs";
import path from "node:path";

import { buildCatalog } from "../../../packages/agent-catalog/src/catalog.ts";
import type { CatalogAgentWithInstructions } from "../../../packages/agent-catalog/src/catalog.ts";

export const CATALOG_DIR = path.join("packages", "agent-catalog");

const CATALOG_PARTS = ["packages", "agent-catalog"] as const;
const MAX_FILE_BYTES = 1024n * 1024n;
const MAX_INSTRUCTION_FILES = 64;
/** Mesmo formato de id do catálogo (`ID_PATTERN` de packages/agent-catalog), mais `.md`. */
const INSTRUCTION_FILE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.md$/;

const samePath = (a: string, b: string): boolean => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);

function fail(reason: string, parts: readonly string[]): never {
  throw new Error(`catálogo: ${reason}: ${parts.join("/")}`);
}

/** Todo componente abaixo da raiz real existe, não é link nem junction e o caminho real é o esperado. */
function assertNoLinks(realRoot: string, parts: readonly string[], last: "file" | "directory"): string {
  let current = realRoot;
  parts.forEach((part, index) => {
    current = path.join(current, part);
    const stats = lstatSync(current);
    if (stats.isSymbolicLink()) fail("caminho com link simbólico ou junction", parts);
    const expectFile = index === parts.length - 1 && last === "file";
    if (expectFile && !stats.isFile()) fail("não é arquivo regular", parts);
    if (!expectFile && !stats.isDirectory()) fail("componente não é diretório", parts);
  });
  if (!samePath(realpathSync.native(current), current)) fail("caminho com link simbólico ou junction", parts);
  return current;
}

const sameFile = (a: BigIntStats, b: BigIntStats): boolean => a.dev === b.dev && a.ino === b.ino;

function readCatalogFile(realRoot: string, parts: readonly string[]): string {
  const file = assertNoLinks(realRoot, parts, "file");
  const before = lstatSync(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n) fail("não é arquivo regular com um único vínculo", parts);
  if (before.size > MAX_FILE_BYTES) fail("arquivo grande demais", parts);
  const fd = openSync(file, "r");
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || !sameFile(opened, before)) fail("arquivo trocado durante a leitura", parts);
    if (opened.size > MAX_FILE_BYTES) fail("arquivo grande demais", parts);
    const buffer = Buffer.alloc(Number(opened.size) + 1);
    let length = 0;
    for (;;) {
      const read = readSync(fd, buffer, length, buffer.length - length, length);
      if (read === 0) break;
      length += read;
      if (length > Number(opened.size)) fail("arquivo alterado durante a leitura", parts);
    }
    assertNoLinks(realRoot, parts, "file");
    if (!sameFile(lstatSync(file, { bigint: true }), opened)) fail("arquivo trocado durante a leitura", parts);
    return buffer.subarray(0, length).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function listInstructionFiles(realRoot: string): string[] {
  const parts = [...CATALOG_PARTS, "instructions"];
  const dir = assertNoLinks(realRoot, parts, "directory");
  const names = readdirSync(dir).filter((name) => name.endsWith(".md")).sort();
  if (names.length > MAX_INSTRUCTION_FILES) fail("instruções demais", parts);
  for (const name of names) {
    if (!INSTRUCTION_FILE.test(name)) fail("nome de instrução fora do formato de id", [...parts, name]);
  }
  return names;
}

export interface RuntimeCatalog {
  agents: readonly Readonly<CatalogAgentWithInstructions>[];
  ids: readonly string[];
  get(id: string): Readonly<CatalogAgentWithInstructions> | undefined;
}

export function loadRuntimeCatalog(repoRoot: string): RuntimeCatalog {
  const realRoot = realpathSync.native(path.resolve(repoRoot));
  const data: unknown = JSON.parse(readCatalogFile(realRoot, [...CATALOG_PARTS, "agents.json"]));
  const instructions = new Map<string, string>();
  for (const name of listInstructionFiles(realRoot)) {
    instructions.set(name.slice(0, -3), readCatalogFile(realRoot, [...CATALOG_PARTS, "instructions", name]));
  }
  const agents = buildCatalog(data, instructions).map((agent) =>
    Object.freeze({ ...agent, writeScope: Object.freeze([...agent.writeScope]), responsibilities: Object.freeze([...agent.responsibilities]) }),
  );
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  return Object.freeze({
    agents: Object.freeze(agents),
    ids: Object.freeze(agents.map((agent) => agent.id)),
    get: (id: string) => byId.get(id),
  });
}
