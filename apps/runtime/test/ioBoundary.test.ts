/**
 * Fronteira de E/S do runtime (teste estático; ADR 0005, G-05).
 *
 * Objetivo: nenhum caminho novo de leitura de arquivos, processos, rede ou
 * execução de código aparece no processo do runtime sem que este arquivo mude
 * no mesmo commit (o que o torna visível na revisão). Hoje nenhum executor
 * existe e o Permission Engine não é barreira comprovada; este teste não
 * substitui o teste dinâmico I27 da ADR 0004.
 *
 * Como funciona (análise com o compilador do TypeScript, não por texto):
 * 1. Grafo de importações a partir de TODOS os arquivos de `apps/runtime/src`,
 *    seguindo importações relativas; todo arquivo alcançado precisa estar numa
 *    raiz permitida, ter extensão `.ts` e caminho real igual ao resolvido (sem
 *    link/junction); o especificador só aceita [A-Za-z0-9_.-] por segmento (sem
 *    %XX, #, ?), para que a guarda e o Node resolvam o mesmo arquivo;
 *    `import = require` e `/// <reference>` são proibidos. Dentro das raízes só
 *    existem arquivos `.ts` (um package.json mudaria o formato para CommonJS, não
 *    estrito); todo arquivo precisa ser ESM; `@ts-ignore`/`@ts-expect-error`/
 *    `@ts-nocheck` são proibidos.
 * 2. Módulos do Node: lista FECHADA de símbolos por arquivo; proibidos
 *    importação de namespace (`* as`), padrão (exceto `node:path`), de efeito
 *    colateral e reexportação; importações de tipo conferidas pela AST.
 * 3. Globais: todo identificador em posição de valor com alguma declaração fora
 *    do projeto precisa estar numa lista EXATA de globais puros; `fetch`,
 *    `console` e `globalThis` só nos arquivos indicados. Declarações ambiente
 *    (`declare`, `namespace`) são proibidas; `extends <expr>` e `f<T>` contam
 *    como valor. Globais permitidos só em `new`, chamada, `extends`, `instanceof`
 *    ou membro estático de lista exata (sem escrita); valor solto só `undefined`
 *    e `Number` como argumento; `globalThis` só como `(globalThis as ...).URL`.
 *    Valor que referencia importação só de tipo falha (o tipo some e o global
 *    real aparece). Vínculos importados de `node:*` só como chamada (lista exata
 *    de exceções puras), para não serem repassados a outro arquivo.
 * 4. `process` e `Object`: só acesso por ponto às propriedades listadas
 *    (`process.stderr` só em `.write(...)`; `process.once` só como instrução,
 *    com ouvinte arrow, porque devolve `process`); sem acesso computado nem repasse.
 * 5. Proibidos: `import()`, o nome `constructor` em acesso, desestruturação ou
 *    chave, o nome `__proto__`, `import.meta` além de `url`.
 *
 * Limites (ADR 0005, G-05): chave calculada (`obj["con" + "structor"]`) não é
 * detectável estaticamente em geral; objetos de E/S injetados não são
 * rastreados. É detector de mudanças acidentais e de contornos conhecidos, não
 * barreira contra código hostil.
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DEFAULT_REPO_ROOT } from "../src/config.ts";

type TS = typeof import("../../dashboard/node_modules/typescript/lib/typescript.js");
type TsNode = import("../../dashboard/node_modules/typescript/lib/typescript.js").Node;
type TsIdentifier = import("../../dashboard/node_modules/typescript/lib/typescript.js").Identifier;
const ts: TS = createRequire(import.meta.url)(path.join(DEFAULT_REPO_ROOT, "apps/dashboard/node_modules/typescript/lib/typescript.js"));

const ROOT = DEFAULT_REPO_ROOT;
const ALLOWED_ROOTS = ["apps/runtime/src/", "packages/contracts/src/", "packages/orchestrator/src/", "packages/agent-catalog/src/"];

/** Símbolos importados de módulos do Node, por arquivo. `type X` = importação só de tipo; `default:x` = importação padrão. Conjunto exato. */
const ALLOWED_NODE_IMPORTS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = Object.freeze({
  "apps/runtime/src/app.ts": { "node:events": ["once"], "node:net": ["type AddressInfo"] },
  // Catálogo (V-I10): leitura só de agents.json e instructions/<id>.md, por descritor, com conferência de links e identidade.
  "apps/runtime/src/catalog.ts": {
    "node:fs": ["closeSync", "fstatSync", "lstatSync", "openSync", "readSync", "readdirSync", "realpathSync", "type BigIntStats"],
    "node:path": ["default:path"],
  },
  "apps/runtime/src/chat/chatRoutes.ts": { "node:http": ["type IncomingMessage"] },
  "apps/runtime/src/chat/chatService.ts": { "node:crypto": ["randomUUID"] },
  "apps/runtime/src/chat/cursor.ts": { "node:crypto": ["createHmac", "randomBytes", "timingSafeEqual"] },
  "apps/runtime/src/chat/idempotency.ts": { "node:crypto": ["createHash"] },
  "apps/runtime/src/config.ts": { "node:path": ["default:path"], "node:url": ["fileURLToPath"] },
  "apps/runtime/src/http/server.ts": {
    "node:crypto": ["createHash", "timingSafeEqual"],
    "node:http": ["createServer", "type IncomingMessage", "type Server", "type ServerResponse"],
    "node:net": ["type AddressInfo"],
  },
  // Execution Coordinator (ADR 0004 rev. 2 aceita, 5B.2/5B.3): hash do vínculo, código de uso
  // único do terminal (Z22) por bytes aleatórios e comparação em tempo constante; id da execução.
  "apps/runtime/src/execution/coordinator.ts": { "node:crypto": ["createHash", "randomInt", "randomUUID", "timingSafeEqual"] },
  // Processo filho do laço (Z19, 5B.4): binário do Node por argumentos fixos, sem shell, cwd temporário.
  // Rotas de execução (5B.7): síncronas; só o tipo da requisição.
  "apps/runtime/src/execution/executionRoutes.ts": { "node:http": ["type IncomingMessage"] },
  "apps/runtime/src/execution/loopProcess.ts": { "node:child_process": ["spawn", "type ChildProcess"] },
  // P7 (revisão da PR #4): o código de aprovação só é escrito num terminal interativo.
  "apps/runtime/src/main.ts": { "node:tty": ["isatty"] },
  // Approval Service (ADR 0004, S1): hash canônico dos parâmetros e identificador aleatório da aprovação.
  "apps/runtime/src/approval/approvalService.ts": { "node:crypto": ["createHash", "randomUUID"] },
  // Sandbox Runner: cliente Docker por argumentos fixos, sem shell; desligado por padrão e sem chamador de produção.
  // Adendo 4: lançador do laço em contêiner (NÃO montado pela produção; F5). Preparo opaco com cópias dos módulos.
  "apps/runtime/src/sandbox/loopContainer.ts": { "node:child_process": ["spawn"], "node:crypto": ["randomUUID"], "node:fs": ["chmodSync", "closeSync", "fstatSync", "lstatSync", "mkdirSync", "mkdtempSync", "openSync", "readdirSync", "readFileSync", "readlinkSync", "realpathSync", "rmSync", "writeFileSync"], "node:os": ["tmpdir"], "node:path": ["default:path"], "node:url": ["fileURLToPath"] },
  "apps/runtime/src/sandbox/dockerRunner.ts": { "node:child_process": ["spawn"], "node:crypto": ["randomUUID"], "node:fs": ["statSync"], "node:fs/promises": ["mkdtemp"], "node:os": ["tmpdir"], "node:path": ["default:path"] },
  // Workspace Manager (ADR 0005, P4): leitura da árvore Git do commit-base por argumentos fixos, sem shell.
  // Bloco 7 (ADR 0007, proposta): journal SQLite no diretório de dados (fora do repositório),
  // backup/restauração sem sobrescrever (wx, COPYFILE_EXCL, renomeação). Só apaga o que criou: a
  // pasta de preparo do backup e, em falha, o arquivo final que ele mesmo reservou (CodeQL 5).
  "apps/runtime/src/storage/journal.ts": {
    "node:crypto": ["createHash", "randomBytes"],
    "node:fs": [
      "chmodSync", "closeSync", "copyFileSync", "existsSync", "fstatSync", "fsyncSync", "ftruncateSync", "lstatSync", "mkdirSync", "mkdtempSync",
      "openSync", "readdirSync", "readFileSync", "readSync", "realpathSync", "renameSync", "rmSync", "rmdirSync", "unlinkSync", "writeFileSync",
    ],
    "node:path": ["default:path"],
    "node:sqlite": ["DatabaseSync"],
    "node:url": ["pathToFileURL"],
  },
  // Sobras de backup/restauração interrompidos: apaga nome por nome, sem recursão, só a pedido (CLI).
  "apps/runtime/src/storage/leftovers.ts": { "node:fs": ["lstatSync", "readdirSync", "realpathSync", "rmdirSync", "unlinkSync"], "node:path": ["default:path"] },
  "apps/runtime/src/workspace/gitTree.ts": { "node:child_process": ["spawnSync"], "node:fs": ["statSync"], "node:path": ["default:path"] },
  // Exportação para diretório novo fora do repositório (criação com wx; remoção sem seguir links).
  "apps/runtime/src/workspace/workspaceManager.ts": {
    "node:crypto": ["createHash"],
    "node:fs": ["lstatSync", "mkdirSync", "mkdtempSync", "readdirSync", "realpathSync", "rmdirSync", "unlinkSync", "writeFileSync"],
    "node:path": ["default:path"],
  },
});

