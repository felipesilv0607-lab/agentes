/**
 * Sandbox Runner com Docker (ADR 0004, seção 6; ADR 0005, P4; Bloco 6).
 *
 * DESLIGADO POR PADRÃO: `runInSandbox` recusa sem `enabled: true`, e nenhum
 * código de produção do runtime o chama (nenhuma rota, nenhum executor). Só os
 * testes de integração opcionais (`npm run test:sandbox`) o ligam, em ambiente
 * descartável.
 *
 * Perfil (verificado por sondas reais no Windows 11 + Docker Desktop/WSL2, ver
 * ADR 0006): sem rede; raiz somente leitura; sem capacidades; `no-new-privileges`;
 * usuário não root fixo; limites de memória (sem swap), CPU, processos, arquivos
 * abertos e tempo; `/workspace` e `/tmp` em tmpfs com tamanho fixo (contabilizado
 * na memória do contêiner); sem montagem do host, do socket do Docker ou do
 * repositório; ambiente limpo; sem log do motor (`--log-driver none`).
 *
 * Transporte: o workspace entra por tar no stdin e volta por tar no stdout. Nada
 * produzido pelo agente se materializa no sistema de arquivos do host; o tar de
 * saída é lido pelo leitor estrito (`tar.ts`). A saída do agente (stdout/stderr)
 * fica em `/tmp` dentro do contêiner e é descartada (S16).
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { validExecutionLimits } from "./limits.ts";
import { EXECUTION_LIMIT_CEILINGS } from "./limits.ts";
import type { ExecutionLimits } from "./limits.ts";
import { readTar, TarError } from "./tar.ts";
import type { TarReadLimits, TarReadResult } from "./tar.ts";

export const SANDBOX_LABEL = "agentes.sandbox=1";
/**
 * RV-B-I3: identificador aleatório DESTE processo do runtime e de cada execução, em
 * rótulos do contêiner. Permite rastrear qual instância criou cada recurso. A proteção
 * de OUTRA instância viva na limpeza de órfãos vem da idade mínima (ver
 * `ORPHAN_MIN_AGE_SECONDS`), não do rótulo (revisão M1, achado 3: comentário corrigido).
 */
export const SANDBOX_INSTANCE = randomUUID();
export const INSTANCE_LABEL_KEY = "agentes.instance";
export const RUN_LABEL_KEY = "agentes.run";
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const SANDBOX_UID = 10001;
const IMAGE_PATTERN = /^[a-z0-9][a-z0-9._/-]{0,127}@sha256:[0-9a-f]{64}$/;
const ARG_PATTERN = /^[\x20-\x7e]{0,512}$/;

/** Mesmo formato e mesmos tetos dos limites aprovados (`./limits.ts`, RV-B-M2 c). */
export type SandboxLimits = ExecutionLimits;

/** Valores iniciais da ADR 0004, seção 6.2 (medidos com I14–I17). */
export const DEFAULT_SANDBOX_LIMITS: SandboxLimits = Object.freeze({ cpus: 1, memoryMiB: 1024, pids: 256, timeoutSeconds: 600, workspaceMiB: 512 });

export interface SandboxRequest {
  /** Trava explícita: sem `true`, nada é executado. */
  readonly enabled: boolean;
  /** Imagem fixada por digest (`nome@sha256:...`), já presente localmente (sem pull). */
  readonly image: string;
  /** Workspace em tar (gerado por `writeTar`). */
  readonly input: Buffer;
  /** Comando como lista de argumentos (sem shell do host); vem da lista fechada de ferramentas. */
  readonly command: readonly string[];
  readonly limits: SandboxLimits;
  readonly maxOutputBytes: number;
  readonly readLimits: TarReadLimits;
  /**
   * Cancelamento (M1, 2026-12-23): ao abortar, o runner para ESTE contêiner pelo id
   * (`docker kill <id>`; nunca `prune`, nunca rótulo amplo) e confirma no motor que ele
   * não está mais em execução antes de responder `cancelled`.
   */
  readonly signal?: AbortSignal;
}

export type SandboxStatus = "completed" | "agent-failed" | "timeout" | "memory-limit" | "output-too-large" | "invalid-output" | "engine-failed" | "cancelled";

/**
 * Parada pedida por cancelamento: `confirmed` só quando o motor informou que o contêiner
 * não está em execução (ou ele nunca chegou a existir); `unconfirmed` quando o motor não
 * respondeu, falhou ou ainda o mostra em execução. Nunca é presumida.
 */
