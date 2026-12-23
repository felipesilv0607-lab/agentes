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
 * - identidade: hostname opaco; nenhuma variável do host. ATENÇÃO (revisão de Docker, IA):
 *   no nível do contêiner, `/proc/self/mountinfo` mostra o caminho de origem do mount no host
 *   (que inclui o nome da conta); quem impede a leitura é o `--permission` do Node (medido na
 *   sonda Docker). Não é garantia do contêiner;
 * - teto de vida FORA do Node (revisão de processos, M2): o PID 1 do contêiner é um `sh`
 *   supervisor que conta o tempo e mata o laço com SIGKILL no teto; o `--rm` o remove. O
 *   kernel não entrega SIGKILL/SIGTERM ao PID 1 vindos do próprio namespace (sem handler),
 *   então o laço não mata o supervisor; matar os `sleep` da contagem só ACELERA o teto.
 *   (O `timeout` do BusyBox NÃO serve: o vigia é um processo comum que o laço mata — medido.);
 * - id antes do fim: `docker create` (id conhecido) e só depois `docker start --attach`; um
 *   kill durante a criação espera o id e remove ESTE contêiner (revisão de processos, M1);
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
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
/**
 * Teto de vida do contêiner: orçamento de tempo da diretriz Z23 (30 min) + 2 min; o
 * Coordinator para antes. Literal (este módulo não consome o contrato, lista fechada);
 * `loopContainer.test.ts` confere que acompanha o orçamento.
 */
export const LOOP_CONTAINER_LIFETIME_SECONDS = 30 * 60 + 120;
const STAGE_PREFIX = "agentes-loop-";

/**
 * Supervisor (PID 1, `sh` da imagem): stdin repassado explicitamente (o `sh` não interativo
 * daria /dev/null ao processo em segundo plano), contagem por segundos com a parada natural
 * detectada pelo estado em /proc (zumbi = terminou), SIGKILL no teto, código do laço propagado.
 */
export const LOOP_SUPERVISOR = 'L=$1; shift; exec 3<&0; "$@" <&3 3<&- & c=$!; exec 3<&-; n=0; while [ "$n" -lt "$L" ]; do s=$(cut -d" " -f3 "/proc/$c/stat" 2>/dev/null); if [ -z "$s" ] || [ "$s" = Z ]; then break; fi; sleep 1; n=$((n+1)); done; kill -9 "$c" 2>/dev/null; wait "$c"; exit $?';
const CONTAINER_ID = /^[0-9a-f]{64}$/;