/** Importação padrão permitida só destes módulos (sem E/S). */
const DEFAULT_IMPORT_OK = new Set(["node:path"]);

/** Globais puros (sem E/S) que o código pode referenciar. Conjunto exato: um global novo exige revisão. */
const ALLOWED_GLOBALS = new Set([
  "AbortSignal", "Array", "Buffer", "Date", "Error", "JSON", "Map", "Math", "Number", "Promise", "RangeError", "RegExp", "Set", "String",
  "Symbol", "TextDecoder", "URL", "WeakMap", "clearInterval", "setInterval", "structuredClone", "undefined",
]);

/** Globais com E/S ou acesso amplo, permitidos só nestes arquivos. */
const FILE_GLOBALS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // Approval Service: validade medida no relógio monotônico (revisão cruzada B2, 2026-12-23).
  "apps/runtime/src/approval/approvalService.ts": ["performance"],
  // Execution Coordinator: orçamento no relógio monotônico, prazo de aprovação e tempo total (Z23).
  "apps/runtime/src/execution/coordinator.ts": ["performance", "setTimeout", "clearTimeout", "AbortController"],
  // Model Gateway: desativado por padrão e sem chamador; único uso do fetch global.
  "apps/runtime/src/models/gateway.ts": ["fetch"],
  // Contratos (governança): obtém o construtor URL sem depender de tipos do DOM; só `(globalThis as ...).URL` (conferido).
  "packages/contracts/src/events.ts": ["globalThis"],
  // Pontos de entrada de linha de comando: mensagens no terminal.
  "apps/runtime/src/main.ts": ["console"],
  "apps/runtime/src/models/smoke.ts": ["console"],
  "apps/runtime/src/storage/cli.ts": ["console"],
  // Sandbox Runner (desligado por padrão, sem chamador de produção): limite rígido de tempo no host.
  "apps/runtime/src/sandbox/dockerRunner.ts": ["clearTimeout", "setTimeout"],
  "apps/runtime/src/sandbox/loopContainer.ts": ["setTimeout"],
  // Adendo 4 §4: prazo de esvaziamento depois do `exit` (corrida close/exit).
  "apps/runtime/src/execution/loopProcess.ts": ["clearTimeout", "setTimeout"],
});

