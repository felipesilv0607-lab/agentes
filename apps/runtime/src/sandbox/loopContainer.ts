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
import { chmodSync, closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LoopLaunchError, wireLoopChild } from "../execution/loopProcess.ts";
import type { LoopHandle, LoopIsolation, LoopLauncher } from "../execution/loopProcess.ts";
import { CONFIRM_TIMEOUT_MS, dockerCall, dockerClient, INSTANCE_LABEL_KEY, RUN_LABEL_KEY, SANDBOX_INSTANCE, SANDBOX_LABEL, SANDBOX_UID, sandboxAvailable } from "./dockerRunner.ts";

/**
 * TETO do que este lançador pode declarar (medido no Docker real, `loopContainer.docker.ts`).
 * A isolação EFETIVA de cada lançador é o "e" deste teto com a sondagem real do ambiente
 * (`probeLoopIsolation`, na fábrica): nada é declarado só por constante.
 */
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

/** Único bind do laço: o diretório de preparo, SOMENTE LEITURA (o laço e a sondagem usam o mesmo). */
export const loopMountArg = (dir: string): string => `type=bind,source=${dir},target=/loop,readonly,bind-propagation=rprivate`;

/** Endurecimento comum ao laço e à sondagem (a sondagem mede EXATAMENTE estas opções). */
export const LOOP_HARDENING_ARGS: readonly string[] = Object.freeze([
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
]);

/**
 * Sondagem (PID 1 = este `sh`): interfaces ATIVAS (IFF_UP) além de `lo` — as de reserva do
 * kernel (tunl0, sit0…) ficam inativas —, capacidades efetivas, no_new_privs, modo seccomp,
 * socket do Docker, usuário, PID próprio (1 = namespace de PID próprio) e a opção `ro` da
 * montagem `/` (não a permissão do usuário: revisão de 2026-12-23, achado 1). Ilegível →
 * valor vazio → não isolado. Uma linha `chave=valor` por item; nada do host é impresso.
 * Mede um contêiner com o MESMO endurecimento e o MESMO bind somente leitura de `/loop` (diretório
 * vazio próprio; revisão da PR #4, M1), uma vez por fábrica (reconfiguração posterior do motor
 * não é medida de novo: residual documentado).
 */
export const LOOP_ISOLATION_PROBE = 'c=0; if [ -r /sys/class/net/lo/flags ]; then for f in /sys/class/net/*; do n=${f##*/}; [ "$n" = lo ] && continue; fl=$(cat "$f/flags" 2>/dev/null) || { c=; break; }; [ $((fl & 1)) -ne 0 ] && c=$((c+1)); done; else c=; fi; echo "ifaces=$c"; echo "capeff=$(sed -n "s/^CapEff:[[:space:]]*//p" /proc/self/status)"; echo "nnp=$(sed -n "s/^NoNewPrivs:[[:space:]]*//p" /proc/self/status)"; echo "seccomp=$(sed -n "s/^Seccomp:[[:space:]]*//p" /proc/self/status)"; if [ -e /var/run/docker.sock ] || [ -e /run/docker.sock ]; then echo sock=1; else echo sock=0; fi; echo "uid=$(id -u)"; echo "self=$$"; if [ "$(awk \'$2=="/"{split($4,o,",");r=o[1]} END{print r}\' /proc/self/mounts 2>/dev/null)" = ro ]; then echo rootro=1; else echo rootro=0; fi; if [ "$(awk \'$2=="/loop"{split($4,o,",");r=o[1]} END{print r}\' /proc/self/mounts 2>/dev/null)" = ro ]; then echo loopro=1; else echo loopro=0; fi';

const NOT_ISOLATED: LoopIsolation = Object.freeze({ filesystem: false, childProcesses: false, workers: false, network: false, signals: false });
const PROBE_KEYS = ["ifaces", "capeff", "nnp", "seccomp", "sock", "uid", "self", "rootro", "loopro"] as const;

/**
 * Interpreta a saída da sondagem. Estrito: cada chave exatamente uma vez, nada além delas;
 * qualquer desvio → nada isolado (falha fechada). O resultado nunca passa do teto.
 */