export type SandboxStop = "not-requested" | "confirmed" | "unconfirmed";
/** Remoção do contêiner conferida no motor depois do `rm --force`. */
export type SandboxRemoval = "confirmed" | "unconfirmed" | "not-created";

export interface SandboxResult {
  readonly status: SandboxStatus;
  /** Código de saída do agente informado pelo wrapper (dado não confiável; só diagnóstico). */
  readonly agentExitCode: number | null;
  /** Presente só em `completed`/`agent-failed` com tar válido. */
  readonly output: TarReadResult | null;
  readonly durationMs: number;
  readonly stop: SandboxStop;
  readonly removal: SandboxRemoval;
}

/** Tempo para cada consulta de confirmação ao motor (estado e remoção). */
export const CONFIRM_TIMEOUT_MS = 15_000;

export class SandboxError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "SandboxError";
    this.code = code;
  }
}

/**
 * Wrapper (PID 1 do contêiner; SIGKILL vindo de dentro do namespace não o
 * atinge): extrai o workspace, roda o agente com tempo-limite e saída
 * descartada, encerra todos os processos restantes do usuário e devolve o
 * workspace em tar ENQUADRADO por um nonce.
 *
 * Por que o enquadramento (achado da revisão de 2026-12-17, provado no motor
 * real): o agente roda com o MESMO uid do PID 1 e, enquanto roda, alcança os
 * pipes originais de stdout/stderr do wrapper por `/proc/1/fd/*` (o `ash` os
 * guarda em descritores altos durante o redirecionamento). Assim ele consegue
 * escrever bytes ANTES da saída real. O nonce é lido do kernel só DEPOIS de
 * `kill -9 -1` (builtin `read`, sem processo novo), então nenhum processo do
 * agente o conhece: a saída só é aceita se começar com `AGENTES-BEGIN <nonce>`
 * e terminar com `AGENTES-END <nonce> <código>`. Qualquer prefixo injetado
 * invalida a saída. O código de saída do agente vem só desse trailer.
 */
export const WRAPPER = [
  "set -eu",
  "tar -x -o -C /workspace -f -",
  "cd /workspace",
  "set +e",
  't="$1"; shift',
  // Revisão de 2026-12-23: o enquadramento (nonce, código, indicador `to`) depende de o agente,
  // com o mesmo uid, não alcançar a memória do PID 1. Com Yama `ptrace_scope` 0 isso não vale:
  // recusa antes de iniciar o agente (74 → engine-failed). O `read` do BusyBox devolve 1 neste
  // arquivo do procfs mesmo lendo o valor: vale só o valor (ausente/vazio → 0 → recusa).
  'y=0; read -r y </proc/sys/kernel/yama/ptrace_scope; [ "${y:-0}" -ge 1 ] 2>/dev/null || exit 74',
  "read -r u0 _ </proc/uptime || exit 73",
  'timeout -s KILL "$t" "$@" </dev/null >/tmp/agent.log 2>&1',
  "code=$?",
  "read -r u1 _ </proc/uptime || exit 73",
  "kill -9 -1 2>/dev/null",
  // SIGKILL é assíncrono: espera todo processo do agente virar zumbi (descritores
  // já fechados) antes de abrir o quadro, para que nenhuma escrita já em curso no
  // kernel caia depois do início (achado P1 da re-revisão). O estado vem depois do
  // ÚLTIMO ") " do stat (o nome do processo pode conter ") Z "). Até ~5 s.
  "i=0",
  "while :; do",
  "  alive=0",
  "  for p in /proc/[0-9]*; do",
  '    [ "${p#/proc/}" = 1 ] && continue',
  '    read -r s <"$p/stat" 2>/dev/null || continue',
  '    case "${s##*) }" in Z*|X*) ;; *) alive=1 ;; esac',
  "  done",
  '  [ "$alive" = 0 ] && break',
  "  i=$((i+1)); [ \"$i\" -gt 100 ] && exit 72",
  "  sleep 0.05",
  "done",
  // RV-B-L2: o agente (mesmo uid) pode ter tirado a leitura; o dono sempre a devolve.
  "chmod -R u+rwX /workspace 2>/dev/null",
  // RV-B-L2: `timeout` só se o `timeout` do wrapper disparou (centésimos de /proc/uptime lidos pelo PID 1).
  'to=0; [ "$code" = 137 ] && [ $(( ${u1%.*}${u1#*.} - ${u0%.*}${u0#*.} )) -ge $(( t * 100 )) ] && to=1',
  "read -r n </proc/sys/kernel/random/uuid || exit 71",
  "printf 'AGENTES-BEGIN %s\\n' \"$n\"",
  "tar -c -C /workspace -f - . || exit 70",
  "printf '\\nAGENTES-END %s %s %s\\n' \"$n\" \"$code\" \"$to\"",
].join("\n");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FRAME_BEGIN = new RegExp(`^AGENTES-BEGIN (${UUID})\\n`);
const FRAME_END = new RegExp(`\\nAGENTES-END (${UUID}) (\\d{1,3}) ([01])\\n$`);

