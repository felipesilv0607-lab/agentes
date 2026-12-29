/**
 * Guarda de chamadores de produção (achado F5 da auditoria de 2026-12-19).
 *
 * Sandbox Runner, Approval Service e Workspace Manager estão implementados e
 * testados, mas **bloqueados** até o aceite das ADRs 0005, 0006 e 0004 e da
 * autorização por etapa (Z20). Hoje "sem chamador de produção" era só leitura
 * de código: `ioBoundary.test.ts` analisa todos os arquivos de `src/`, não o
 * grafo alcançável a partir dos pontos de entrada. Este teste falha se algum
 * ponto de entrada de produção (`npm start` → `src/main.ts`; `npm run
 * model:smoke` → `src/models/smoke.ts`) alcançar, por qualquer importação ou
 * reexportação (inclusive só de tipo), um arquivo dos diretórios bloqueados.
 *
 * Quando um chamador for autorizado, esta lista muda no mesmo commit (arquivo de
 * governança: `apps/runtime/test/governance*.test.ts`), o que torna a mudança
 * visível na revisão. `import()` dinâmico e `require` já são proibidos em todo
 * `src/` por `ioBoundary.test.ts`; este teste também os recusa nos arquivos
 * alcançados, para não depender só daquele.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";

import { DEFAULT_REPO_ROOT } from "../src/config.ts";

type TS = typeof import("../../dashboard/node_modules/typescript/lib/typescript.js");
type TsNode = import("../../dashboard/node_modules/typescript/lib/typescript.js").Node;
const ts: TS = createRequire(import.meta.url)(path.join(DEFAULT_REPO_ROOT, "apps/dashboard/node_modules/typescript/lib/typescript.js"));

/** Pontos de entrada de produção (scripts de `apps/runtime/package.json`). */
const ENTRYPOINTS = ["apps/runtime/src/main.ts", "apps/runtime/src/models/smoke.ts", "apps/runtime/src/storage/cli.ts"] as const;

/**
 * Ligações à produção que dependem de aceite humano (ADR 0004/0006, Z20).
 *
 * Atualizado em 2026-12-23 (ADR 0004 rev. 2 ACEITA; autorização por etapa 5B.1–5B.7):
 * Approval Service e Workspace Manager passam a ter chamador de produção (o Execution
 * Coordinator, atrás de `AGENTES_RUNTIME_EXECUTION_ENABLED` e do portão da S20 fechado),
 * assim como o leitor/escritor de tar e os limites. O CLIENTE DOCKER continua bloqueado:
 * Z15 proíbe execução de comandos na v1, então `sandbox/` inteiro segue bloqueado,
 * exceto os dois arquivos puros abaixo.
 */
const BLOCKED_PREFIXES = ["apps/runtime/src/sandbox/"] as const;
const ALLOWED_IN_BLOCKED = new Set(["apps/runtime/src/sandbox/tar.ts", "apps/runtime/src/sandbox/limits.ts"]);

type ReadSource = (repoRelative: string) => string;

/** Especificadores de módulo de um arquivo: importações, reexportações e, para recusar, `import()`/`require`. */
function moduleSpecifiers(fileName: string, text: string): { specifiers: string[]; dynamic: string[] } {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const specifiers: string[] = [];
  const dynamic: string[] = [];
  const visit = (node: TsNode): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(node)) {
      dynamic.push(`import = (linha ${source.getLineAndCharacterOfPosition(node.getStart()).line + 1})`);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) {
        dynamic.push(`${callee.getText(source)}() (linha ${source.getLineAndCharacterOfPosition(node.getStart()).line + 1})`);
      }
    } else if (ts.isImportTypeNode(node)) {
      // `import("x").T` em posição de tipo: aresta só de tipo, conta como dependência.
      const arg = node.argument;
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal)) specifiers.push(arg.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { specifiers, dynamic };
}

