/**
 * Lançador do laço do agente em CONTÊINER (Adendo 4, §2–§3) — correção real da
 * vulnerabilidade Alta do processo filho local.
 *
 * Por que o processo local não basta (medido no Node 24.15, Windows 11): o filho roda com o
 * MESMO token de usuário do runtime. `process.kill(pid)` → `uv_kill` → `OpenProcess
 * (PROCESS_TERMINATE)` + `TerminateProcess`, permitido pela DACL padrão de todo processo da
 * conta. Não é herança de handle nem o pipe: é a identidade. Um Job Object limita os
 * processos DO job, não impede abrir processos de fora dele. O modelo de permissões do Node
 * não cobre sinais nem rede. Por isso a garantia vem de FORA do Node:
 *
 * - namespace de PIDs próprio: o laço não vê nem sinaliza processos do host (nem o runtime);
 * - `--network none`: só a interface de loopback do próprio contêiner (sem DNS, sem host,
 *   sem outros contêineres);
 * - sistema de arquivos raiz só leitura; o ÚNICO mount é um diretório de preparo com CÓPIAS
 *   dos módulos do programa, só leitura (nenhum arquivo do repositório, socket, perfil ou
 *   segredo); nenhuma variável de ambiente do host é repassada;
 * - usuário sem privilégio (uid do sandbox), `--cap-drop ALL`, `no-new-privileges`, seccomp
 *   padrão do Docker, `--ipc none`, limites de processos, memória, CPU e descritores;
 * - dentro do contêiner, o Node roda com `--permission` (leitura só de `/loop`; sem
 *   subprocessos nem workers) — defesa em profundidade;
 * - descendentes: impossíveis pelo `--permission` e, se existissem, morrem com o namespace
 *   quando o contêiner para;
 * - identidade: hostname opaco; o laço não vê o nome da conta, o host nem caminhos do host;
 * - `--log-driver none`: o conteúdo do canal não fica em log do motor (I28);
 * - fim CONFIRMADO: o fim do processo só é informado ao Coordinator depois de o motor
 *   confirmar que o contêiner não existe mais (`--rm` + conferência; remoção forçada se
 *   preciso). Sem confirmação, o fim nunca é informado e o Coordinator fecha como
 *   `stop-unconfirmed` (fail-closed).
 *
 * NÃO é montado pela produção (S20 fechada; F5 mantém `sandbox/` inalcançável a partir dos
 * pontos de entrada). Não presume isolamento perfeito do Docker: o motor (Docker Desktop
 * sobre WSL2 neste ambiente) é parte da base confiável; AppArmor não existe nesse kernel.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { LoopLaunchError, wireLoopChild } from "../execution/loopProcess.ts";
import type { LoopHandle, LoopIsolation, LoopLauncher } from "../execution/loopProcess.ts";
import { CONFIRM_TIMEOUT_MS, dockerCall, dockerClient, INSTANCE_LABEL_KEY, RUN_LABEL_KEY, SANDBOX_INSTANCE, SANDBOX_LABEL, SANDBOX_UID, sandboxAvailable } from "./dockerRunner.ts";

/** Medido no Docker real (`loopContainer.docker.ts`): só vale onde esses testes passam. */
export const CONTAINER_LAUNCHER_ISOLATION: LoopIsolation = Object.freeze({ filesystem: true, childProcesses: true, workers: true, network: true, signals: true });

export const LOOP_CONTAINER_ROLE_LABEL = "agentes.role=loop";
export const LOOP_CONTAINER_HOSTNAME = "agentes-loop";
export const LOOP_CONTAINER_LIMITS = Object.freeze({ memoryMiB: 256, cpus: 1, pids: 32, nofile: 256, heapMiB: 128 });

export interface ContainerLauncherOptions {
  /** `nome@sha256:<64 hex>` local, sem `VOLUME` (mesma regra do sandbox; sem pull). */
  readonly image: string;
  /** Raiz de onde os módulos são copiados (de quem monta o runtime, nunca do modelo). */
  readonly root: string;
  /** Programa do laço e módulos que ele importa, RELATIVOS a `root`, mesma estrutura. */
  readonly program: string;
  readonly modules: readonly string[];
}

const MODULE = /^(?![\\/])(?!.*(?:^|[\\/])\.\.?(?:[\\/]|$))[A-Za-z0-9._\-\\/]+\.(ts|mts|js|mjs)$/;