/** `Object` só por acesso a estas propriedades (sem getPrototypeOf, getOwnPropertyDescriptor(s), setPrototypeOf). */
const ALLOWED_OBJECT_PROPS = new Set(["assign", "defineProperty", "entries", "freeze", "fromEntries", "hasOwn", "is", "isFrozen", "keys", "values"]);

/** Membros estáticos de globais permitidos (lista exata; sem escrita). Ex.: `Error.prepareStackTrace` fica fora. */
const ALLOWED_STATIC_MEMBERS = new Set([
  "AbortSignal.any", "AbortSignal.timeout", "Array.isArray", "Buffer.alloc", "Buffer.byteLength", "Buffer.concat", "Buffer.from", "Date.now",
  "Date.parse", "JSON.parse", "JSON.stringify", "Math.ceil", "Math.floor", "Math.max", "Math.min", "Math.trunc", "Number.NaN",
  "Number.isInteger", "Number.isNaN", "Number.isSafeInteger", "Symbol.for",
]);

// Valor solto de global permitido: só `undefined` e `Number` como argumento (`.map(Number)`); os demais só em `new`, chamada, `extends`, `instanceof` ou membro listado.

/** Vínculos de `node:*` que podem ser repassados como valor (funções puras, sem E/S), por arquivo; os demais só como chamada. */
const NODE_BINDING_VALUE_OK = new Set(["apps/runtime/src/chat/chatService.ts#randomUUID"]);

/** Especificador relativo aceito: segmentos com [A-Za-z0-9_.-], terminando em .ts (sem %, #, ?, barra invertida, espaço). */
const RELATIVE_SPEC = /^\.\.?\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.ts$/;

/** Propriedades de `process` permitidas (acesso por ponto; `once` e `stderr` com forma restrita). */
const ALLOWED_PROCESS_PROPS = new Set(["argv", "env", "exitCode", "once", "platform", "stderr"]);

const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join("/");

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`link em ${rel(full)}`);
    if (entry.isDirectory()) out.push(...listSources(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
    else throw new Error(`arquivo inesperado em apps/runtime/src: ${rel(full)}`);
  }
  return out;
}

interface Analysis {
  files: string[];
  nodeImports: Record<string, Record<string, string[]>>;
  violations: string[];
  /** Globais usados: `nome` (lista geral), `arquivo#nome` (por arquivo) e `process.prop`. */
  used: string[];
}

