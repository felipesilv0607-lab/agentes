/**
 * Tool Registry e workspace em memória do Bloco 5B (ADR 0004 rev. 2, aceita em
 * 2026-12-23; A1, Z8, SR-2, SR-3, SR-9 a SR-13).
 *
 * - O workspace é um mapa EM MEMÓRIA criado dos objetos Git do commit-base
 *   (`exportWorkspaceFiles`). Nada é gravado no disco do host: não há caminho, link,
 *   junction nem corrida de TOCTOU a tratar no host (SR-9, V-I10, requisito Z19/Z24).
 * - Lista FECHADA de ferramentas por papel. Argumentos com esquema estrito (chaves
 *   exatas, tamanhos máximos). Toda chamada passa pelo Permission Engine ANTES de agir
 *   (SR-2, I27): leitura e escrita. Com `isolationEnabled: false` (padrão do runtime),
 *   o motor nega toda escrita.
 * - Saída devolvida ao laço truncada e sempre tratada como dado não confiável (SR-3).
 * - Crescimento do workspace limitado em arquivos e bytes (SR-11); caixa conferida
 *   contra os caminhos existentes (SR-9).
 * - `run_command` só aceita um argv IDÊNTICO a um comando do vínculo aprovado; na v1
 *   (Z15) a lista é vazia e a ferramenta nunca é oferecida.
 *
 * Módulo síncrono e sem E/S; as rodadas do sandbox ficam no Coordinator.
 */

import type { ExecutionTool } from "../../../../packages/contracts/src/execution.ts";
import type { PermissionEngine } from "../permissions/engine.ts";
import type { Change } from "../workspace/changeset.ts";
import { sha256Hex } from "../workspace/workspaceManager.ts";
import type { SelectedFile, WorkspaceManifest } from "../workspace/workspaceManager.ts";

/** Máximo de caracteres de saída de uma ferramenta devolvidos ao laço (SR-3). */
export const MAX_TOOL_OUTPUT_CHARS = 16 * 1024;
/** Máximo de caminhos devolvidos por `list_files`. */
export const MAX_LISTED_PATHS = 500;

export interface MemoryWorkspaceLimits {
  readonly maxFiles: number;
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
}

export interface MemoryWorkspace {
  readonly manifest: WorkspaceManifest;
  has(path: string): boolean;
  read(path: string): Buffer | undefined;
  list(): string[];
  /** Lança `ToolRefusal` se a escrita ultrapassa limites ou colide em caixa. */
  write(path: string, data: Buffer): void;
  /** Mudanças em relação ao commit-base (só os arquivos escritos). */
  changes(): Change[];
}

export class ToolRefusal extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "ToolRefusal";
    this.code = code;
  }
}

export function createMemoryWorkspace(files: readonly SelectedFile[], manifest: WorkspaceManifest, limits: MemoryWorkspaceLimits): MemoryWorkspace {
  const contents = new Map<string, Buffer>();
  const folded = new Map<string, string>();
  let total = 0;
  for (const file of files) {
    contents.set(file.path, file.data);
    folded.set(file.path.toLowerCase(), file.path);
    total += file.data.length;
  }
  const base = new Map(manifest.entries.map((entry) => [entry.path, entry.sha256]));
  const written = new Set<string>();
  return Object.freeze({
    manifest,
    has: (path: string) => contents.has(path),
    read: (path: string) => contents.get(path),
    list: () => [...contents.keys()].sort(),
    write(path: string, data: Buffer): void {
      const existing = folded.get(path.toLowerCase());
      // SR-9: um caminho que só difere na caixa de um existente é recusado (Windows/macOS).
      if (existing !== undefined && existing !== path) throw new ToolRefusal("case-collision");
      if (data.length > limits.maxFileBytes) throw new ToolRefusal("file-too-large");
      const previous = contents.get(path);
      const nextTotal = total - (previous?.length ?? 0) + data.length;
      // SR-11: limites também para o crescimento durante o laço.
      if (previous === undefined && contents.size + 1 > limits.maxFiles) throw new ToolRefusal("too-many-files");
      if (nextTotal > limits.maxTotalBytes) throw new ToolRefusal("workspace-too-large");
      contents.set(path, Buffer.from(data));
      folded.set(path.toLowerCase(), path);
      total = nextTotal;
      written.add(path);
    },
    changes(): Change[] {
      const result: Change[] = [];
      for (const path of [...written].sort()) {
        const content = contents.get(path)!;
        const after = sha256Hex(content);
        const before = base.get(path) ?? null;
        if (before === after) continue;
        result.push(Object.freeze({ path, op: before === null ? "added" : "modified", beforeSha256: before, afterSha256: after, content }));
      }
      return result;
    },
  });
}