/** Fábrica: confere motor e imagem ANTES de qualquer lançamento (falha fechada). */
export async function createContainerLauncher(options: ContainerLauncherOptions): Promise<LoopLauncher> {
  const files = [options.program, ...options.modules];
  for (const file of files) if (!MODULE.test(file)) throw new LoopLaunchError("módulo do laço inválido");
  if (!path.isAbsolute(options.root)) throw new LoopLaunchError("raiz do laço inválida");
  const client = await dockerClient();
  if (client === null) throw new LoopLaunchError("motor Docker indisponível");
  if (!(await sandboxAvailable(options.image))) throw new LoopLaunchError("imagem do laço indisponível");

  /** Diretório de preparo opaco com CÓPIAS dos módulos (links e não-arquivos recusados). */
  const stage = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), "agentes-loop-"));
    try {
      for (const file of files) {
        const source = path.join(options.root, file);
        if (!lstatSync(source).isFile()) throw new LoopLaunchError("módulo do laço não é arquivo comum");
        const target = path.join(dir, file);
        mkdirSync(path.dirname(target), { recursive: true });
        copyFileSync(source, target);
      }
      return dir;
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  };

  /** O motor confirma que o contêiner NÃO existe mais; remove à força se preciso. */
  const confirmGone = async (name: string): Promise<boolean> => {
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const check = await dockerCall(["inspect", "--format", "{{.Id}}", name], CONFIRM_TIMEOUT_MS);
      if (check.status !== 0 && !check.timedOut && /no such (object|container)/i.test(check.stderr)) return true;
      await dockerCall(["rm", "--force", name], CONFIRM_TIMEOUT_MS);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return false;
  };

  return Object.freeze({
    isolation: CONTAINER_LAUNCHER_ISOLATION,
    launch(): LoopHandle {
      const runId = randomUUID();
      const name = `agentes-loop-${runId}`;
      const dir = stage();
      const args = [
        ...client.global,
        "run", "--rm", "--interactive",
        "--name", name,
        "--hostname", LOOP_CONTAINER_HOSTNAME,
        "--label", SANDBOX_LABEL,
        "--label", `${INSTANCE_LABEL_KEY}=${SANDBOX_INSTANCE}`,
        "--label", `${RUN_LABEL_KEY}=${runId}`,
        "--label", LOOP_CONTAINER_ROLE_LABEL,
        "--network", "none",
        "--ipc", "none",
        "--read-only",
        "--cap-drop", "ALL",
        "--security-opt", "no-new-privileges",
        "--pids-limit", String(LOOP_CONTAINER_LIMITS.pids),
        "--memory", `${LOOP_CONTAINER_LIMITS.memoryMiB}m`,
        "--memory-swap", `${LOOP_CONTAINER_LIMITS.memoryMiB}m`,
        "--cpus", String(LOOP_CONTAINER_LIMITS.cpus),
        "--ulimit", `nofile=${LOOP_CONTAINER_LIMITS.nofile}:${LOOP_CONTAINER_LIMITS.nofile}`,
        "--user", `${SANDBOX_UID}:${SANDBOX_UID}`,
        "--log-driver", "none",
        "--mount", `type=bind,source=${dir},target=/loop,readonly`,
        "--workdir", "/loop",
        "--entrypoint", "node",
        options.image,
        "--permission",
        "--allow-fs-read=/loop",
        `--max-old-space-size=${LOOP_CONTAINER_LIMITS.heapMiB}`,
        "--disallow-code-generation-from-strings",
        "--disable-warning=ExperimentalWarning",
        `/loop/${options.program.replace(/\\/g, "/")}`,
      ];
      const child = spawn(client.binary, args, { env: client.env, stdio: ["pipe", "pipe", "ignore"], shell: false, windowsHide: true });
      let stopping: Promise<void> | null = null;
      /** Parada direcionada a ESTE contêiner (pelo nome único), repetida enquanto falhar. */
      const stop = (): void => {
        stopping ??= (async () => {
          const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
          while (Date.now() < deadline) {
            const killed = await dockerCall(["kill", name], CONFIRM_TIMEOUT_MS);
            if (killed.status === 0 || /no such (object|container)|is not running/i.test(killed.stderr)) break;
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
          child.stdin?.destroy();
          child.kill("SIGKILL");
        })();
      };
      const inner = wireLoopChild(child, stop);
      const exitListeners: ((code: number | null) => void)[] = [];
      inner.onExit((code) => {
        void confirmGone(name).then((gone) => {
          rmSync(dir, { recursive: true, force: true });
          // Sem confirmação, o fim NUNCA é informado (o Coordinator fecha como não confirmado).
          if (gone) for (const listener of exitListeners) listener(code);
        });
      });
      return Object.freeze({
        pid: undefined,
        send: (message: Parameters<LoopHandle["send"]>[0]) => inner.send(message),
        onLine: (listener: (line: string | null) => void) => inner.onLine(listener),
        onExit(listener: (code: number | null) => void): void {
          exitListeners.push(listener);
        },
        kill: () => inner.kill(),
      });
    },
  });
}