function analyze(entryFiles: string[], root = ROOT): Analysis {
  const violations: string[] = [];
  const used = new Set<string>();
  const nodeImports: Record<string, Record<string, string[]>> = {};
  // 1. Grafo de importações (sintático), com raízes fechadas.
  const queue = entryFiles.map((file) => path.resolve(file));
  const seen = new Set<string>();
  while (queue.length > 0) {
    const file = queue.shift() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const relFile = path.relative(root, file).split(path.sep).join("/");
    if (!file.endsWith(".ts") || file.endsWith(".d.ts")) violations.push(`${relFile}: extensão não permitida (só .ts)`);
    if (existsSync(file) && realpathSync.native(file) !== file) violations.push(`${relFile}: caminho passa por link, junction ou nome alternativo`);
    if (!ALLOWED_ROOTS.some((prefix) => relFile.startsWith(prefix))) violations.push(`${relFile}: fora das raízes permitidas`);
    const source = ts.createSourceFile(file, ts.sys.readFile(file) ?? "", ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    if (source.referencedFiles.length > 0 || source.typeReferenceDirectives.length > 0 || source.libReferenceDirectives.length > 0) violations.push(`${relFile}: diretiva /// <reference>`);
    for (const statement of source.statements) {
      if (ts.isImportEqualsDeclaration(statement)) violations.push(`${relFile}: import = require/namespace`);
      if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        const spec = statement.moduleSpecifier.text;
        if (spec.startsWith(".")) {
          const target = path.resolve(path.dirname(file), spec);
          // O Node resolve especificadores como URL (%XX, #, ?); a guarda, como caminho. Só caracteres em que os dois coincidem.
          if (!RELATIVE_SPEC.test(spec) || fileURLToPath(new URL(spec, pathToFileURL(file))) !== target) {
            violations.push(`${relFile}: especificador relativo fora do formato seguro (${spec})`);
            continue;
          }
          if (!existsSync(target)) violations.push(`${relFile}: importação não resolvida ${spec}`);
          else queue.push(target);
          continue;
        }
        if (!spec.startsWith("node:")) {
          violations.push(`${relFile}: importação não relativa fora de node: (${spec})`);
          continue;
        }
        if (ts.isExportDeclaration(statement)) {
          violations.push(`${relFile}: reexportação de ${spec}`);
          continue;
        }
        const clause = statement.importClause;
        const list = ((nodeImports[relFile] ??= {})[spec] ??= []);
        if (!clause) {
          violations.push(`${relFile}: importação de efeito colateral de ${spec}`);
          continue;
        }
        if (clause.name) list.push(`${clause.isTypeOnly ? "type " : ""}default:${clause.name.text}`);
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) violations.push(`${relFile}: importação de namespace de ${spec}`);
        if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) list.push(`${clause.isTypeOnly || element.isTypeOnly ? "type " : ""}${(element.propertyName ?? element.name).text}`);
        }
        if (clause.name && !clause.isTypeOnly && !DEFAULT_IMPORT_OK.has(spec)) violations.push(`${relFile}: importação padrão de ${spec}`);
      }
    }
  }
  for (const [file, byModule] of Object.entries(nodeImports)) {
    for (const [spec, list] of Object.entries(byModule)) {
      list.sort();
      const allowed = ALLOWED_NODE_IMPORTS[file]?.[spec] ?? [];
      for (const symbol of list) if (!allowed.includes(symbol)) violations.push(`${file}: símbolo não permitido ${spec} ${symbol}`);
    }
  }

  // 2. Referências a globais, `process`, `import()`, `.constructor`, `import.meta` (com type checker).
  const files = [...seen].sort();
  const program = ts.createProgram(files, {
    allowImportingTsExtensions: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    types: ["node"],
    typeRoots: [path.join(ROOT, "apps/runtime/node_modules/@types")],
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  checkerRef.current = checker;
  for (const prefix of ALLOWED_ROOTS) {
    const dirPath = path.join(root, prefix);
    if (!existsSync(dirPath)) continue;
    for (const entry of readdirSync(dirPath, { recursive: true, withFileTypes: true })) {
      const full = path.join(entry.parentPath, entry.name);
      const relEntry = path.relative(root, full).split(path.sep).join("/");
      if (entry.isSymbolicLink()) violations.push(`${relEntry}: link dentro de raiz analisada`);
      else if (entry.isFile() && (!entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts"))) violations.push(`${relEntry}: arquivo não .ts dentro de raiz analisada (package.json muda o formato do módulo)`);
    }
  }
  const isProjectFile = (fileName: string): boolean => seen.has(path.resolve(fileName));
  for (const file of files) {
    const relFile = path.relative(root, file).split(path.sep).join("/");
    const source = program.getSourceFile(file);
    if (!source) {
      violations.push(`${relFile}: não carregado pelo compilador`);
      continue;
    }
    const fileGlobals = new Set(FILE_GLOBALS[relFile] ?? []);
    if (source.impliedNodeFormat !== ts.ModuleKind.ESNext) violations.push(`${relFile}: formato de módulo não ESM (CommonJS deixa o código não estrito)`);
    if (/@ts-(?:ignore|expect-error|nocheck)/.test(source.text)) violations.push(`${relFile}: diretiva @ts-ignore/@ts-expect-error/@ts-nocheck`);
    const visit = (node: TsNode, inType: boolean): void => {
      const heritageType = ts.isExpressionWithTypeArguments(node) && ts.isHeritageClause(node.parent) && (node.parent.token === ts.SyntaxKind.ImplementsKeyword || ts.isInterfaceDeclaration(node.parent.parent));
      const typeContext = inType || (ts.isTypeNode(node) && (!ts.isExpressionWithTypeArguments(node) || heritageType)) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword);
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) violations.push(`${relFile}: import() dinâmico`);
      if ((ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isStringLiteralLike(node)) && (node.text === "constructor" || node.text === "__proto__")) violations.push(`${relFile}: nome "${node.text}" (acesso, desestruturação ou chave)`);
      if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)) violations.push(`${relFile}: declaração ambiente (declare)`);
      if (ts.isModuleDeclaration(node)) violations.push(`${relFile}: namespace/module/declare global`);
      if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
        const parent = node.parent;
        if (!(ts.isPropertyAccessExpression(parent) && parent.name.text === "url")) violations.push(`${relFile}: import.meta além de url`);
      }
      if (!typeContext && ts.isIdentifier(node) && isValueReference(node)) checkGlobal(node);
      ts.forEachChild(node, (child) => visit(child, typeContext));
    };
    const checkGlobal = (id: TsIdentifier): void => {
      const symbol = ts.isShorthandPropertyAssignment(id.parent) ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
      if (symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
        // API interna do checker (presente em execução; segue cadeias `export type`) + conferência direta pela AST.
        const internal = checker as unknown as { getTypeOnlyAliasDeclaration?: (target: typeof symbol) => unknown };
        const first = symbol.declarations?.[0];
        const directTypeOnly =
          first !== undefined &&
          ((ts.isImportSpecifier(first) && (first.isTypeOnly || first.parent.parent.isTypeOnly)) ||
            (ts.isImportClause(first) && first.isTypeOnly) ||
            (ts.isNamespaceImport(first) && first.parent.isTypeOnly) ||
            (ts.isExportSpecifier(first) && (first.isTypeOnly || first.parent.parent.isTypeOnly)));
        if (typeof internal.getTypeOnlyAliasDeclaration !== "function") violations.push("checker sem getTypeOnlyAliasDeclaration (versão do TypeScript mudou)");
        if (directTypeOnly || internal.getTypeOnlyAliasDeclaration?.(symbol)) {
          violations.push(`${relFile}: valor referencia importação só de tipo (${id.text})`);
          return;
        }
        const importDeclaration = symbol.declarations?.[0];
        let statement: TsNode | undefined = importDeclaration;
        while (statement && !ts.isImportDeclaration(statement)) statement = statement.parent;
        if (statement && ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text.startsWith("node:")) {
          let outer: TsNode = id;
          while (ts.isPropertyAccessExpression(outer.parent) && outer.parent.expression === outer) outer = outer.parent;
          const called = (ts.isCallExpression(outer.parent) || ts.isNewExpression(outer.parent)) && outer.parent.expression === outer;
          const key = `${relFile}#${id.text}`;
          if (!called && NODE_BINDING_VALUE_OK.has(key)) used.add(`valor:${key}`);
          else if (!called) violations.push(`${relFile}: vínculo de ${statement.moduleSpecifier.text} usado fora de chamada (${id.text})`);
          return;
        }
      }
      const declarations = symbol?.declarations ?? [];
      if (declarations.length > 0 && declarations.every((declaration) => isProjectFile(declaration.getSourceFile().fileName))) return;
      const name = id.text;
      if (name === "process") {
        const parent = id.parent;
        if (!(ts.isPropertyAccessExpression(parent) && parent.expression === id && ALLOWED_PROCESS_PROPS.has(parent.name.text))) {
          violations.push(`${relFile}: uso de process fora da lista (${ts.isPropertyAccessExpression(parent) ? parent.name.text : ts.SyntaxKind[parent.kind]})`);
        } else if (parent.name.text === "once" && !isSafeOnce(parent)) {
          violations.push(`${relFile}: process.once fora da forma process.once(evento, arrow) como instrução`);
        } else if (parent.name.text === "stderr" && !(ts.isPropertyAccessExpression(parent.parent) && parent.parent.name.text === "write" && ts.isCallExpression(parent.parent.parent) && parent.parent.parent.expression === parent.parent)) {
          violations.push(`${relFile}: process.stderr fora de process.stderr.write(...)`);
        } else used.add(`process.${parent.name.text}`);
        return;
      }
      if (name === "Object") {
        const parent = id.parent;
        if (!(ts.isPropertyAccessExpression(parent) && parent.expression === id && ALLOWED_OBJECT_PROPS.has(parent.name.text))) {
          violations.push(`${relFile}: uso de Object fora da lista (${ts.isPropertyAccessExpression(parent) ? parent.name.text : ts.SyntaxKind[parent.kind]})`);
        } else used.add(`Object.${parent.name.text}`);
        return;
      }
      if (name === "globalThis" && fileGlobals.has(name)) {
        let outer: TsNode = id;
        while (ts.isParenthesizedExpression(outer.parent) || ts.isAsExpression(outer.parent)) outer = outer.parent;
        if (!(ts.isPropertyAccessExpression(outer.parent) && outer.parent.expression === outer && outer.parent.name.text === "URL")) {
          violations.push(`${relFile}: globalThis fora de (globalThis as ...).URL`);
          return;
        }
      }
      if (fileGlobals.has(name)) {
        used.add(`${relFile}#${name}`);
        return;
      }
      if (!ALLOWED_GLOBALS.has(name)) {
        violations.push(`${relFile}: global fora da lista (${name})`);
        return;
      }
      used.add(name);
      let outer: TsNode = id;
      while (ts.isParenthesizedExpression(outer.parent) || ts.isAsExpression(outer.parent) || ts.isNonNullExpression(outer.parent) || ts.isSatisfiesExpression(outer.parent)) outer = outer.parent;
      const parent = outer.parent;
      const isMember = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === outer;
      const isDirectUse =
        outer === id &&
        (((ts.isNewExpression(parent) || ts.isCallExpression(parent)) && parent.expression === id) ||
          (ts.isExpressionWithTypeArguments(parent) && parent.expression === id) ||
          (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && parent.right === id));
      const bareOk = name === "undefined" || (name === "Number" && outer === id && ts.isCallExpression(parent) && parent.arguments.includes(id));
      if (!isMember && !isDirectUse && !bareOk) {
        violations.push(`${relFile}: global usado como valor solto (${name})`);
        return;
      }
      if (isMember && (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === outer) {
        const member = ts.isPropertyAccessExpression(parent) ? `${name}.${parent.name.text}` : `${name}[computado]`;
        const written = ts.isBinaryExpression(parent.parent) && parent.parent.left === parent && parent.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
        if (!ALLOWED_STATIC_MEMBERS.has(member) || written) violations.push(`${relFile}: membro estático fora da lista ou escrito (${member})`);
        else used.add(member);
      }
    };
    visit(source, false);
  }
  return { files: files.map((file) => path.relative(root, file).split(path.sep).join("/")), nodeImports, violations: [...new Set(violations)].sort(), used: [...used].sort() };
}