export function parseIsolationProbe(stdout: string): LoopIsolation {
  const values = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (line === "") continue;
    const match = /^([a-z]+)=([0-9a-f]*)$/.exec(line);
    if (match === null || values.has(match[1] as string) || !(PROBE_KEYS as readonly string[]).includes(match[1] as string)) return NOT_ISOLATED;
    values.set(match[1] as string, match[2] as string);
  }
  if (values.size !== PROBE_KEYS.length) return NOT_ISOLATED;
  const get = (key: (typeof PROBE_KEYS)[number]): string => values.get(key) as string;
  const confined = /^0+$/.test(get("capeff")) && get("nnp") === "1" && get("seccomp") === "2";
  const ownPidNamespace = get("self") === "1";
  const measured: LoopIsolation = {
    filesystem: confined && get("rootro") === "1" && get("loopro") === "1" && get("sock") === "0" && get("uid") === String(SANDBOX_UID),
    childProcesses: confined && ownPidNamespace,
    workers: confined && ownPidNamespace,
    network: get("ifaces") === "0",
    signals: confined && ownPidNamespace,
  };
  const ceiling = CONTAINER_LAUNCHER_ISOLATION;
  return Object.freeze({
    filesystem: ceiling.filesystem && measured.filesystem,
    childProcesses: ceiling.childProcesses && measured.childProcesses,
    workers: ceiling.workers && measured.workers,
    network: ceiling.network && measured.network,
    signals: ceiling.signals && measured.signals,
  });
}

type DockerCall = typeof dockerCall;

/**
 * Remove os contêineres do filtro e só confirma depois de vê-los AUSENTES em leituras seguidas
 * por pelo menos `quietMs`. Revisão da PR #4, P8 (observado em 2026-12-23): com o motor lento, o
 * `docker run` da sondagem passou do tempo-limite, o `rm` único rodou ANTES de o motor criar o
 * contêiner, e ele ficou "Created". "No such container" logo após um tempo-limite quer dizer
 * "ainda não criado", não "removido". Leitura que falha ou com saída inesperada nunca confirma.
 */