export interface ContainerLauncherOptions {
  /** `nome@sha256:<64 hex>` local, sem `VOLUME` (mesma regra do sandbox; sem pull). */
  readonly image: string;
  /** Raiz de onde os módulos são copiados (de quem monta o runtime, nunca do modelo). */
  readonly root: string;
  /** Programa do laço e módulos que ele importa, RELATIVOS a `root`, mesma estrutura. */
  readonly program: string;
  readonly modules: readonly string[];
  /** Teto de vida em segundos (padrão `LOOP_CONTAINER_LIFETIME_SECONDS`; testes usam menos). */
  readonly lifetimeSeconds?: number;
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
  const lifetime = options.lifetimeSeconds ?? LOOP_CONTAINER_LIFETIME_SECONDS;
  if (!Number.isSafeInteger(lifetime) || lifetime < 1 || lifetime > LOOP_CONTAINER_LIFETIME_SECONDS) throw new LoopLaunchError("teto de vida inválido");
  // Diretório de preparo com vírgula ou aspas alteraria a lista de opções do `--mount` (revisão A5).
  if (/[",]/.test(tmpdir())) throw new LoopLaunchError("diretório temporário com caractere inseguro");
  // Preparos que sobraram de runtime morto (revisão de processos, B1): só diretórios reais,
  // com o prefixo exato e mais velhos que o teto de vida (nunca o de uma execução viva).
  for (const entry of readdirSync(tmpdir())) {
    if (!/^agentes-loop-[A-Za-z0-9]{6}$/.test(entry)) continue;
    const full = path.join(tmpdir(), entry);
    try {
      const info = lstatSync(full);
      if (info.isDirectory() && !info.isSymbolicLink() && Date.now() - info.mtimeMs > (LOOP_CONTAINER_LIFETIME_SECONDS + 600) * 1000) rmSync(full, { recursive: true, force: true });
    } catch {
      // concorrente removeu: nada a fazer
    }
  }

  /** Diretório de preparo opaco com CÓPIAS dos módulos (links e não-arquivos recusados). */
  const stage = (): string => {
    const dir = mkdtempSync(path.join(tmpdir(), STAGE_PREFIX));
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

  /** Nenhum contêiner com o rótulo EXCLUSIVO desta execução (remove os que houver). */
  const noneLabelled = async (runId: string): Promise<boolean> => {
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const listed = await dockerCall(["ps", "--all", "--quiet", "--no-trunc", "--filter", `label=${RUN_LABEL_KEY}=${runId}`], CONFIRM_TIMEOUT_MS);
      if (listed.status === 0 && !listed.timedOut) {
        const ids = listed.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => CONTAINER_ID.test(line));
        if (ids.length === 0) return true;
        for (const id of ids) await dockerCall(["rm", "--force", id], CONFIRM_TIMEOUT_MS);
      }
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
      const createArgs = [
        "create", "--rm", "--interactive", "--pull", "never",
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
        "--ulimit", "core=0",
        "--user", `${SANDBOX_UID}:${SANDBOX_UID}`,
        "--log-driver", "none",
        "--no-healthcheck",
        "--mount", `type=bind,source=${dir},target=/loop,readonly,bind-propagation=rprivate`,
        "--workdir", "/loop",
        // PID 1 = supervisor: teto de vida que não depende do Node nem do runtime (M2).
        "--entrypoint", "sh",
        options.image,
        "-c", LOOP_SUPERVISOR, "agentes-supervisor", String(lifetime),
        "node",
        "--permission",
        "--allow-fs-read=/loop",
        `--max-old-space-size=${LOOP_CONTAINER_LIMITS.heapMiB}`,
        "--disallow-code-generation-from-strings",
        "--disable-warning=ExperimentalWarning",
        `/loop/${options.program.replace(/\\/g, "/")}`,
      ];
      const lineListeners: ((line: string | null) => void)[] = [];
      const exitListeners: ((code: number | null) => void)[] = [];
      const pending: Parameters<LoopHandle["send"]>[0][] = [];
      let inner: LoopHandle | null = null;
      let killed = false;
      let reported = false;
      /** Fim informado UMA vez e só depois de o motor confirmar que o contêiner não existe. */
      const finish = (id: string | null, code: number | null): void => {
        void (async () => {
          const gone = id !== null ? await confirmGone(id) : await noneLabelled(runId);
          rmSync(dir, { recursive: true, force: true });
          if (gone && !reported) {
            reported = true;
            for (const listener of exitListeners) listener(code);
          }
        })();
      };
      let stopById: (() => void) | null = null;
      void (async () => {
        const created = await dockerCall(createArgs, CONFIRM_TIMEOUT_MS);
        const id = created.stdout.trim();
        if (created.status !== 0 || !CONTAINER_ID.test(id)) {
          // `create` falhou ou expirou, mas o motor pode tê-lo concluído: remove pelo rótulo EXCLUSIVO.
          return finish(null, null);
        }
        if (killed) return finish(id, null);
        const child = spawn(client.binary, [...client.global, "start", "--attach", "--interactive", id], { env: client.env, stdio: ["pipe", "pipe", "ignore"], shell: false, windowsHide: true });
        let stopping: Promise<void> | null = null;
        /** Parada direcionada a ESTE contêiner (pelo id), repetida enquanto falhar. */
        stopById = (): void => {
          stopping ??= (async () => {
            const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
            while (Date.now() < deadline) {
              const result = await dockerCall(["kill", id], CONFIRM_TIMEOUT_MS);
              if (result.status === 0 || /no such (object|container)|is not running/i.test(result.stderr)) break;
              await new Promise((resolve) => setTimeout(resolve, 200));
            }
            child.stdin?.destroy();
            child.kill("SIGKILL");
          })();
        };
        inner = wireLoopChild(child, stopById);
        inner.onLine((line) => {
          for (const listener of lineListeners) listener(line);
        });
        inner.onExit((code) => finish(id, code));
        for (const message of pending.splice(0)) inner.send(message);
        if (killed) stopById();
      })();
      return Object.freeze({
        pid: undefined,
        send(message: Parameters<LoopHandle["send"]>[0]): void {
          if (killed) return;
          if (inner === null) pending.push(message);
          else inner.send(message);
        },
        onLine: (listener: (line: string | null) => void) => void lineListeners.push(listener),
        onExit: (listener: (code: number | null) => void) => void exitListeners.push(listener),
        kill(): void {
          if (killed) return;
          killed = true;
          pending.length = 0;
          // Ainda criando: o fim vem quando o `create` responder (id conhecido → remoção).
          stopById?.();
        },
      });
    },
  });
}