/**
 * `process.once(evento, ouvinte)` só como instrução isolada (o retorno é o próprio `process`) e com ouvinte arrow
 * function, inline ou `const` local inicializada com arrow (`function` receberia `this === process`).
 */
function isSafeOnce(access: import("../../dashboard/node_modules/typescript/lib/typescript.js").PropertyAccessExpression): boolean {
  const call = access.parent;
  if (!ts.isCallExpression(call) || call.expression !== access || !ts.isExpressionStatement(call.parent) || call.arguments.length !== 2) return false;
  const listener = call.arguments[1];
  if (listener === undefined) return false;
  if (ts.isArrowFunction(listener)) return true;
  if (!ts.isIdentifier(listener)) return false;
  const declaration = checkerRef.current?.getSymbolAtLocation(listener)?.declarations?.[0];
  return (
    declaration !== undefined &&
    ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) &&
    (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
    declaration.initializer !== undefined &&
    ts.isArrowFunction(declaration.initializer)
  );
}

const checkerRef: { current?: import("../../dashboard/node_modules/typescript/lib/typescript.js").TypeChecker } = {};

/** Identificador em posição de valor (não é nome de propriedade, de declaração, de rótulo nem de membro). */
function isValueReference(id: TsIdentifier): boolean {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;
  if (ts.isQualifiedName(parent) || ts.isMetaProperty(parent)) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) || ts.isEnumMember(parent)) && parent.name === id) return false;
  if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent) || ts.isBindingElement(parent) || ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent) || ts.isExportSpecifier(parent) || ts.isTypeParameterDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isModuleDeclaration(parent)) && (parent as { name?: unknown }).name === id) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return false;
  if (ts.isLabeledStatement(parent) || ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) return false;
  if (ts.isJsxAttribute(parent)) return false;
  return true;
}