/**
 * Valida o enquadramento da saída do wrapper (função pura). Devolve `null` se
 * houver qualquer byte antes do início, nonce diferente entre início e fim,
 * trailer ausente ou código fora de 0–255.
 */
export function parseFramedOutput(stdout: Buffer): { readonly exitCode: number; readonly timedOut: boolean; readonly tar: Buffer } | null {
  // latin1: um caractere por byte, então os índices do texto são índices do buffer.
  const begin = FRAME_BEGIN.exec(stdout.subarray(0, 64).toString("latin1"));
  const end = FRAME_END.exec(stdout.subarray(Math.max(0, stdout.length - 96)).toString("latin1"));
  if (begin === null || end === null || begin[1] !== end[1]) return null;
  const exitCode = Number(end[2]);
  if (!Number.isSafeInteger(exitCode) || exitCode > 255) return null;
  const start = begin[0].length;
  const stop = stdout.length - end[0].length;
  if (stop <= start) return null;
  return Object.freeze({ exitCode, timedOut: end[3] === "1", tar: stdout.subarray(start, stop) });
}

/** RV-B-M2 (c): mesmos tetos e regras da aprovação (`./limits.ts`). */
function checkLimits(limits: SandboxLimits): void {
  if (!validExecutionLimits(limits)) throw new SandboxError("invalid-limits");
}

/** Argumentos de `docker create` (função pura; testada sem Docker). */
export function buildCreateArgs(image: string, command: readonly string[], limits: SandboxLimits, runId: string = randomUUID()): string[] {
  if (!IMAGE_PATTERN.test(image)) throw new SandboxError("image-not-pinned");
  if (!RUN_ID.test(runId)) throw new SandboxError("invalid-command");
  if (command.length === 0 || command.length > 32 || command.some((arg) => typeof arg !== "string" || !ARG_PATTERN.test(arg))) throw new SandboxError("invalid-command");
  checkLimits(limits);
  return [
    "create",
    "--pull", "never",
    "--interactive",
    "--network", "none",
    "--read-only",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--user", `${SANDBOX_UID}:${SANDBOX_UID}`,
    "--pids-limit", String(limits.pids),
    "--memory", `${limits.memoryMiB}m`,
    "--memory-swap", `${limits.memoryMiB}m`,
    "--cpus", String(limits.cpus),
    "--ulimit", "nofile=256:256",
    "--ulimit", "core=0",
    "--ipc", "none",
    "--log-driver", "none",
    "--hostname", "sandbox",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m",
    "--tmpfs", `/workspace:rw,nosuid,nodev,size=${limits.workspaceMiB}m,uid=${SANDBOX_UID},gid=${SANDBOX_UID},mode=0700`,
    "--env", "HOME=/tmp",
    "--workdir", "/workspace",
    "--label", SANDBOX_LABEL,
    "--label", `${INSTANCE_LABEL_KEY}=${SANDBOX_INSTANCE}`,
    "--label", `${RUN_LABEL_KEY}=${runId}`,
    "--entrypoint", "sh",
    image,
    "-c", WRAPPER, "sh", String(limits.timeoutSeconds),
    ...command,
  ];
}

