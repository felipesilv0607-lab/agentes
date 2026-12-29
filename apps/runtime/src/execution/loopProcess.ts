/**
 * Processo filho do laço do agente — lado do runtime (ADR 0004 rev. 2, Z19; 5B.4).
 *
 * - O laço roda num processo Node SEPARADO, com ambiente mínimo (`childEnvironment`:
 *   só PATH, SYSTEMROOT, WINDIR, TEMP, TMP, LANG): nenhum token do runtime, chave de
 *   provedor nem `NODE_OPTIONS`. Os argumentos do Node são fixos (não herda os do runtime,
 *   como `--inspect`), e o diretório de trabalho é o temporário do sistema, não o repositório.
 * - Canal: um par de pipes PRIVADOS (stdin/stdout do filho), herdados só por ele. Não há
 *   porta, arquivo nem socket para outro processo se conectar; essa é a autenticação do
 *   canal. Cada mensagem é uma linha JSON com no máximo `MAX_CHILD_MESSAGE_BYTES`; a
 *   linha é cortada ANTES do parse (sem `serialization: "json"` do IPC, que aceitaria
 *   mensagens de qualquer tamanho).
 * - O filho só PEDE: quem decide é o Coordinator (Permission Engine em toda chamada).
 *   Nada do que o filho afirma vira estado, código de saída ou resultado.
 * - Órfão: se o runtime morrer, o stdin do filho fecha e o cliente do filho encerra
 *   (`loopClient.ts`). `kill()` encerra à força (no Windows, TerminateProcess).
 *
 * M3 (Adendo 3, 2026-12-23) — modelo de permissões do Node, medido no Node 24.15:
 * - `--permission` com leitura SÓ dos módulos do programa (`readPaths`): disco (leitura
 *   e escrita), `child_process` (spawn/exec/fork e o binding interno), workers, addons e
 *   WASI são NEGADOS. Sem criação de processos, não existem descendentes para sobreviver
 *   ao cancelamento (garantia por prevenção, testada; NÃO há Job Object).
 * - REDE NÃO É RESTRINGIDA pelo Node 24 (não existe `--allow-net`; TCP, escuta e DNS
 *   funcionam com `--permission`). Por isso `isolation.network` é `false` e o
 *   Coordinator RECUSA lançar (fail-closed) — independentemente da S20.
 * - SINAIS E PRIORIDADE NÃO SÃO RESTRINGIDOS (revisão adversarial M3, Alta, reproduzida):
 *   o filho consegue `process.kill` do runtime e de qualquer processo da MESMA conta, e
 *   `os.setPriority` deles. Impedir isso exige outra conta ou token restrito
 *   (AppContainer, integridade baixa) — um Job Object, sozinho, não impede abrir processos
 *   da mesma conta — ou o laço em contêiner. Por isso `isolation.signals` é `false` e o Coordinator também recusa.
 * - Variáveis de ambiente e diretório de trabalho sem o nome da conta (valores opacos),
 *   PATH reduzido a `SYSTEMROOT\System32`. RESÍDUO (não removível sem outra conta ou
 *   contêiner): `os.userInfo()` e `os.hostname()` vêm da API do sistema; argv/execPath
 *   podem conter a pasta da conta; `fs.realpathSync` (versão JS) revela a EXISTÊNCIA de
 *   caminhos negados (só a versão nativa é bloqueada; limitação do Node 24).
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import { childEnvironment, MAX_CHILD_MESSAGE_BYTES } from "../../../../packages/contracts/src/execution.ts";
import type { ParentToChild } from "../../../../packages/contracts/src/execution.ts";

/** Diretório opaco (não existe e não precisa existir: o filho não lê nem escreve em disco). */
export const LOOP_OPAQUE_DIR_NAME = "agentes-loop";

/**
 * Windows: o libuv acrescenta ao ambiente do filho, COPIANDO DO PROCESSO PAI, as variáveis
 * obrigatórias que faltarem (HOMEDRIVE, HOMEPATH, LOGONSERVER, SYSTEMDRIVE, USERDOMAIN,
 * USERNAME, USERPROFILE, além das da lista). Para que a identidade da conta não chegue ao
 * filho, elas são passadas com valores NEUTROS (o libuv só copia as ausentes). TEMP, TMP e
 * o perfil apontam para um caminho OPACO na unidade do sistema (sem o nome da conta;
 * resíduo de 2026-12-23 corrigido). Resíduo que continua: o caminho do programa e do
 * binário do Node (argv/execPath) podem conter a pasta da conta.
 */