const ENTRY = listSources(path.join(ROOT, "apps/runtime/src"));
const result = analyze(ENTRY);

test("fronteira de E/S: o grafo de importações do runtime fica nas raízes permitidas e foi todo analisado", () => {
  assert.ok(ENTRY.length >= 25, `poucos arquivos em apps/runtime/src (${ENTRY.length})`);
  assert.ok(result.files.some((file) => file.startsWith("packages/orchestrator/src/")), "o orquestrador importado precisa ser analisado");
  assert.ok(result.files.some((file) => file.startsWith("packages/contracts/src/")), "os contratos importados precisam ser analisados");
  assert.deepEqual(result.violations, []);
});

test("fronteira de E/S: as listas de globais e de propriedades de process são exatas (nada permitido sem uso)", () => {
  const expected = [
    ...ALLOWED_GLOBALS,
    ...Object.entries(FILE_GLOBALS).flatMap(([file, names]) => names.map((name) => `${file}#${name}`)),
    ...[...ALLOWED_PROCESS_PROPS].map((prop) => `process.${prop}`),
    ...[...ALLOWED_OBJECT_PROPS].map((prop) => `Object.${prop}`),
    ...ALLOWED_STATIC_MEMBERS,
    ...[...NODE_BINDING_VALUE_OK].map((key) => `valor:${key}`),
  ].sort();
  assert.deepEqual(result.used, expected);
});

test("fronteira de E/S: símbolos importados de módulos do Node formam exatamente a lista revisada", () => {
  const expected = Object.fromEntries(Object.entries(ALLOWED_NODE_IMPORTS).map(([file, byModule]) => [file, Object.fromEntries(Object.entries(byModule).map(([spec, list]) => [spec, [...list].sort()]))]));
  assert.deepEqual(result.nodeImports, expected);
});