/** Ambiente mínimo do cliente Docker (nenhuma variável do usuário além do necessário para achar o motor local). */
function dockerEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "USERPROFILE", "HOME", "ProgramData", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]) {
    const value = process.env[key];
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

/**
 * Contexto fixo `default` (motor local do `DOCKER_HOST`, que não é repassado):
 * um `currentContext` do usuário em `~/.docker/config.json` não redireciona o
 * sandbox para outro motor, inclusive remoto.
 */
const DOCKER_GLOBAL = ["--context", "default"] as const;

/**
 * RV-B-L3: configuração VAZIA do cliente Docker, criada pelo runtime. O
 * `config.json` do usuário poderia injetar `proxies` no ambiente do contêiner
 * (provado em 2026-12-23), além de hooks de plugins e `credsStore`.
 */
let configDir: Promise<string> | undefined;
export function dockerGlobalArgs(dir: string): string[] {
  return ["--config", dir, ...DOCKER_GLOBAL];
}
/**
 * Falha ao criar o diretório → `null` (falha fechada: nenhuma chamada ao motor
 * sem a configuração vazia) e nova tentativa na próxima chamada. Um diretório
 * vazio por processo fica no TEMP (sem conteúdo; risco residual aceito).
 */
async function dockerGlobal(): Promise<string[] | null> {
  configDir ??= mkdtemp(path.join(tmpdir(), "agentes-docker-config-"));
  try {
    return dockerGlobalArgs(await configDir);
  } catch {
    configDir = undefined;
    return null;
  }
}

export interface ProcessResult {
  /** Código de saída; `null` = falha ao iniciar, tempo-limite ou encerrado por sinal. */
  readonly status: number | null;
  readonly stdout: string;
  /** Primeiros 4 KiB do stderr (só para reconhecer respostas do motor, ex.: "No such object"). */
  readonly stderr: string;
  readonly timedOut: boolean;
}

/**
 * Executa um processo SEM bloquear o event loop (nenhuma chamada síncrona no
 * Sandbox Runner). Argumentos como lista, sem shell. No tempo-limite o processo
 * é derrubado (SIGKILL) e o resultado sai com `status: null`; a Promise sempre
 * termina, mesmo que o processo não feche os pipes. stdout acima de `maxBytes`
 * é descartado e o resultado também sai com `status: null` (falha fechada).
 * Exportada SÓ para teste com o próprio `node`, sem Docker: nenhum outro módulo
 * de `apps/runtime/src` pode importá-la (teste em `sandboxRunner.test.ts`, achado B1).
 */
export function runProcess(file: string, args: readonly string[], options: { readonly timeoutMs: number; readonly maxBytes?: number; readonly env?: Record<string, string> }): Promise<ProcessResult> {
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  return new Promise((resolve) => {
    let settled = false;
    let size = 0;
    let overflow = false;
    let timedOut = false;
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let errSize = 0;
    let child: ReturnType<typeof spawn>;
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Object.freeze({ status: overflow || timedOut ? null : status, stdout: Buffer.concat(chunks).toString("utf8"), stderr: Buffer.concat(errChunks).toString("utf8"), timedOut }));
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // já encerrado
      }
      child.stdout?.destroy();
      child.stderr?.destroy();
      finish(null);
    }, options.timeoutMs);
    try {
      child = spawn(file, [...args], { env: options.env ?? dockerEnv(), windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      clearTimeout(timer);
      settled = true;
      resolve(Object.freeze({ status: null, stdout: "", stderr: "", timedOut: false }));
      return;
    }
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        overflow = true;
        return;
      }
      chunks.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (errSize >= 4096) return;
      errChunks.push(chunk.subarray(0, 4096 - errSize));
      errSize += chunk.length;
    });
    child.on("error", () => finish(null));
    child.on("close", (code) => finish(code));
  });
}

/**
 * Caminho ABSOLUTO do cliente Docker, procurado só em diretórios absolutos do
 * PATH (nunca no diretório atual nem em entrada relativa; no Windows, só
 * `docker.exe`, nunca `.com`/`.bat`/`.cmd`). Achado B2 da revisão de 2026-12-17:
 * com `shell: false`, o Windows procuraria primeiro no diretório atual.
 * Ausente → `null` (falha fechada); não guarda o resultado negativo.
 */
let dockerBinary: string | undefined;
function resolveDockerBinary(): string | null {
  if (dockerBinary !== undefined) return dockerBinary;
  const name = process.platform === "win32" ? "docker.exe" : "docker";
  for (const dir of (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":")) {
    if (dir === "" || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, name);
    try {
      if (statSync(candidate).isFile()) {
        dockerBinary = candidate;
        return candidate;
      }
    } catch {
      // não existe neste diretório
    }
  }
  return null;
}