/**
 * Percorre o grafo a partir das entradas. Devolve, para cada arquivo alcançado,
 * o caminho (cadeia de importações) pelo qual foi alcançado, e as violações.
 */
function walk(entries: readonly string[], read: ReadSource): { reached: Map<string, string[]>; violations: string[] } {
  const reached = new Map<string, string[]>();
  const violations: string[] = [];
  const queue: Array<{ file: string; chain: string[] }> = entries.map((file) => ({ file, chain: [file] }));
  while (queue.length > 0) {
    const { file, chain } = queue.shift()!;
    if (reached.has(file)) continue;
    reached.set(file, chain);
    // Sem distinção de caixa: no Windows o Node carrega "./Sandbox/x.ts" como "./sandbox/x.ts" (revisão de 2026-12-21).
    if (BLOCKED_PREFIXES.some((prefix) => file.toLowerCase().startsWith(prefix)) && !ALLOWED_IN_BLOCKED.has(file)) {
      violations.push(`${file} alcançado por: ${chain.join(" → ")}`);
      continue;
    }
    const { specifiers, dynamic } = moduleSpecifiers(file, read(file));
    for (const d of dynamic) violations.push(`${file}: carregamento dinâmico proibido: ${d}`);
    for (const spec of specifiers) {
      if (spec.startsWith("node:")) continue;
      if (!/^\.{1,2}\/[A-Za-z0-9_./-]+\.ts$/.test(spec)) {
        violations.push(`${file}: especificador fora do formato relativo seguro ./x.ts (${spec})`);
        continue;
      }
      if (!spec.startsWith("./") && !spec.startsWith("../")) {
        violations.push(`${file}: especificador não relativo e fora de node:* (${spec})`);
        continue;
      }
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));
      if (!target.endsWith(".ts")) {
        violations.push(`${file}: especificador sem extensão .ts (${spec})`);
        continue;
      }
      if (target.startsWith("../") || path.posix.isAbsolute(target)) {
        violations.push(`${file}: especificador sai do repositório (${spec})`);
        continue;
      }
      queue.push({ file: target, chain: [...chain, target] });
    }
  }
  return { reached, violations };
}

const readRepo: ReadSource = (rel) => readFileSync(path.join(DEFAULT_REPO_ROOT, ...rel.split("/")), "utf8");

test("F5: nenhum ponto de entrada de produção alcança o cliente Docker (sandbox/, exceto tar.ts e limits.ts)", () => {
  const { reached, violations } = walk(ENTRYPOINTS, readRepo);
  assert.deepEqual(violations, []);
  // Sanidade: o grafo foi de fato percorrido (servidor HTTP e chat fazem parte dele).
  assert.ok(reached.has("apps/runtime/src/app.ts"), "app.ts deveria ser alcançado por main.ts");
  assert.ok(reached.has("apps/runtime/src/http/server.ts"), "server.ts deveria ser alcançado");
  assert.ok(reached.has("apps/runtime/src/chat/chatService.ts"), "chatService.ts deveria ser alcançado");
  // 5B autorizado: o Coordinator e o Approval Service fazem parte do grafo; o Docker, não.
  assert.ok(reached.has("apps/runtime/src/execution/coordinator.ts"));
  assert.ok(reached.has("apps/runtime/src/approval/approvalService.ts"));
  assert.ok(!reached.has("apps/runtime/src/sandbox/dockerRunner.ts"));
  assert.ok(reached.size >= 20, `grafo pequeno demais (${reached.size} arquivos): o percurso pode ter falhado`);
});

