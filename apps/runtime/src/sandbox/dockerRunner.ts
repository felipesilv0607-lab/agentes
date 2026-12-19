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
import { statSync } from "node:fs";
import path from "node:path";

import { readTar, TarError } from "./tar.ts";
import type { TarReadLimits, TarReadResult } from "./tar.ts";

export const SANDBOX_LABEL = "agentes.sandbox=1";
export const SANDBOX_UID = 10001;
const IMAGE_PATTERN = /^[a-z0-9][a-z0-9._/-]{0,127}@sha256:[0-9a-f]{64}$/;
const ARG_PATTERN = /^[\x20-\x7e]{0,512}$/;

export interface SandboxLimits {
  readonly cpus: number;
  readonly memoryMiB: number;
  readonly pids: number;
  readonly timeoutSeconds: number;
  readonly workspaceMiB: number;
}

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
}

export type SandboxStatus = "completed" | "agent-failed" | "timeout" | "memory-limit" | "output-too-large" | "invalid-output" | "engine-failed";

export interface SandboxResult {
  readonly status: SandboxStatus;
  /** Código de saída do agente informado pelo wrapper (dado não confiável; só diagnóstico). */
  readonly agentExitCode: number | null;
  /** Presente só em `completed`/`agent-failed` com tar válido. */
  readonly output: TarReadResult | null;
  readonly durationMs: number;
}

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
  'timeout -s KILL "$t" "$@" </dev/null >/tmp/agent.log 2>&1',
  "code=$?",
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
  "read -r n </proc/sys/kernel/random/uuid || exit 71",
  "printf 'AGENTES-BEGIN %s\\n' \"$n\"",
  "tar -c -C /workspace -f - . || exit 70",
  "printf '\\nAGENTES-END %s %s\\n' \"$n\" \"$code\"",
].join("\n");

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FRAME_BEGIN = new RegExp(`^AGENTES-BEGIN (${UUID})\\n`);
const FRAME_END = new RegExp(`\\nAGENTES-END (${UUID}) (\\d{1,3})\\n$`);

/**
 * Valida o enquadramento da saída do wrapper (função pura). Devolve `null` se
 * houver qualquer byte antes do início, nonce diferente entre início e fim,
 * trailer ausente ou código fora de 0–255.
 */
export function parseFramedOutput(stdout: Buffer): { readonly exitCode: number; readonly tar: Buffer } | null {
  // latin1: um caractere por byte, então os índices do texto são índices do buffer.
  const begin = FRAME_BEGIN.exec(stdout.subarray(0, 64).toString("latin1"));
  const end = FRAME_END.exec(stdout.subarray(Math.max(0, stdout.length - 96)).toString("latin1"));
  if (begin === null || end === null || begin[1] !== end[1]) return null;
  const exitCode = Number(end[2]);
  if (!Number.isSafeInteger(exitCode) || exitCode > 255) return null;
  const start = begin[0].length;
  const stop = stdout.length - end[0].length;
  if (stop <= start) return null;
  return Object.freeze({ exitCode, tar: stdout.subarray(start, stop) });
}

const positiveInt = (value: number, max: number): boolean => Number.isSafeInteger(value) && value > 0 && value <= max;

function checkLimits(limits: SandboxLimits): void {
  if (!positiveInt(limits.cpus, 8) || !positiveInt(limits.memoryMiB, 16384) || !positiveInt(limits.pids, 4096) || !positiveInt(limits.timeoutSeconds, 3600) || !positiveInt(limits.workspaceMiB, 4096)) {
    throw new SandboxError("invalid-limits");
  }
  if (limits.workspaceMiB >= limits.memoryMiB) throw new SandboxError("invalid-limits"); // tmpfs conta na memória
}

/** Argumentos de `docker create` (função pura; testada sem Docker). */
export function buildCreateArgs(image: string, command: readonly string[], limits: SandboxLimits): string[] {
  if (!IMAGE_PATTERN.test(image)) throw new SandboxError("image-not-pinned");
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

export interface ProcessResult {
  /** Código de saída; `null` = falha ao iniciar, tempo-limite ou encerrado por sinal. */
  readonly status: number | null;
  readonly stdout: string;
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
    let child: ReturnType<typeof spawn>;
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Object.freeze({ status: overflow || timedOut ? null : status, stdout: Buffer.concat(chunks).toString("utf8"), timedOut }));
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
      resolve(Object.freeze({ status: null, stdout: "", timedOut: false }));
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
    child.stderr?.resume();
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
  if (binary === null) return Object.freeze({ status: null, stdout: "", timedOut: false });
  return runProcess(binary, [...DOCKER_GLOBAL, ...args], { timeoutMs });
}