export async function sweepContainers(filters: readonly string[], call: DockerCall = dockerCall, timeoutMs = CONFIRM_TIMEOUT_MS, quietMs = 2_000, pauseMs = 250): Promise<boolean> {
  // Revisão cruzada (M1): nunca uma varredura ampla. Só com o rótulo DESTA instância ou com o nome
  // EXATO de uma sondagem; filtro vazio ou alheio removeria contêineres de outras instâncias.
  const ownInstance = filters.includes(`label=${INSTANCE_LABEL_KEY}=${SANDBOX_INSTANCE}`);
  const exactProbe = filters.length === 1 && /^name=\^agentes-loop-probe-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\$$/.test(filters[0] ?? "");
  if (!ownInstance && !exactProbe) throw new LoopLaunchError("varredura de contêineres sem escopo desta instância");
  const deadline = Date.now() + timeoutMs;
  let emptySince: number | null = null;
  while (Date.now() < deadline) {
    // L4: cada chamada usa no máximo o tempo que resta (o motor travado não estica a varredura).
    const left = (): number => Math.max(1, deadline - Date.now());
    const listed = await call(["ps", "--all", "--quiet", "--no-trunc", ...filters.flatMap((filter) => ["--filter", filter])], left());
    const lines = listed.stdout.split(/\r?\n/).filter((line) => line !== "");
    if (listed.status !== 0 || listed.timedOut || !lines.every((line) => /^[0-9a-f]{64}$/.test(line))) {
      emptySince = null;
    } else if (lines.length === 0) {
      emptySince ??= Date.now();
      if (Date.now() - emptySince >= quietMs) return true;
    } else {
      emptySince = null;
      for (const id of lines) await call(["rm", "--force", id], left());
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  return false;
}

/** Roda a sondagem num contêiner efêmero com o MESMO endurecimento do laço. Falha → nada isolado. */
export async function probeLoopIsolation(image: string): Promise<LoopIsolation> {
  const name = `agentes-loop-probe-${randomUUID()}`;
  if (/[",]/.test(tmpdir())) return NOT_ISOLATED;
  // Sobras de uma sondagem anterior DESTA instância (só o rótulo desta instância; nunca de outra).
  // L3: só sondagens PARADAS (created/exited; o Docker faz OU entre valores de status e E entre chaves):
  // uma sondagem concorrente em andamento neste processo não é derrubada.
  await sweepContainers(["label=agentes.role=loop-probe", `label=${INSTANCE_LABEL_KEY}=${SANDBOX_INSTANCE}`, "status=created", "status=exited"], dockerCall, CONFIRM_TIMEOUT_MS, 0);
  const dir = stageLoopModules(path.dirname(fileURLToPath(import.meta.url)), [], tmpdir());
  const result = await dockerCall([
    "run", "--rm", "--pull", "never",
    "--name", name,
    "--label", SANDBOX_LABEL,
    "--label", `${INSTANCE_LABEL_KEY}=${SANDBOX_INSTANCE}`,
    "--label", "agentes.role=loop-probe",
    ...LOOP_HARDENING_ARGS,
    "--mount", loopMountArg(dir),
    "--entrypoint", "sh",
    image,
    "-c", LOOP_ISOLATION_PROBE,
  ], CONFIRM_TIMEOUT_MS).finally(() => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Sobra vazia é removida pela limpeza de preparos antigos.
    }
  });
  if (result.status !== 0) {
    // Tempo-limite ou erro: o contêiner pode ter ficado ou ainda vir a ser criado (P8). Remoção
    // pelo nome EXATO (nunca prune), confirmada por ausência estável. A falha fechada não depende disso.
    // Filtro sem a barra: medido no Docker 29 ("^/nome$" não casa).
    await sweepContainers([`name=^${name}$`]);
    return NOT_ISOLATED;
  }
  return parseIsolationProbe(result.stdout);
}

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

const sameEntry = (a: { dev: bigint; ino: bigint }, b: { dev: bigint; ino: bigint }): boolean => a.dev === b.dev && a.ino === b.ino;

/**
 * Diretório de preparo opaco com CÓPIAS dos módulos (TOCTOU, revisão do Adendo 4).
 * Origem: `lstat` → abre → `fstat` do descritor tem de ser o MESMO arquivo comum, com um só
 * vínculo e identidade não nula → o caminho real do CAMINHO (resolvido de novo depois de abrir;
 * no Linux também o do descritor, via /proc/self/fd) tem de ser exatamente `<raiz real>/<módulo>`.
 * O conteúdo vem do descritor já conferido.
 * Destino: subdiretórios criados por nós dentro do `mkdtemp` novo, caminho real conferido, e
 * arquivo criado com `wx` (exclusivo: nada plantado é seguido nem sobrescrito).
 * Residual (sem `openat` no Node): no Windows, uma troca dupla de componente intermediário
 * entre abrir e resolver o caminho passa (o caminho é resolvido de novo, não o descritor). Exige
 * escrita nos fontes do runtime pelo mesmo usuário — quem tem isso já controla o runtime.
 */
export function stageLoopModules(root: string, files: readonly string[], parent: string = tmpdir()): string {
  for (const file of files) if (!MODULE.test(file)) throw new LoopLaunchError("módulo do laço inválido");
  const realRoot = realpathSync.native(root);
  const dir = mkdtempSync(path.join(parent, STAGE_PREFIX));
  try {
    // mkdtemp cria 0700: no Linux nativo o uid 10001 do contêiner não leria /loop (revisão da
    // PR #4, M2). Só leitura e travessia para os outros; o bind continua somente leitura.
    chmodSync(dir, 0o755);
    const realDir = realpathSync.native(dir);
    for (const file of files) {
      const expected = path.join(realRoot, file);
      const before = lstatSync(expected, { bigint: true });
      if (!before.isFile()) throw new LoopLaunchError("módulo do laço não é arquivo comum");
      const fd = openSync(expected, "r");
      let content: Buffer;
      try {
        const opened = fstatSync(fd, { bigint: true });
        if (!opened.isFile() || !sameEntry(before, opened)) throw new LoopLaunchError("módulo do laço trocado durante o preparo");
        // Hardlink para fora da raiz passaria por todas as conferências de caminho; ino 0 anula a comparação.
        if (opened.nlink !== 1n || opened.ino === 0n) throw new LoopLaunchError("módulo do laço com vínculo múltiplo ou sem identidade");
        if (realpathSync.native(expected) !== expected) throw new LoopLaunchError("caminho do módulo do laço passa por link");
        // No Linux, o caminho do DESCRITOR aberto (não o caminho atual) também tem de conferir.
        if (process.platform === "linux" && readlinkSync(`/proc/self/fd/${fd}`) !== expected) throw new LoopLaunchError("caminho do módulo do laço passa por link");
        content = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
      const target = path.join(realDir, file);
      mkdirSync(path.dirname(target), { recursive: true });
      if (realpathSync.native(path.dirname(target)) !== path.dirname(target)) throw new LoopLaunchError("diretório de preparo alterado");
      writeFileSync(target, content, { flag: "wx" });
    }
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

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

  // Isolação MEDIDA neste ambiente (não declarada): o Coordinator recusa o lançador que não
  // for completamente isolado (`isolation-unavailable`).
  const isolation = await probeLoopIsolation(options.image);

  /** Diretório de preparo opaco com CÓPIAS conferidas dos módulos (`stageLoopModules`). */
  const stage = (): string => stageLoopModules(options.root, files);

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
    isolation,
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
        ...LOOP_HARDENING_ARGS,
        "--mount", loopMountArg(dir),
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
          try {
            rmSync(dir, { recursive: true, force: true });
          } catch {
            // EPERM/EBUSY no Windows: o preparo antigo é removido na próxima fábrica; o fim
            // confirmado ainda é informado (revisão da PR #4, B1).
          }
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