test("F5 (controle negativo): a guarda detecta importação direta, reexportação, só de tipo, transitiva e dinâmica", () => {
  const cases: Array<{ name: string; files: Record<string, string>; expect: RegExp }> = [
    {
      name: "importação direta",
      files: { "apps/runtime/src/main.ts": 'import { runInSandbox } from "./sandbox/dockerRunner.ts";\n' },
      expect: /sandbox\/dockerRunner\.ts alcançado por: apps\/runtime\/src\/main\.ts → /,
    },
    {
      name: "reexportação",
      files: { "apps/runtime/src/main.ts": 'export * from "./sandbox/dockerRunner.ts";\n' },
      expect: /sandbox\/dockerRunner\.ts alcançado/,
    },
    {
      name: "importação só de tipo",
      files: { "apps/runtime/src/main.ts": 'import type { X } from "./sandbox/dockerRunner.ts";\n' },
      expect: /sandbox\/dockerRunner\.ts alcançado/,
    },
    {
      name: "tipo por import()",
      files: { "apps/runtime/src/main.ts": 'let x: import("./sandbox/dockerRunner.ts").Y;\n' },
      expect: /sandbox\/dockerRunner\.ts alcançado/,
    },
    {
      name: "transitiva",
      files: {
        "apps/runtime/src/main.ts": 'import { a } from "./app.ts";\n',
        "apps/runtime/src/app.ts": 'import { b } from "./chat/x.ts";\nexport const a = 1;\n',
        "apps/runtime/src/chat/x.ts": 'import { c } from "../sandbox/dockerRunner.ts";\nexport const b = 1;\n',
      },
      expect: /sandbox\/dockerRunner\.ts alcançado por: apps\/runtime\/src\/main\.ts → apps\/runtime\/src\/app\.ts → apps\/runtime\/src\/chat\/x\.ts → /,
    },
    {
      name: "transitiva através de arquivo permitido (tar.ts → Docker)",
      files: {
        "apps/runtime/src/main.ts": 'import { a } from "./sandbox/tar.ts";\n',
        "apps/runtime/src/sandbox/tar.ts": 'import { b } from "./dockerRunner.ts";\nexport const a = 1;\n',
      },
      expect: /sandbox\/dockerRunner\.ts alcançado por: apps\/runtime\/src\/main\.ts → apps\/runtime\/src\/sandbox\/tar\.ts → /,
    },
    {
      name: "import() dinâmico",
      files: { "apps/runtime/src/main.ts": 'const m = await import("./" + "sandbox/dockerRunner.ts");\n' },
      expect: /carregamento dinâmico proibido/,
    },
    {
      name: "variação de caixa (Windows)",
      files: { "apps/runtime/src/main.ts": 'import { x } from "./Sandbox/dockerRunner.ts";\n' },
      expect: /Sandbox\/dockerRunner\.ts alcançado/,
    },
    {
      name: "especificador com %XX ou consulta",
      files: { "apps/runtime/src/main.ts": 'import { x } from "./%73andbox/tar.ts?x=1";\n' },
      expect: /fora do formato relativo seguro/,
    },
    {
      name: "caminho com ..",
      files: { "apps/runtime/src/main.ts": 'import { a } from "./chat/../sandbox/dockerRunner.ts";\n' },
      expect: /sandbox\/dockerRunner\.ts alcançado/,
    },
  ];
  for (const c of cases) {
    const read: ReadSource = (rel) => c.files[rel] ?? "export {};\n";
    const { violations } = walk(["apps/runtime/src/main.ts"], read);
    assert.ok(violations.some((v) => c.expect.test(v)), `${c.name}: guarda não detectou (${JSON.stringify(violations)})`);
  }
});

test("F5: a lista de pontos de entrada cobre TODOS os scripts de produção do package.json (revisão adversarial A3)", () => {
  const pkg = JSON.parse(readFileSync(path.join(DEFAULT_REPO_ROOT, "apps/runtime/package.json"), "utf8")) as { scripts: Record<string, string> };
  const used = Object.entries(pkg.scripts)
    .filter(([name]) => !name.startsWith("test") && name !== "typecheck")
    .flatMap(([, command]) => command.match(/src\/[\w/]+\.ts/g) ?? [])
    .map((file) => `apps/runtime/${file}`);
  for (const file of used) assert.ok((ENTRYPOINTS as readonly string[]).includes(file), `script de produção fora do F5: ${file}`);
});