/** O motor está disponível e a imagem fixada existe localmente (sem pull). */
export async function sandboxAvailable(image: string): Promise<boolean> {
  if (!IMAGE_PATTERN.test(image)) return false;
  return (await docker(["image", "inspect", "--format", "{{.Id}}", image])).status === 0;
}

/** S18: remove contêineres do sandbox que sobraram (reinício do runtime). Retorna quantos. */
export async function removeOrphanSandboxes(): Promise<number> {
  const list = await docker(["ps", "--all", "--quiet", "--filter", `label=${SANDBOX_LABEL}`]);
  if (list.status !== 0) throw new SandboxError("engine-unavailable");
  const ids = list.stdout.split(/\s+/).filter((id) => /^[0-9a-f]{12,64}$/.test(id));
  // Conta só remoções confirmadas (achado B3). Chamar apenas na inicialização, antes de a fila aceitar trabalho:
  // removeria também um contêiner em execução.
  let removed = 0;
  for (const id of ids) if ((await docker(["rm", "--force", "--volumes", id])).status === 0) removed += 1;
  return removed;
}

export async function runInSandbox(request: SandboxRequest): Promise<SandboxResult> {
  if (request.enabled !== true) throw new SandboxError("execution-disabled");
  const args = buildCreateArgs(request.image, request.command, request.limits);
  if (!Number.isSafeInteger(request.maxOutputBytes) || request.maxOutputBytes <= 0) throw new SandboxError("invalid-limits");
  if (!(await sandboxAvailable(request.image))) throw new SandboxError("image-unavailable");
  const started = Date.now();
  const created = await docker(args);
  const id = created.stdout.trim();
  if (created.status !== 0 || !/^[0-9a-f]{64}$/.test(id)) throw new SandboxError("engine-failed");

  try {
    const run = await new Promise<{ stdout: Buffer; overflow: boolean; timedOut: boolean; spawnFailed: boolean; forced: boolean }>((resolve) => {
      const binary = resolveDockerBinary();
      if (binary === null) {
        resolve({ stdout: Buffer.alloc(0), overflow: false, timedOut: false, spawnFailed: true, forced: false });
        return;
      }
      const child = spawn(binary, [...DOCKER_GLOBAL, "start", "--attach", "--interactive", id], { env: dockerEnv(), windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
      const chunks: Buffer[] = [];
      let size = 0;
      let overflow = false;
      let timedOut = false;
      let forced = false;
      let settled = false;
      let guard: NodeJS.Timeout | undefined;
      const finish = (spawnFailed: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (guard !== undefined) clearTimeout(guard);
        resolve({ stdout: spawnFailed || forced ? Buffer.alloc(0) : Buffer.concat(chunks), overflow, timedOut, spawnFailed, forced });
      };
      // Encerramento ASSÍNCRONO (nunca bloqueia o event loop dentro de handler de
      // stream). Se o cliente Docker não terminar em 15 s (motor travado ou
      // `docker kill` falhou), o processo local é derrubado e o resultado é
      // `engine-failed`: a Promise sempre termina e o `finally` sempre remove.
      const stop = (): void => {
        if (guard !== undefined) return;
        // `docker kill` também com tempo-limite (nunca fica órfão).
        void docker(["kill", id], 15_000);
        guard = setTimeout(() => {
          forced = true;
          child.kill("SIGKILL");
          child.stdout.destroy();
          child.stderr.destroy();
          finish(false);
        }, 15_000);
      };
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
    const done = (status: SandboxStatus, output: TarReadResult | null = null): SandboxResult => Object.freeze({ status, agentExitCode, output, durationMs });
    if (run.spawnFailed || run.forced) return done("engine-failed");
    const state = await docker(["inspect", "--format", "{{.State.OOMKilled}} {{.State.ExitCode}}", id]);
    const [oomText, exitText] = state.stdout.trim().split(" ");
    if (state.status !== 0) return done("engine-failed");
    if (oomText === "true") return done("memory-limit");
    if (run.overflow) return done("output-too-large");
    if (run.timedOut) return done("timeout");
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
    // 137 = encerrado por SIGKILL do `timeout` interno (limite de tempo do agente).
    if (agentExitCode === 137) return done("timeout");
    return done(agentExitCode === 0 ? "completed" : "agent-failed", output);
  } finally {
    // Remoção sempre tentada; se o motor não responder, o contêiner rotulado é removido depois por removeOrphanSandboxes (S18).
    await docker(["rm", "--force", "--volumes", id]);
  }
}