export function neutralWindowsIdentity(env: Readonly<Record<string, string>>): Record<string, string> {
  if (env.SYSTEMROOT === undefined) return {};
  const drive = /^[A-Za-z]:/.test(env.SYSTEMROOT) ? env.SYSTEMROOT.slice(0, 2) : "C:";
  const opaque = `${drive}\\${LOOP_OPAQUE_DIR_NAME}`;
  return {
    USERNAME: LOOP_OPAQUE_DIR_NAME,
    USERDOMAIN: LOOP_OPAQUE_DIR_NAME,
    LOGONSERVER: "",
    USERPROFILE: opaque,
    HOMEDRIVE: drive,
    HOMEPATH: `\\${LOOP_OPAQUE_DIR_NAME}`,
    SYSTEMDRIVE: drive,
    TEMP: opaque,
    TMP: opaque,
    // O filho não cria processos: PATH só com o diretório do sistema (sem pastas da conta).
    PATH: `${env.SYSTEMROOT}\\System32`,
  };
}

/** Diretório de trabalho do filho: a raiz do sistema (não o repositório nem o perfil). */
export function loopWorkingDirectory(env: Readonly<Record<string, string>>): string {
  return env.SYSTEMROOT ?? "/";
}

/** O que o lançador garante sobre o filho. O Coordinator só lança com tudo `true`. */
export interface LoopIsolation {
  readonly filesystem: boolean;
  readonly childProcesses: boolean;
  readonly workers: boolean;
  readonly network: boolean;
  /** Sinais/prioridade sobre OUTROS processos da conta (`process.kill`, `os.setPriority`). */
  readonly signals: boolean;
}

export const fullyIsolated = (isolation: LoopIsolation): boolean =>
  isolation.filesystem === true && isolation.childProcesses === true && isolation.workers === true && isolation.network === true && isolation.signals === true;

/**
 * Medido no Node 24.15 (teste `executionLoop.test.ts`): com `--permission`, disco,
 * processos e workers negados; rede NÃO. Mudar `network` para `true` exige um mecanismo
 * comprovado por teste negativo de rede (ex.: Node com `--allow-net` ou o laço em contêiner
 * sem rede — proposta na ADR 0004/plano §0.2), nunca só a versão do Node.
 */
export const PROCESS_LAUNCHER_ISOLATION: LoopIsolation = Object.freeze({ filesystem: true, childProcesses: true, workers: true, network: false, signals: false });

export class LoopLaunchError extends Error {}

/** Heap máximo do filho (MiB): esgotamento de memória derruba só o filho. */
export const LOOP_MAX_OLD_SPACE_MIB = 128;

export interface LoopHandle {
  /** Identificador do processo filho (diagnóstico e teste de órfão). */
  readonly pid: number | undefined;
  send(message: ParentToChild): void;
  /** Linha recebida do filho (texto bruto, ainda NÃO validado), ou `null` se a linha passou do limite. */
  onLine(listener: (line: string | null) => void): void;
  onExit(listener: (code: number | null) => void): void;
  kill(): void;
}

export interface LoopLauncher {
  /** Isolamento efetivo do filho; o Coordinator recusa lançar sem isolamento completo. */
  readonly isolation: LoopIsolation;
  launch(): LoopHandle;
}

/**
 * Lançador por `spawn` do binário do Node com o programa do laço. O caminho do programa
 * vem de quem monta o runtime (nunca da rede nem do modelo).
 */
export function createProcessLauncher(programPath: string, parentEnv: Readonly<Record<string, string | undefined>>, nodeBinary: string, readPaths: readonly string[]): LoopLauncher {
  // Leitura só do programa e dos módulos que ele importa (caminhos absolutos, sem curingas).
  const reads = [programPath, ...readPaths];
  // Cada caminho é um MÓDULO (extensão de código), absoluto, sem `..`, curingas, separadores
  // de lista nem caracteres de controle: nunca a raiz da unidade nem um diretório inteiro.
  for (const file of reads) {
    const absolute = /^([A-Za-z]:[\\/]|\/)/.test(file);
    const isModule = /\.(ts|mts|js|mjs)$/i.test(file);
    const traversal = file.split(/[\\/]/).some((segment) => segment === ".." || segment === ".");
    if (!absolute || !isModule || traversal || /[*?;,\u0000-\u001f]/.test(file)) throw new LoopLaunchError("caminho de leitura do laço inválido");
  }
  const env = childEnvironment(parentEnv);
  const childEnv = { ...env, ...neutralWindowsIdentity(env) };
  return Object.freeze({
    isolation: PROCESS_LAUNCHER_ISOLATION,
    launch(): LoopHandle {
      const args = [
        "--permission",
        ...reads.map((file) => `--allow-fs-read=${file}`),
        `--max-old-space-size=${LOOP_MAX_OLD_SPACE_MIB}`,
        "--disallow-code-generation-from-strings",
        "--disable-warning=ExperimentalWarning",
        programPath,
      ];
      const child: ChildProcess = spawn(nodeBinary, args, {
        env: childEnv,
        cwd: loopWorkingDirectory(env),
        stdio: ["pipe", "pipe", "ignore"],
        shell: false,
        windowsHide: true,
      });
      return wireLoopChild(child, () => {
        child.stdin!.destroy();
        child.kill("SIGKILL");
      });
    },
  });
}