async function docker(args: readonly string[], timeoutMs = 60_000): Promise<ProcessResult> {
  const binary = resolveDockerBinary();
  if (binary === null) return Object.freeze({ status: null, stdout: "", stderr: "", timedOut: false });
  const global = await dockerGlobal();
  if (global === null) return Object.freeze({ status: null, stdout: "", stderr: "", timedOut: false });
  return runProcess(binary, [...global, ...args], { timeoutMs });
}

/**
 * Para o lançador do laço em contêiner (Adendo 4): o MESMO cliente Docker endurecido
 * (binário resolvido no PATH absoluto, configuração vazia, contexto `default`, ambiente
 * mínimo). `null` = motor indisponível (falha fechada).
 */
export async function dockerClient(): Promise<{ readonly binary: string; readonly global: readonly string[]; readonly env: Record<string, string> } | null> {
  const binary = resolveDockerBinary();
  const global = binary === null ? null : await dockerGlobal();
  return binary === null || global === null ? null : Object.freeze({ binary, global, env: dockerEnv() });
}

/** Chamada curta ao motor com o cliente endurecido (tempo-limite obrigatório). */
export const dockerCall = (args: readonly string[], timeoutMs: number): Promise<ProcessResult> => docker(args, timeoutMs);

/** O motor está disponível e a imagem fixada existe localmente (sem pull). */
export async function sandboxAvailable(image: string): Promise<boolean> {
  if (!IMAGE_PATTERN.test(image)) return false;
  // Auditoria de 2026-12-23: imagem com `VOLUME` ganharia volume anônimo gravável apesar de
  // `--read-only` e fora do limite do tmpfs. Só imagem sem volumes declarados é aceita.
  const inspected = await docker(["image", "inspect", "--format", "{{json .Config.Volumes}}", image]);
  return inspected.status === 0 && inspected.stdout.trim() === "null";
}

/**
 * Idade mínima (desde a CRIAÇÃO, como o filtro `until` do motor conta) de um contêiner
 * parado para ser considerado órfão. Precisa passar da vida máxima de uma rodada viva: teto
 * de tempo aprovado (3600 s) + folga do host (30 s) + inspeção e remoção, com margem de
 * 15 min. Com 15 min (revisão cruzada B1), um contêiner de OUTRA instância viva criado há
 * mais tempo e recém-encerrado era removido antes da inspeção (revisão M1, achado 3, reproduzido).
 */
export const ORPHAN_MIN_AGE_SECONDS = EXECUTION_LIMIT_CEILINGS.timeoutSeconds + 30 + 15 * 60;

/**
 * S18 + RV-B-I3: remove contêineres do sandbox que sobraram (reinício do runtime).
 * `docker container prune` só remove contêineres PARADOS; o filtro `until` exige idade
 * mínima, para não remover o contêiner `created` (entre create e start) ou `exited`
 * (antes do inspect) de outra instância viva (revisão cruzada B1). Contêiner em execução,
 * pausado ou reiniciando nunca é tocado (este runtime não pausa nem usa política de
 * reinício). Retorna quantas remoções o motor confirmou.
 */
export async function removeOrphanSandboxes(minAgeSeconds: number = ORPHAN_MIN_AGE_SECONDS): Promise<number> {
  if (!Number.isSafeInteger(minAgeSeconds) || minAgeSeconds < 0 || minAgeSeconds > 7 * 24 * 3600) throw new SandboxError("invalid-command");
  const pruned = await docker(["container", "prune", "--force", "--filter", `label=${SANDBOX_LABEL}`, "--filter", `until=${minAgeSeconds}s`]);
  if (pruned.status !== 0) throw new SandboxError("engine-unavailable");
  return pruned.stdout.split(/\r?\n/).filter((line) => /^[0-9a-f]{64}$/.test(line.trim())).length;
}

/** `running` = o motor informou em execução; `stopped`; `unknown` = sem resposta confiável. */
async function containerRunning(id: string): Promise<"running" | "stopped" | "unknown"> {
  const state = await docker(["inspect", "--format", "{{.State.Running}}", id], CONFIRM_TIMEOUT_MS);
  if (state.status !== 0) return "unknown";
  const text = state.stdout.trim();
  return text === "false" ? "stopped" : text === "true" ? "running" : "unknown";
}