test("fronteira de E/S: os detectores recusam as construções conhecidas de contorno (controle negativo)", async (t) => {
  const { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync, unlinkSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  // realpath: o diretório temporário pode ter nome curto 8.3 (Windows) ou link (/var no macOS).
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "io-boundary-")));
  const outside = realpathSync.native(mkdtempSync(path.join(tmpdir(), "io-boundary-out-")));
  t.after(() => {
    // Remove a junction antes de apagar a árvore, para nunca apagar através dela.
    try {
      unlinkSync(path.join(dir, "packages/contracts/src/ext"));
    } catch {
      // ainda não criada
    }
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const fakeRoot = dir;
  const srcDir = path.join(fakeRoot, "apps/runtime/src");
  mkdirSync(path.join(fakeRoot, "lib"), { recursive: true });
  mkdirSync(srcDir, { recursive: true });
  // [nome, código, violação esperada, prefixo de outro arquivo afetado, caminho do mutante (padrão: src/mutantN.ts)]
  const cases: [string, string, RegExp, (string | undefined)?, string?][] = [
    ["child_process", 'import { execSync } from "node:child_process";\nexport const x = execSync;\n', /símbolo não permitido node:child_process execSync/],
    ["símbolo novo de módulo permitido", 'import { request } from "node:http";\nexport const r = request;\n', /símbolo não permitido node:http request/],
    ["import dinâmico", 'export const f = (p: string) => import(p);\n', /import\(\) dinâmico/],
    ["fetch fora do gateway", 'export const g = () => fetch("http://127.0.0.1:9/");\n', /global fora da lista \(fetch\)/],
    ["alias de fetch", "const g = fetch;\nexport const h = g;\n", /global fora da lista \(fetch\)/],
    ["eval indireto", 'export const e = (0, eval)("1");\n', /global fora da lista \(eval\)/],
    ["Function sem new", 'export const f = Function("return 1");\n', /global fora da lista \(Function\)/],
    [".constructor", 'export const f = (() => 0).constructor("return 1");\n', /nome "constructor"/],
    ["constructor por desestruturação", "const { constructor: F } = () => 0;\nexport const f = F;\n", /nome "constructor"/],
    ["Object.getOwnPropertyDescriptor", 'export const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(() => 0), "x");\n', /uso de Object fora da lista \(getOwnPropertyDescriptor\)/],
    ["Object repassado", "const O = Object;\nexport const o = O;\n", /uso de Object fora da lista/],
    ["declare mascarando global", 'declare const process: any;\nexport const m = process.getBuiltinModule("node:fs");\n', /declaração ambiente \(declare\)/],
    ["declare global", "declare global { var Function: FunctionConstructor; }\nexport {};\n", /declare global|declaração ambiente/],
    ["extends de classe com expressão", 'class A extends ((process as any).getBuiltinModule("node:fs"), Object) {}\nexport const a = A;\n', /uso de process fora da lista/],
    ["expressão de instanciação", "const E = (eval<never>);\nexport const e = E;\n", /global fora da lista \(eval\)/],
    ["process.stderr repassado", "const s = process.stderr;\nexport const t = s;\n", /process\.stderr fora de process\.stderr\.write/],
    ["import = require", 'import fs = require("node:fs");\nexport const r = fs;\n', /import = require/],
    ["diretiva reference", '/// <reference types="node" />\nexport const a = 1;\n', /reference/],
    ["extensão .mts", 'import { y } from "./legacy.mts";\nexport const z = y;\n', /especificador relativo fora do formato seguro \(\.\/legacy\.mts\)/],
    ["process.once devolvendo process", 'const p = process.once("x", () => {});\nexport const q = p;\n', /process\.once fora da forma/],
    ["process.once com function (this)", 'process.once("x", function (this: unknown) { return this; });\n', /process\.once fora da forma/],
    ["globalThis além de .URL", "export const f = (globalThis as any).fetch;\n", /globalThis fora de/, undefined, "packages/contracts/src/events.ts"],
    ["especificador com %XX", 'import { y } from "./%65vil.ts";\nexport const z = y;\n', /especificador relativo fora do formato seguro/],
    ["especificador com #", 'import { y } from "./h.js#.ts";\nexport const z = y;\n', /especificador relativo fora do formato seguro/],
    ["especificador com %2e%2e", 'import { y } from "./%2e%2e/evil.ts";\nexport const z = y;\n', /especificador relativo fora do formato seguro/],
    ["arquivo .d.ts como entrada", "export declare const y: number;\n", /extensão não permitida/, undefined, "apps/runtime/src/ambient.d.ts"],
    ["Error.prepareStackTrace", "Error.prepareStackTrace = (_e: unknown, s: unknown) => s;\n", /membro estático fora da lista ou escrito \(Error\.prepareStackTrace\)/],
    ["escrita em membro estático permitido", "JSON.parse = (t: string) => t;\n", /membro estático fora da lista ou escrito \(JSON\.parse\)/],
    ["membro estático computado", 'export const f = (Array as any)["from"];\n', /membro estático fora da lista ou escrito \(Array\[computado\]\)/],
    ["global permitido repassado", "const E = Error;\nexport const e = E;\n", /global usado como valor solto \(Error\)/],
    ["import type mascarando global", 'import type { x as process } from "./typesOnly.ts";\n// @ts-expect-error\nconst p: { getBuiltinModule(m: string): unknown } = process;\nexport const q = p.getBuiltinModule("node:fs");\n', /valor referencia importação só de tipo \(process\)/],
    ["diretiva @ts-expect-error", "// @ts-expect-error\nexport const a: number = 'x';\n", /diretiva @ts-ignore/],
    ["vínculo de node:* repassado", 'import { readFileSync } from "node:fs";\nexport const leak = readFileSync;\n', /vínculo de node:fs usado fora de chamada \(readFileSync\)/],
    ["__proto__", "class X extends Error {}\nexport const p = (X as any).__proto__;\n", /nome "__proto__"/],
    ["Number repassado", "const N = Number;\nexport const n = N;\n", /global usado como valor solto \(Number\)/],
    ["package.json commonjs em raiz", 'import { y } from "../../../packages/contracts/src/cjs/evil.ts";\nexport const z = y;\n', /arquivo não \.ts dentro de raiz analisada|formato de módulo não ESM/, "packages/contracts/src/cjs/"],
    ["junction dentro de raiz permitida", 'import { y } from "../../../packages/contracts/src/ext/x.ts";\nexport const z = y;\n', /caminho passa por link/, "packages/contracts/src/ext/x.ts:"],
    ["globalThis", 'export const f = (globalThis as any)["fe" + "tch"];\n', /global fora da lista \(globalThis\)/],
    ["process computado", 'export const f = (process as any)["getBuiltinModule"]("node:fs");\n', /uso de process fora da lista/],
    ["process.loadEnvFile", 'process.loadEnvFile("x");\n', /uso de process fora da lista \(loadEnvFile\)/],
    ["process repassado", "const p = process;\nexport const q = p;\n", /uso de process fora da lista/],
    ["namespace", 'import * as fs from "node:fs";\nexport const r = fs.readFileSync;\n', /namespace/],
    ["reexportação", 'export * as fsx from "node:fs";\n', /reexportação/],
    ["efeito colateral", 'import "node:fs";\n', /efeito colateral/],
    ["dependência externa", 'import x from "undici";\nexport const u = x;\n', /fora de node:/],
    ["arquivo fora das raízes", 'import { y } from "../../../lib/io.ts";\nexport const z = y;\n', /fora das raízes/, "lib/io.ts:"],
    ["import.meta.resolve", 'export const r = import.meta.resolve("x");\n', /import\.meta além de url/],
    ["texto com /* e // não esconde código", 'const a = "/*";\nexport const b = eval("1");\nconst c = "*/ // x";\nexport const d = [a, c];\n', /global fora da lista \(eval\)/],
  ];
  writeFileSync(path.join(fakeRoot, "lib/io.ts"), "export const y = 1;\n");
  writeFileSync(path.join(srcDir, "legacy.mts"), "export const y = 1;\n");
  writeFileSync(path.join(outside, "x.ts"), "export const y = 1;\n");
  mkdirSync(path.join(fakeRoot, "packages/contracts/src"), { recursive: true });
  symlinkSync(outside, path.join(fakeRoot, "packages/contracts/src/ext"), "junction");
  writeFileSync(path.join(srcDir, "typesOnly.ts"), "export const x = 1;\n");
  // Como no repositório: o package.json do pacote (fora das raízes analisadas) declara ESM.
  writeFileSync(path.join(fakeRoot, "package.json"), '{"type":"module"}\n');
  mkdirSync(path.join(fakeRoot, "packages/contracts/src/cjs"), { recursive: true });
  writeFileSync(path.join(fakeRoot, "packages/contracts/src/cjs/package.json"), '{"type":"commonjs"}\n');
  writeFileSync(path.join(fakeRoot, "packages/contracts/src/cjs/evil.ts"), "function g(this: unknown): unknown { return this; }\nexport const y = g();\n");
  const relOf = (index: number): string => cases[index]?.[4] ?? `apps/runtime/src/mutant${index}.ts`;
  const files = cases.map(([, code], index) => {
    const file = path.join(fakeRoot, relOf(index));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, code);
    return file;
  });
  // Importação "type, { valor }" não pode passar como importação só de tipo.
  const typeTrick = path.join(srcDir, "typeTrick.ts");
  writeFileSync(typeTrick, 'import type, { connect } from "node:net";\nexport const c = connect;\n');
  const analysis = analyze([...files, typeTrick], fakeRoot);
  cases.forEach(([name, , expected, extra], index) => {
    const own = analysis.violations.filter((line) => line.startsWith(`${relOf(index)}:`) || (extra !== undefined && line.startsWith(extra))).join("\n");
    assert.match(own, expected, `${name}: não detectado\n${own}`);
  });
  assert.deepEqual(analysis.nodeImports["apps/runtime/src/typeTrick.ts"]?.["node:net"], ["connect", "default:type"]);
  assert.match(analysis.violations.join("\n"), /typeTrick\.ts: importação padrão de node:net/);
});