/**
 * Lista fechada por papel (Z8, S20). Somente leitura: listar e ler. Papéis escritores
 * recebem `write_file` (o motor ainda decide caminho a caminho e nega tudo sem
 * isolamento). `run_command` só com comandos no vínculo (nunca na v1, Z15).
 */
export function toolsForRole(accessMode: string, hasCommands: boolean): ExecutionTool[] {
  const tools: ExecutionTool[] = ["list_files", "read_file"];
  if (accessMode === "workspace-write" || accessMode === "docs-only" || accessMode === "tests-only" || accessMode === "ci-cd-without-publish") tools.push("write_file");
  if (hasCommands) tools.push("run_command");
  return tools.sort();
}

export interface ToolOutcome {
  readonly ok: boolean;
  /** Dado NÃO confiável para o laço (SR-3). Nunca vai para eventos, logs ou status. */
  readonly data: string;
}

const refused = (code: string): ToolOutcome => Object.freeze({ ok: false, data: code });

function truncate(text: string): string {
  return text.length <= MAX_TOOL_OUTPUT_CHARS ? text : `${text.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n[truncado pelo runtime]`;
}

function exactKeys(args: Readonly<Record<string, string>>, required: readonly string[], optional: readonly string[] = []): boolean {
  const keys = Object.keys(args);
  return required.every((key) => keys.includes(key)) && keys.every((key) => required.includes(key) || optional.includes(key));
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export interface FileToolContext {
  readonly agentId: string;
  readonly engine: PermissionEngine;
  readonly workspace: MemoryWorkspace;
  /** Ferramentas do vínculo aprovado (a lista fechada da execução). */
  readonly tools: readonly string[];
}

/**
 * Ferramentas de arquivo (síncronas). `run_command` é tratada pelo Coordinator; aqui
 * ela só é validada contra o vínculo (`commandFromArgs`).
 */
export function runFileTool(context: FileToolContext, tool: string, args: Readonly<Record<string, string>>): ToolOutcome {
  if (!context.tools.includes(tool)) return refused("tool-not-allowed");
  switch (tool) {
    case "list_files": {
      if (!exactKeys(args, [], ["prefix"])) return refused("invalid-arguments");
      const prefix = args.prefix ?? "";
      if (prefix.length > 256) return refused("invalid-arguments");
      // Só os caminhos que o motor deixaria ler (o workspace já foi filtrado; conferência dupla).
      const paths = context.workspace.list().filter((path) => path.startsWith(prefix) && context.engine.evaluate(context.agentId, { kind: "read", path }).allowed);
      const shown = paths.slice(0, MAX_LISTED_PATHS);
      return Object.freeze({ ok: true, data: truncate(shown.join("\n") + (paths.length > shown.length ? `\n[mais ${paths.length - shown.length} caminhos omitidos]` : "")) });
    }
    case "read_file": {
      if (!exactKeys(args, ["path"])) return refused("invalid-arguments");
      const decision = context.engine.evaluate(context.agentId, { kind: "read", path: args.path });
      if (!decision.allowed || decision.path !== args.path) return refused(`denied:${decision.rule}`);
      const data = context.workspace.read(args.path!);
      if (data === undefined) return refused("not-found");
      let text: string;
      try {
        text = utf8.decode(data);
      } catch {
        return refused("binary-refused");
      }
      return Object.freeze({ ok: true, data: truncate(text) });
    }
    case "write_file": {
      if (!exactKeys(args, ["path", "content"])) return refused("invalid-arguments");
      // Sempre o workspace isolado (em memória); nunca o repositório original.
      const decision = context.engine.evaluate(context.agentId, { kind: "write", target: "isolated-workspace", path: args.path });
      if (!decision.allowed || decision.path !== args.path) return refused(`denied:${decision.rule}`);
      try {
        context.workspace.write(args.path!, Buffer.from(args.content!, "utf8"));
      } catch (error) {
        return refused(error instanceof ToolRefusal ? error.code : "write-failed");
      }
      return Object.freeze({ ok: true, data: "written" });
    }
    default:
      return refused("tool-not-allowed");
  }
}

/**
 * `run_command`: o argumento `argv` é um JSON de lista de strings que precisa ser
 * IDÊNTICO a um comando do vínculo aprovado. Devolve o argv ou `null` (recusa).
 */
export function commandFromArgs(args: Readonly<Record<string, string>>, approved: readonly (readonly string[])[]): readonly string[] | null {
  if (!exactKeys(args, ["argv"])) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(args.argv!);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.some((item) => typeof item !== "string")) return null;
  const wanted = JSON.stringify(parsed);
  const match = approved.find((argv) => JSON.stringify(argv) === wanted);
  return match ?? null;
}