/** Prazo para o `close` chegar depois do `exit` (stdio esvaziando); depois, o fim é forçado. */
export const EXIT_DRAIN_MS = 2_000;

/** O mínimo de um processo filho que o canal do laço usa (permite testes determinísticos). */
export interface LoopChild {
  readonly pid?: number | undefined;
  readonly stdin: { write(chunk: string): unknown; destroy(): unknown; readonly destroyed: boolean; on(event: "error", listener: () => void): unknown } | null;
  readonly stdout: { setEncoding(encoding: "utf8"): unknown; on(event: "data", listener: (chunk: string) => void): unknown; destroy(): unknown } | null;
  on(event: "close" | "exit", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

/**
 * Canal do laço sobre um processo filho (usado pelo lançador local e pelo de contêiner).
 * Garantias (Adendo 4, §4 — corrida close/exit, demonstradas por teste determinístico):
 * - o fim (`onExit`) é entregue UMA vez e SEMPRE depois de todas as linhas completas
 *   recebidas: vem do `close` (stdio esvaziado); nenhuma linha é entregue depois do fim;
 * - `exit` sem `close` (pipe preso): fim forçado depois de `EXIT_DRAIN_MS`, com o stdout
 *   destruído (linhas que chegariam depois são descartadas, nunca entregues após o fim);
 * - `error` de um processo que CHEGOU a iniciar (ex.: falha do `kill`) NÃO é tratado como
 *   fim: o processo pode estar vivo; só a falha de criação (sem pid) encerra o canal;
 * - linha final sem `\n` não é mensagem (descartada); linha acima do limite: sinal `null`.
 */
export function wireLoopChild(child: LoopChild, kill: () => void): LoopHandle {
  const lineListeners: ((line: string | null) => void)[] = [];
  const exitListeners: ((code: number | null) => void)[] = [];
  let buffer = "";
  let overflowed = false;
  let exited = false;
  let drain: ReturnType<typeof setTimeout> | null = null;
  const deliver = (line: string | null): void => {
    if (exited) return;
    for (const listener of lineListeners) listener(line);
  };
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk: string) => {
    if (overflowed || exited) return;
    buffer += chunk;
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (Buffer.byteLength(line, "utf8") > MAX_CHILD_MESSAGE_BYTES) {
        overflowed = true;
        deliver(null);
        return;
      }
      deliver(line);
      newline = buffer.indexOf("\n");
    }
    // Linha incompleta já acima do limite: corta sem esperar o fim.
    if (Buffer.byteLength(buffer, "utf8") > MAX_CHILD_MESSAGE_BYTES) {
      overflowed = true;
      deliver(null);
    }
  });
  const finish = (code: number | null): void => {
    if (exited) return;
    exited = true;
    if (drain !== null) clearTimeout(drain);
    buffer = "";
    for (const listener of exitListeners) listener(code);
  };
  child.on("close", (code) => finish(code));
  child.on("exit", (code) => {
    if (exited || drain !== null) return;
    drain = setTimeout(() => {
      child.stdout!.destroy();
      finish(code);
    }, EXIT_DRAIN_MS);
    drain.unref?.();
  });
  child.on("error", () => {
    if (child.pid === undefined) finish(null);
  });
  // Escrita num filho que já morreu: o erro do pipe não derruba o runtime.
  child.stdin!.on("error", () => {});
  return Object.freeze({
    pid: child.pid,
    send(message: ParentToChild): void {
      if (exited || child.stdin!.destroyed) return;
      child.stdin!.write(`${JSON.stringify(message)}\n`);
    },
    onLine(listener: (line: string | null) => void): void {
      lineListeners.push(listener);
    },
    onExit(listener: (code: number | null) => void): void {
      exitListeners.push(listener);
    },
    kill(): void {
      if (exited) return;
      kill();
    },
  });
}
