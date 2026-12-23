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
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { tmpdir } from "node:os";

import { childEnvironment, MAX_CHILD_MESSAGE_BYTES } from "../../../../packages/contracts/src/execution.ts";
import type { ParentToChild } from "../../../../packages/contracts/src/execution.ts";

/**
 * Windows: o libuv acrescenta ao ambiente do filho, COPIANDO DO PROCESSO PAI, as variáveis
 * obrigatórias que faltarem (HOMEDRIVE, HOMEPATH, LOGONSERVER, SYSTEMDRIVE, USERDOMAIN,
 * USERNAME, USERPROFILE, além das da lista). Para que a identidade da conta não chegue ao
 * filho, elas são passadas com valores NEUTROS (o libuv só copia as ausentes). Resíduo
 * registrado: TEMP/HOMEPATH revelam o nome da pasta da conta.
 */
export function neutralWindowsIdentity(env: Readonly<Record<string, string>>, temp: string): Record<string, string> {
  if (env.SYSTEMROOT === undefined) return {};
  const drive = /^[A-Za-z]:/.test(temp) ? temp.slice(0, 2) : "C:";
  return {
    USERNAME: "agentes-loop",
    USERDOMAIN: "agentes-loop",
    LOGONSERVER: "",
    USERPROFILE: temp,
    HOMEDRIVE: drive,
    HOMEPATH: temp.slice(drive.length) || "\\",
    SYSTEMDRIVE: /^[A-Za-z]:/.test(env.SYSTEMROOT) ? env.SYSTEMROOT.slice(0, 2) : drive,
  };
}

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
  launch(): LoopHandle;
}

/**
 * Lançador por `spawn` do binário do Node com o programa do laço. O caminho do programa
 * vem de quem monta o runtime (nunca da rede nem do modelo).
 */
export function createProcessLauncher(programPath: string, parentEnv: Readonly<Record<string, string | undefined>>, nodeBinary: string): LoopLauncher {
  return Object.freeze({
    launch(): LoopHandle {
      const child: ChildProcess = spawn(nodeBinary, [`--max-old-space-size=${LOOP_MAX_OLD_SPACE_MIB}`, "--disallow-code-generation-from-strings", "--disable-warning=ExperimentalWarning", programPath], {
        env: ((): Record<string, string> => {
          const env = childEnvironment(parentEnv);
          return { ...env, ...neutralWindowsIdentity(env, tmpdir()) };
        })(),
        cwd: tmpdir(),
        stdio: ["pipe", "pipe", "ignore"],
        shell: false,
        windowsHide: true,
      });
      const lineListeners: ((line: string | null) => void)[] = [];
      const exitListeners: ((code: number | null) => void)[] = [];
      let buffer = "";
      let overflowed = false;
      let exited = false;
      child.stdout!.setEncoding("utf8");
      child.stdout!.on("data", (chunk: string) => {
        if (overflowed) return;
        buffer += chunk;
        let newline = buffer.indexOf("\n");
        while (newline !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (Buffer.byteLength(line, "utf8") > MAX_CHILD_MESSAGE_BYTES) {
            overflowed = true;
            for (const listener of lineListeners) listener(null);
            return;
          }
          for (const listener of lineListeners) listener(line);
          newline = buffer.indexOf("\n");
        }
        // Linha incompleta já acima do limite: corta sem esperar o fim.
        if (Buffer.byteLength(buffer, "utf8") > MAX_CHILD_MESSAGE_BYTES) {
          overflowed = true;
          for (const listener of lineListeners) listener(null);
        }
      });
      const finish = (code: number | null): void => {
        if (exited) return;
        exited = true;
        for (const listener of exitListeners) listener(code);
      };
      child.on("exit", (code) => finish(code));
      child.on("error", () => finish(null));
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
          child.stdin!.destroy();
          child.kill("SIGKILL");
        },
      });
    },
  });
}