/** Remoção conferida: o motor precisa responder que o objeto não existe mais. */
async function removeAndConfirm(id: string): Promise<SandboxRemoval> {
  // Prazo curto: a parada inteira cabe na confirmação do Coordinator (revisão M1, achado 5).
  await docker(["rm", "--force", "--volumes", id], CONFIRM_TIMEOUT_MS);
  const check = await docker(["inspect", "--format", "{{.Id}}", id], CONFIRM_TIMEOUT_MS);
  return check.status !== 0 && !check.timedOut && /no such (object|container)/i.test(check.stderr) ? "confirmed" : "unconfirmed";
}

export async function runInSandbox(request: SandboxRequest): Promise<SandboxResult> {
  if (request.enabled !== true) throw new SandboxError("execution-disabled");
  // Valida imagem, comando e limites ANTES de qualquer chamada ao motor (lança SandboxError).
  buildCreateArgs(request.image, request.command, request.limits);
  if (!Number.isSafeInteger(request.maxOutputBytes) || request.maxOutputBytes <= 0) throw new SandboxError("invalid-limits");
  const signal = request.signal;
  const isAborted = (): boolean => signal?.aborted === true;
  const started = Date.now();
  const cancelledEarly = (): SandboxResult => Object.freeze({ status: "cancelled", agentExitCode: null, output: null, durationMs: Date.now() - started, stop: "confirmed", removal: "not-created" });
  // Cancelado antes de existir contêiner: nada a parar.
  if (isAborted()) return cancelledEarly();
  if (!(await sandboxAvailable(request.image))) throw new SandboxError("image-unavailable");
  if (isAborted()) return cancelledEarly();
  const runId = randomUUID();
  const created = await docker(buildCreateArgs(request.image, request.command, request.limits, runId));
  const id = created.stdout.trim();
  if (created.status !== 0 || !/^[0-9a-f]{64}$/.test(id)) {
    // `create` expirou ou falhou, mas o motor pode tê-lo concluído: remove pelo rótulo
    // EXCLUSIVO desta execução (nunca rótulo amplo) (revisão M1, achado 6).
    const listed = await docker(["ps", "--all", "--quiet", "--no-trunc", "--filter", `label=${RUN_LABEL_KEY}=${runId}`], CONFIRM_TIMEOUT_MS);
    for (const leftover of listed.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[0-9a-f]{64}$/.test(line))) await docker(["rm", "--force", "--volumes", leftover], CONFIRM_TIMEOUT_MS);
    throw new SandboxError("engine-failed");
  }

  let outcome: Omit<SandboxResult, "removal">;
  try {
    outcome = await runCreated(request, id, started);
  } catch (error) {
    // Falha inesperada: remoção ainda tentada (contêiner rotulado; órfão removido depois, S18).
    await docker(["rm", "--force", "--volumes", id]);
    throw error;
  }
  // Remoção sempre tentada E conferida; se o motor não responder, o contêiner rotulado é removido depois por removeOrphanSandboxes (S18).
  const removal = await removeAndConfirm(id);
  // Contêiner REMOVIDO (confirmado pelo motor) não está em execução: a parada fica confirmada
  // mesmo se o `kill` chegou antes de o motor iniciá-lo (revisão M1, achado 1).
  const stop = outcome.status === "cancelled" && removal === "confirmed" ? "confirmed" : outcome.stop;
  return Object.freeze({ ...outcome, stop, removal });
}

async function runCreated(request: SandboxRequest, id: string, started: number): Promise<Omit<SandboxResult, "removal">> {
  const signal = request.signal;
  // Abortado entre `create` e `start`: o contêiner nunca rodou (estado `created`).
  if (signal?.aborted === true) {
    const state = await containerRunning(id);
    return Object.freeze({ status: "cancelled", agentExitCode: null, output: null, durationMs: Date.now() - started, stop: state === "stopped" ? "confirmed" : "unconfirmed" });
  }
  {
    const global = await dockerGlobal();
    const run = await new Promise<{ stdout: Buffer; overflow: boolean; timedOut: boolean; spawnFailed: boolean; forced: boolean; cancelled: boolean }>((resolve) => {
      const binary = resolveDockerBinary();
      if (binary === null || global === null) {
        resolve({ stdout: Buffer.alloc(0), overflow: false, timedOut: false, spawnFailed: true, forced: false, cancelled: false });
        return;
      }
      const child = spawn(binary, [...global, "start", "--attach", "--interactive", id], { env: dockerEnv(), windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
      const chunks: Buffer[] = [];
      let size = 0;
      let overflow = false;
      let timedOut = false;
      let forced = false;
      let cancelled = false;
      let settled = false;
      let guard: NodeJS.Timeout | undefined;
      const finish = (spawnFailed: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (guard !== undefined) clearTimeout(guard);
        signal?.removeEventListener("abort", onAbort);
        resolve({ stdout: spawnFailed || forced || cancelled ? Buffer.alloc(0) : Buffer.concat(chunks), overflow, timedOut, spawnFailed, forced, cancelled });
      };
      // Encerramento ASSÍNCRONO (nunca bloqueia o event loop dentro de handler de
      // stream). Se o cliente Docker não terminar em 15 s (motor travado ou
      // `docker kill` falhou), o processo local é derrubado e o resultado é
      // `engine-failed`: a Promise sempre termina e o `finally` sempre remove.
      const stop = (): void => {
        if (guard !== undefined) return;
        // `docker kill` com tempo-limite, REPETIDO enquanto falhar: se o abort chegou antes
        // de o motor iniciar o contêiner, o primeiro kill falha ("not running") e o agente
        // rodaria até a guarda (revisão M1, achado 1, reproduzido).
        void (async () => {
          while (!settled) {
            const killed = await docker(["kill", id], 15_000);
            if (killed.status === 0 || settled) return;
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
        })();
        guard = setTimeout(() => {
          forced = true;
          child.kill("SIGKILL");
          child.stdout.destroy();
          child.stderr.destroy();
          finish(false);
        }, 15_000);
      };
      // Cancelamento: mesma parada direcionada ao id (idempotente: `stop` só age uma vez).
      const onAbort = (): void => {
        cancelled = true;
        stop();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      // Abort que chegou entre a conferência anterior e o registro do listener (achado 2).
      if (signal?.aborted === true) onAbort();
      // Limite rígido no host: tempo do agente + folga para extração e coleta.
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, (request.limits.timeoutSeconds + 30) * 1000);
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > request.maxOutputBytes) {
          if (!overflow) {
            overflow = true;
            stop();
          }
          return;
        }
        chunks.push(chunk);
      });
      // stderr do contêiner não é usado (S16; o código do agente vem do trailer com nonce).
      child.stderr.resume();
      child.stdin.on("error", () => {});
      child.on("error", () => finish(true));
      child.on("close", () => finish(false));
      child.stdin.end(request.input);
    });

    const durationMs = Date.now() - started;
    let agentExitCode: number | null = null;
    const done = (status: SandboxStatus, output: TarReadResult | null = null, stopState: SandboxStop = "not-requested"): Omit<SandboxResult, "removal"> => Object.freeze({ status, agentExitCode, output, durationMs, stop: stopState });
    // Cancelado: o resultado do agente é descartado e a parada é CONFERIDA no motor.
    if (run.cancelled) return done("cancelled", null, (await containerRunning(id)) === "stopped" ? "confirmed" : "unconfirmed");
    if (run.spawnFailed || run.forced) return done("engine-failed");
    const state = await docker(["inspect", "--format", "{{.State.OOMKilled}} {{.State.ExitCode}}", id]);
    const [oomText, exitText] = state.stdout.trim().split(" ");
    if (state.status !== 0) return done("engine-failed");
    if (oomText === "true") return done("memory-limit");
    if (run.overflow) return done("output-too-large");
    if (run.timedOut) return done("timeout");
    // 70 = `tar -c` falhou no workspace deixado pelo agente: causa atribuível ao agente, não ao motor.
    if (exitText === "70") return done("invalid-output");
    if (exitText !== "0") return done("engine-failed");
    // Enquadramento com nonce: prefixo injetado pelo agente ou trailer ausente → saída inválida.
    const framed = parseFramedOutput(run.stdout);
    if (framed === null) return done("invalid-output");
    agentExitCode = framed.exitCode;
    let output: TarReadResult;
    try {
      output = readTar(framed.tar, request.readLimits);
    } catch (error) {
      if (error instanceof TarError) return done("invalid-output");
      throw error;
    }
    // `timeout` só pelo indicador do PID 1 (o agente consegue sair com 137 sozinho).
    if (framed.timedOut) return done("timeout");
    return done(agentExitCode === 0 ? "completed" : "agent-failed", output);
  }
}
