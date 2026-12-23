/**
 * Sandbox Runner sem Docker (suíte padrão): perfil fixo dos argumentos, trava
 * de execução e validação de entrada. A integração real com Docker fica em
 * `test/sandbox.docker.ts` (`npm run test:sandbox`, opcional e explícita).
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import type { TestContext } from "node:test";

import { buildCreateArgs, DEFAULT_SANDBOX_LIMITS, parseFramedOutput, runInSandbox, runProcess, SandboxError, WRAPPER } from "../src/sandbox/dockerRunner.ts";

const IMAGE = `node@sha256:${"a".repeat(64)}`;
const code = async (fn: () => unknown): Promise<string> => {
  try {
    await fn();
    return "ok";
  } catch (error) {
    return error instanceof SandboxError ? error.code : `inesperado: ${String(error)}`;
  }
};

test("perfil fixo: sem rede, raiz somente leitura, sem capacidades, não root, limites e sem montagem do host", () => {
  const args = buildCreateArgs(IMAGE, ["node", "tool.js"], DEFAULT_SANDBOX_LIMITS);
  const joined = args.join(" ");
  for (const required of [
    "--pull never", "--network none", "--read-only", "--cap-drop ALL", "--security-opt no-new-privileges", "--user 10001:10001",
    "--pids-limit 256", "--memory 1024m", "--memory-swap 1024m", "--cpus 1", "--ipc none", "--log-driver none", "--entrypoint sh",
  ]) assert.ok(joined.includes(required), required);
  assert.ok(args.includes("/workspace:rw,nosuid,nodev,size=512m,uid=10001,gid=10001,mode=0700"));
  for (const forbidden of ["--privileged", "--volume", "-v", "--mount", "--device", "--pid", "--network=host", "--cap-add", "docker.sock", "--env-file", "--userns"]) {
    assert.ok(!args.includes(forbidden), forbidden);
  }
  assert.ok(!/-v\s/.test(joined) && !joined.includes("docker.sock"));
  // Só HOME no ambiente; nenhuma variável do host.
  assert.deepEqual(args.filter((_, i) => args[i - 1] === "--env"), ["HOME=/tmp"]);
  // Imagem, wrapper e comando nas posições esperadas (sem shell do host).
  const at = args.indexOf(IMAGE);
  assert.deepEqual(args.slice(at), [IMAGE, "-c", WRAPPER, "sh", "600", "node", "tool.js"]);
});

test("imagem precisa estar fixada por digest; comando e limites são validados", () => {
  for (const image of ["node:24-alpine", "node", `node@sha256:${"a".repeat(63)}`, `--privileged@sha256:${"a".repeat(64)}`, `NODE@sha256:${"a".repeat(64)}`]) {
    assert.throws(() => buildCreateArgs(image, ["true"], DEFAULT_SANDBOX_LIMITS), (error: unknown) => error instanceof SandboxError && error.code === "image-not-pinned", image);
  }
  for (const command of [[], ["a\nb"], ["\u0000"], Array.from({ length: 33 }, () => "x"), ["ação"]]) {
    assert.throws(() => buildCreateArgs(IMAGE, command, DEFAULT_SANDBOX_LIMITS), (error: unknown) => error instanceof SandboxError && error.code === "invalid-command", JSON.stringify(command));
  }
  for (const limits of [
    { ...DEFAULT_SANDBOX_LIMITS, cpus: 0 },
    { ...DEFAULT_SANDBOX_LIMITS, memoryMiB: 1.5 },
    { ...DEFAULT_SANDBOX_LIMITS, timeoutSeconds: 0 },
    { ...DEFAULT_SANDBOX_LIMITS, workspaceMiB: 2048 }, // tmpfs maior que a memória
  ]) {
    assert.throws(() => buildCreateArgs(IMAGE, ["true"], limits), (error: unknown) => error instanceof SandboxError && error.code === "invalid-limits", JSON.stringify(limits));
  }
});

test("execução desligada por padrão: sem enabled === true nada é chamado", async () => {
  const base = { image: IMAGE, input: Buffer.alloc(1024), command: ["true"], limits: DEFAULT_SANDBOX_LIMITS, maxOutputBytes: 1024, readLimits: { maxEntries: 1, maxFileBytes: 1, maxTotalBytes: 1 } };
  assert.equal(await code(() => runInSandbox({ ...base, enabled: false })), "execution-disabled");
  assert.equal(await code(() => runInSandbox({ ...base, enabled: "true" as never })), "execution-disabled");
  assert.equal(await code(() => runInSandbox({ ...base, enabled: true, image: "node:24" })), "image-not-pinned");
});

test("wrapper: agente com saída descartada, tempo-limite por SIGKILL, encerramento de todos os processos e tar no stdout", () => {
  assert.match(WRAPPER, /^set -eu\ntar -x -o -C \/workspace -f -\n/);
  assert.match(WRAPPER, /timeout -s KILL "\$t" "\$@" <\/dev\/null >\/tmp\/agent\.log 2>&1/);
  assert.match(WRAPPER, /kill -9 -1/);
  // Nonce lido do kernel DEPOIS de kill -9 -1, por builtin (sem processo novo); saída enquadrada.
  const lines = WRAPPER.split("\n");
  const kill = lines.indexOf("kill -9 -1 2>/dev/null");
  assert.ok(kill > 0);
  const read = lines.indexOf("read -r n </proc/sys/kernel/random/uuid || exit 71");
  // Entre o kill e o nonce: espera todos os outros processos virarem zumbi (limite → exit 72).
  const wait = lines.slice(kill + 1, read).join("\n");
  assert.match(wait, /for p in \/proc\/\[0-9\]\*; do/);
  assert.match(wait, /case "\$\{s##\*\) \}" in Z\*\|X\*\) ;; \*\) alive=1 ;; esac/);
  assert.match(wait, /exit 72/);
  assert.deepEqual(lines.slice(read), [
    "read -r n </proc/sys/kernel/random/uuid || exit 71",
    "printf 'AGENTES-BEGIN %s\\n' \"$n\"",
    "tar -c -C /workspace -f - . || exit 70",
    "printf '\\nAGENTES-END %s %s %s\\n' \"$n\" \"$code\" \"$to\"",
  ]);
  // RV-B-L2: permissões devolvidas e indicador de tempo-limite calculado pelo PID 1, ambos depois do kill e antes do nonce.
  const between = lines.slice(kill + 1, read);
  assert.ok(between.includes("chmod -R u+rwX /workspace 2>/dev/null"));
  assert.ok(between.some((line) => line.startsWith("to=0; [ \"$code\" = 137 ]")));
  const t0 = lines.indexOf("read -r u0 _ </proc/uptime || exit 73");
  const t1 = lines.indexOf("read -r u1 _ </proc/uptime || exit 73");
  assert.ok(t0 > 0 && t0 < t1 && t1 < kill && lines[t0 + 1]?.startsWith("timeout -s KILL"));
  // Yama conferido pelo PID 1 antes de o agente existir.
  const yama = lines.indexOf('y=0; read -r y </proc/sys/kernel/yama/ptrace_scope; [ "${y:-0}" -ge 1 ] 2>/dev/null || exit 74');
  assert.ok(yama > 0 && yama < t0);
  assert.ok(!/AGENTES-EXIT|>&2/.test(WRAPPER), "nenhum marcador em stderr");
});

test("enquadramento: só aceita saída que começa e termina com o MESMO nonce; prefixo injetado é recusado", () => {
  const n = "0f1e2d3c-4b5a-4968-8778-a1b2c3d4e5f6";
  const other = "11111111-2222-4333-8444-555555555555";
  const tar = Buffer.concat([Buffer.from("conteudo"), Buffer.alloc(1024)]);
  const frame = (begin: string, code: string, end = begin): Buffer =>
    Buffer.concat([Buffer.from(`AGENTES-BEGIN ${begin}\n`), tar, Buffer.from(`\nAGENTES-END ${end} ${code} 0\n`)]);
  const ok = parseFramedOutput(frame(n, "5"));
  assert.ok(ok);
  assert.equal(ok.exitCode, 5);
  assert.deepEqual(ok.tar, tar);
  assert.equal(parseFramedOutput(frame(n, "0"))?.exitCode, 0);
  // Prefixo injetado pelo agente (qualquer byte antes do início).
  assert.equal(parseFramedOutput(Buffer.concat([Buffer.from("x"), frame(n, "0")])), null);
  // Absorção: início falso (o agente não conhece o nonce real) + tar que engole a saída real.
  assert.equal(parseFramedOutput(Buffer.concat([Buffer.from(`AGENTES-BEGIN ${other}\n`), Buffer.alloc(512), frame(n, "0")])), null);
  assert.equal(parseFramedOutput(frame(other, "0", n)), null, "nonce do início difere do fim");
  assert.equal(parseFramedOutput(frame(n, "256")), null);
  assert.equal(parseFramedOutput(frame(n, "-1")), null);
  assert.equal(parseFramedOutput(Buffer.concat([frame(n, "0"), Buffer.from("x")])), null, "bytes depois do trailer");
  assert.equal(parseFramedOutput(Buffer.from(`AGENTES-BEGIN ${n}\n`)), null, "sem trailer");
  assert.equal(parseFramedOutput(Buffer.alloc(0)), null);
  assert.equal(parseFramedOutput(frame(n.toUpperCase(), "0")), null);
  // RV-B-L2: indicador de tempo-limite obrigatório e só 0/1.
  assert.equal(ok.timedOut, false);
  const flagged = (flag: string): Buffer => Buffer.concat([Buffer.from(`AGENTES-BEGIN ${n}\n`), tar, Buffer.from(`\nAGENTES-END ${n} 137 ${flag}\n`)]);
  assert.equal(parseFramedOutput(flagged("1"))?.timedOut, true);
  assert.equal(parseFramedOutput(flagged("2")), null);
  assert.equal(parseFramedOutput(Buffer.concat([Buffer.from(`AGENTES-BEGIN ${n}\n`), tar, Buffer.from(`\nAGENTES-END ${n} 137\n`)])), null, "trailer antigo sem indicador");
});

test("runProcess: nunca bloqueia o event loop, derruba no tempo-limite, limita a saída e falha fechada", async () => {
  const node = process.execPath;
  const env = { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "" };
  // Processo que não termina: tempo-limite derruba e devolve status null; o event loop segue rodando.
  let ticks = 0;
  const ticker = setInterval(() => (ticks += 1), 10);
  const started = Date.now();
  const hung = await runProcess(node, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 300, env });
  clearInterval(ticker);
  assert.equal(hung.status, null);
  assert.equal(hung.timedOut, true);
  assert.ok(Date.now() - started < 5000);
  assert.ok(ticks >= 5, `event loop bloqueado (ticks=${ticks})`);
  // Sucesso normal.
  const ok = await runProcess(node, ["-e", "process.stdout.write('ola')"], { timeoutMs: 10_000, env });
  assert.deepEqual({ status: ok.status, stdout: ok.stdout, timedOut: ok.timedOut }, { status: 0, stdout: "ola", timedOut: false });
  // Código de saída diferente de zero é repassado.
  assert.equal((await runProcess(node, ["-e", "process.exit(3)"], { timeoutMs: 10_000, env })).status, 3);
  // Saída acima do teto: status null (falha fechada) e nada além do teto guardado.
  const big = await runProcess(node, ["-e", "process.stdout.write('x'.repeat(200000))"], { timeoutMs: 10_000, maxBytes: 1000, env });
  assert.equal(big.status, null);
  assert.ok(big.stdout.length <= 1000);
  // Binário inexistente: status null, sem exceção.
  assert.equal((await runProcess("binario-inexistente-agentes", [], { timeoutMs: 5000, env })).status, null);
});

test("runProcess não é usado por nenhum outro módulo do runtime (executor genérico fica restrito ao runner)", () => {
  const root = path.resolve(import.meta.dirname, "../src");
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts") && !full.endsWith(path.join("sandbox", "dockerRunner.ts")) && /\brunProcess\b/.test(readFileSync(full, "utf8"))) offenders.push(full);
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});

// ADR 0006, D6 (autorizado em 2026-12-17: somente teste, sem executor e sem execução real).
// Uma instância NOVA do runner é importada com `node:child_process` substituído só para ela
// (`module.registerHooks`): o "cliente Docker" é simulado em memória, nada é executado e o
// código do runner não muda. Simula o pior caso de D6: o cliente ignora SIGKILL e nunca fecha,
// e o próprio `docker kill` trava. Os relógios são simulados (`mock.timers`).
// ATENÇÃO: estes testes trocam `process.env.PATH`. Não ative concorrência neste arquivo e não
// chame `sandboxAvailable`/`runInSandbox` na instância REAL do runner (importada no topo): o
// cache do caminho do cliente poderia capturar o binário falso.
interface FakeChild extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  kill(signal?: string): boolean;
}
interface FakeDocker {
  calls: string[][];
  signals: string[];
  start: FakeChild | null;
  files: string[];
  prefixes: string[];
}
const CONTAINER_ID = "c".repeat(64);

interface FakeOptions {
  /** O cliente de `start` fecha quando recebe `docker kill` (caminho feliz). */
  readonly killCloses?: boolean;
  /** Resposta de `docker inspect`; ausente = trava. */
  readonly inspect?: string;
  /** `Config.Volumes` da imagem em JSON; ausente = `null` (sem volumes). */
  readonly volumes?: string;
  /** Saída de `docker container prune`. */
  readonly prune?: string;
  /** `false` = o motor ainda mostra o contêiner depois do `rm` (remoção não confirmada). */
  readonly removed?: boolean;
  /** Resposta de `inspect {{.State.Running}}` (`true`/`false`/`erro`); ausente = trava. */
  readonly running?: string;
  /** Código de saída de cada `docker kill` (sem `killCloses`); ausente = trava. */
  readonly killReply?: () => number;
  /** Chamado DENTRO do spawn de `docker start` (antes de o runner registrar o listener). */
  readonly onStartSpawn?: () => void;
  /** stderr da confirmação de remoção com status 1 (ex.: motor fora do ar); ausente = "No such object". */
  readonly removedStderr?: string;
  /** Chamado quando o `docker create` responde (para abortar entre create e start). */
  readonly onCreate?: () => void;
}

async function loadRunnerWithFakeDocker(t: TestContext, startBehavior: (child: FakeChild) => void, options: FakeOptions = {}): Promise<{ runner: typeof import("../src/sandbox/dockerRunner.ts"); fake: FakeDocker }> {
  const fake: FakeDocker = { calls: [], signals: [], start: null, files: [], prefixes: [] };
  const fakeSpawn = (file: string, args: readonly string[]): FakeChild => {
    fake.files.push(file);
    fake.prefixes.push(`${args[0]} ${path.basename(String(args[1])).replace(/[^-]+$/, "")} ${args[2]} ${args[3]}`);
    const cmd = args.slice(4); // depois de `--config <vazio> --context default`
    fake.calls.push(cmd);
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }) as FakeChild;
    child.kill = (signal?: string) => {
      fake.signals.push(`${cmd[0]}:${signal}`);
      return true; // ignora o sinal: nunca fecha
    };
    child.stdin.resume();
    const reply = (stdout: string, code: number, stderr = "") => setImmediate(() => {
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      child.emit("close", code);
    });
    if (cmd[0] === "image") reply(cmd.includes("{{json .Config.Volumes}}") ? `${options.volumes ?? "null"}\n` : "sha256:imagem\n", 0);
    else if (cmd[0] === "create") {
      reply(`${CONTAINER_ID}\n`, 0);
      options.onCreate?.(); // antes de o motor responder: o runner vê o abort logo depois do create
    }
    else if (cmd[0] === "rm") reply("", 0);
    else if (cmd[0] === "container" && cmd[1] === "prune") reply(options.prune ?? "", 0);
    // Confirmação da remoção (M1): por padrão o motor responde que o objeto não existe mais.
    else if (cmd[0] === "inspect" && cmd[2] === "{{.Id}}") {
      if (options.removedStderr !== undefined) reply("", 1, options.removedStderr);
      else if (options.removed !== false) reply("", 1, `Error: No such object: ${CONTAINER_ID}\n`);
      else reply(`${CONTAINER_ID}\n`, 0);
    }
    else if (cmd[0] === "inspect" && cmd[2] === "{{.State.Running}}" && options.running !== undefined) reply(`${options.running}\n`, options.running === "erro" ? 1 : 0);
    else if (cmd[0] === "inspect" && cmd[2] !== "{{.State.Running}}" && options.inspect !== undefined) reply(`${options.inspect}\n`, 0);
    else if (cmd[0] === "kill" && options.killCloses === true) {
      reply("", 0);
      setImmediate(() => {
        fake.start?.stdout.end();
        fake.start?.stderr.end();
        fake.start?.emit("close", 137);
      });
    }
    else if (cmd[0] === "kill" && options.killReply !== undefined) reply("", options.killReply(), "Error: container is not running");
    else if (cmd[0] === "start") {
      fake.start = child;
      options.onStartSpawn?.();
      setImmediate(() => startBehavior(child));
    }
    // `kill` e `inspect`: travam (nunca respondem).
    return child;
  };
  const key = `__agentesFakeSpawn_${process.hrtime.bigint()}`;
  (globalThis as Record<string, unknown>)[key] = fakeSpawn;
  const tag = `fake-docker-${key}`;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "node:child_process" && context.parentURL?.includes(tag)) return { url: `agentes-fake:child_process?${key}`, shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === `agentes-fake:child_process?${key}`) return { format: "module", source: `export const spawn = globalThis[${JSON.stringify(key)}];`, shortCircuit: true };
      return next(url, context);
    },
  });
  // O cliente é procurado só por caminho absoluto no PATH: um arquivo vazio basta, porque nunca é executado.
  const binDir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "fake-docker-")));
  writeFileSync(path.join(binDir, process.platform === "win32" ? "docker.exe" : "docker"), "");
  const savedPath = process.env.PATH;
  process.env.PATH = binDir;
  t.after(() => {
    process.env.PATH = savedPath;
    hooks.deregister();
    delete (globalThis as Record<string, unknown>)[key];
    rmSync(binDir, { recursive: true, force: true });
  });
  const runner = (await import(`../src/sandbox/dockerRunner.ts?${tag}`)) as typeof import("../src/sandbox/dockerRunner.ts");
  t.after(() => {
    // Toda chamada usou o cliente por caminho absoluto no diretório falso e o contexto fixo.
    assert.ok(fake.files.length > 0 && fake.files.every((file) => file === path.join(binDir, process.platform === "win32" ? "docker.exe" : "docker")));
    assert.ok(fake.prefixes.every((prefix) => prefix === "--config agentes-docker-config- --context default"));
  });
  return { runner, fake };
}

const settle = async (rounds = 20): Promise<void> => {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * Espera o cliente de `start` existir. O runner cria o diretório de configuração vazio
 * (RV-B-L3) com E/S real, que os relógios simulados não controlam: número fixo de voltas
 * falhava sob carga (suíte completa). Teto de 5 s de tempo real (Date não é simulado).
 */
const untilStarted = async (fake: { start: unknown }): Promise<void> => {
  const deadline = Date.now() + 5_000;
  while (fake.start === null && Date.now() < deadline) await new Promise((resolve) => setImmediate(resolve));
  await settle();
};

function fakeRequest(limits = DEFAULT_SANDBOX_LIMITS) {
  return {
    enabled: true, // só a trava do runner; o "Docker" é simulado e nada executa
    image: IMAGE,
    input: Buffer.from("workspace"),
    command: ["node", "-e", "0"],
    limits,
    maxOutputBytes: 1024,
    readLimits: { maxEntries: 10, maxFileBytes: 1024, maxTotalBytes: 4096 },
  };
}

test("D6: saída acima do teto, docker kill travado e cliente que ignora SIGKILL → engine-failed em 15 s, sem saída e com remoção tentada", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runner, fake } = await loadRunnerWithFakeDocker(t, (child) => child.stdout.write(Buffer.alloc(4096, 0x41)));
  let settled = false;
  const pending = runner.runInSandbox(fakeRequest()).then((result) => {
    settled = true;
    return result;
  });
  await untilStarted(fake);
  assert.ok(fake.start, "o cliente de `start` deve ter sido criado");
  assert.deepEqual(fake.calls.map((c) => c[0]), ["image", "create", "start", "kill"], "estouro de saída dispara `docker kill` imediatamente");
  assert.deepEqual(fake.calls[3], ["kill", CONTAINER_ID]);
  t.mock.timers.tick(14_999);
  await settle();
  assert.equal(settled, false, "antes de 15 s a guarda ainda não age");
  t.mock.timers.tick(1);
  await settle();
  assert.equal(settled, true, "aos 15 s a guarda encerra a Promise");
  const result = await pending;
  assert.equal(result.status, "engine-failed");
  assert.equal(result.output, null);
  assert.equal(result.agentExitCode, null);
  assert.ok(fake.signals.includes("start:SIGKILL"), "o cliente local é derrubado");
  assert.ok(fake.signals.includes("kill:SIGKILL"), "o `docker kill` travado também é derrubado pelo próprio tempo-limite");
  assert.ok(fake.start.stdout.destroyed && fake.start.stderr.destroyed, "os pipes do cliente são destruídos");
  assert.deepEqual(fake.calls.at(-2), ["rm", "--force", "--volumes", CONTAINER_ID], "a remoção é sempre tentada");
  assert.deepEqual(fake.calls.at(-1), ["inspect", "--format", "{{.Id}}", CONTAINER_ID], "e conferida no motor (M1)");
  assert.equal(result.removal, "confirmed");
  assert.ok(!fake.calls.some((c) => c[0] === "inspect" && c[2] !== "{{.Id}}"), "resultado forçado não consulta o estado do agente");
});

test("D6: cliente mudo além do tempo do agente + 30 s → docker kill; sem resposta em 15 s → engine-failed", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const limits = { ...DEFAULT_SANDBOX_LIMITS, timeoutSeconds: 1 };
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {});
  let settled = false;
  const pending = runner.runInSandbox(fakeRequest(limits)).then((result) => {
    settled = true;
    return result;
  });
  await untilStarted(fake);
  assert.deepEqual(fake.calls.map((c) => c[0]), ["image", "create", "start"]);
  t.mock.timers.tick(30_999);
  await settle();
  assert.ok(!fake.calls.some((c) => c[0] === "kill"), "antes de tempo + 30 s não há kill");
  t.mock.timers.tick(1);
  await settle();
  assert.ok(fake.calls.some((c) => c[0] === "kill"), "no limite rígido o host manda `docker kill`");
  t.mock.timers.tick(15_000);
  await settle();
  assert.equal(settled, true);
  const result = await pending;
  assert.equal(result.status, "engine-failed");
  assert.equal(result.output, null);
  assert.ok(fake.signals.includes("start:SIGKILL"));
  assert.ok(fake.start?.stdout.destroyed && fake.start.stderr.destroyed);
  assert.ok(!fake.calls.some((c) => c[0] === "inspect" && c[2] !== "{{.Id}}"));
  assert.deepEqual(fake.calls.slice(-2).map((c) => c[0]), ["rm", "inspect"]);
});

test("D6 (caminho feliz): o cliente fecha após docker kill → output-too-large, guarda não dispara, sem SIGKILL local", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runner, fake } = await loadRunnerWithFakeDocker(t, (child) => child.stdout.write(Buffer.alloc(4096, 0x41)), { killCloses: true, inspect: "false 137" });
  let settled = false;
  const pending = runner.runInSandbox(fakeRequest()).then((result) => {
    settled = true;
    return result;
  });
  await untilStarted(fake);
  await settle(40);
  assert.equal(settled, true, "termina sem avançar o relógio: a guarda de 15 s não é necessária");
  const result = await pending;
  assert.equal(result.status, "output-too-large");
  assert.equal(result.output, null);
  assert.ok(!fake.signals.includes("start:SIGKILL"), "o cliente local não é derrubado");
  assert.deepEqual(fake.calls.map((c) => c[0]), ["image", "create", "start", "kill", "inspect", "rm", "inspect"]);
});

test("auditoria de 2026-12-23: imagem com VOLUME declarado é recusada (volume anônimo gravável apesar de --read-only)", async (t) => {
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, { volumes: '{"/data":{}}' });
  assert.equal(await runner.sandboxAvailable(IMAGE), false);
  await assert.rejects(runner.runInSandbox(fakeRequest()), (error: unknown) => error instanceof runner.SandboxError && error.code === "image-unavailable");
  assert.ok(fake.calls.every((call) => call[0] === "image"), "nenhum contêiner é criado");
});

// Revisão de 2026-12-23 (lacuna de cobertura): códigos do wrapper e indicador de tempo-limite sem Docker.
function frame(code: number, to: 0 | 1): Buffer {
  const n = "12345678-1234-4234-8234-123456789abc";
  return Buffer.concat([Buffer.from(`AGENTES-BEGIN ${n}\n`), Buffer.alloc(1024), Buffer.from(`\nAGENTES-END ${n} ${code} ${to}\n`)]);
}
const closeWith = (stdout: Buffer, code: number) => (child: FakeChild): void => {
  child.stdout.end(stdout);
  child.stderr.end();
  setImmediate(() => child.emit("close", code));
};
const bigRequest = () => ({ ...fakeRequest(), maxOutputBytes: 64 * 1024 });

test("wrapper: tar com falha (70) → invalid-output; Yama 0 (74) → engine-failed", async (t) => {
  for (const [code, status] of [["70", "invalid-output"], ["74", "engine-failed"]] as const) {
    const { runner } = await loadRunnerWithFakeDocker(t, closeWith(Buffer.alloc(0), Number(code)), { inspect: `false ${code}` });
    assert.equal((await runner.runInSandbox(bigRequest())).status, status, code);
  }
});

test("RV-B-L2: 137 do próprio agente → agent-failed com saída; só o indicador do PID 1 vira timeout", async (t) => {
  const own = await loadRunnerWithFakeDocker(t, closeWith(frame(137, 0), 0), { inspect: "false 0" });
  const failed = await own.runner.runInSandbox(bigRequest());
  assert.deepEqual([failed.status, failed.agentExitCode, failed.output !== null], ["agent-failed", 137, true]);
  const real = await loadRunnerWithFakeDocker(t, closeWith(frame(137, 1), 0), { inspect: "false 0" });
  const timedOut = await real.runner.runInSandbox(bigRequest());
  assert.deepEqual([timedOut.status, timedOut.output], ["timeout", null]);
});

test("RV-B-I3 + B1: rótulos de instância e de execução; limpeza só de parados com idade mínima, pelo prune do motor", async (t) => {
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, {
    prune: ["Deleted Containers:", "a".repeat(64), "c".repeat(64), "", "lixo", "Total reclaimed space: 0B"].join("\n"),
  });
  assert.equal(await runner.removeOrphanSandboxes(), 2);
  const prune = fake.calls.find((cmd) => cmd[0] === "container")!;
  assert.deepEqual(prune, ["container", "prune", "--force", "--filter", `label=${runner.SANDBOX_LABEL}`, "--filter", `until=${runner.ORPHAN_MIN_AGE_SECONDS}s`]);
  assert.ok(runner.ORPHAN_MIN_AGE_SECONDS >= 600, "idade mínima maior que o intervalo create→start/exit→inspect");
  // Revisão M1, achado 3: `until` conta da CRIAÇÃO; precisa passar da vida máxima de uma rodada viva de OUTRA instância.
  assert.ok(runner.ORPHAN_MIN_AGE_SECONDS > 3600 + 30, "idade mínima maior que o teto de tempo aprovado + folga do host");
  // Revisão de testes (D4): a margem sobre o teto cobre o intervalo create→start e a coleta.
  assert.ok(runner.ORPHAN_MIN_AGE_SECONDS >= 3600 + 30 + 600, "margem de pelo menos 10 min sobre o teto + folga");
  assert.ok(!fake.calls.some((cmd) => cmd[0] === "rm" || cmd[0] === "kill"), "nunca rm/kill direto na limpeza");
  await assert.rejects(runner.removeOrphanSandboxes(-1), runner.SandboxError);

  const run = "12345678-1234-4234-8234-123456789abc";
  const args = runner.buildCreateArgs(IMAGE, ["true"], DEFAULT_SANDBOX_LIMITS, run);
  const labels = args.filter((_, i) => args[i - 1] === "--label");
  assert.deepEqual(labels, [runner.SANDBOX_LABEL, `agentes.instance=${runner.SANDBOX_INSTANCE}`, `agentes.run=${run}`]);
  assert.match(runner.SANDBOX_INSTANCE, /^[0-9a-f-]{36}$/);
  assert.throws(() => runner.buildCreateArgs(IMAGE, ["true"], DEFAULT_SANDBOX_LIMITS, "x; rm -rf /"), runner.SandboxError);
  // Cada execução recebe um id próprio.
  const runOf = (a: string[]) => a.find((x) => x.startsWith("agentes.run="));
  assert.notEqual(runOf(runner.buildCreateArgs(IMAGE, ["true"], DEFAULT_SANDBOX_LIMITS)), runOf(runner.buildCreateArgs(IMAGE, ["true"], DEFAULT_SANDBOX_LIMITS)));
});

// ---------------------------------------------------------------------------
// M1 (Adendo 3, 2026-12-23): cancelamento real da rodada, com confirmação no motor.
// ---------------------------------------------------------------------------

const cancelRequest = (signal: AbortSignal) => ({ ...fakeRequest(), signal });

test("M1: cancelar durante a rodada → `docker kill` SÓ do id da execução, estado conferido, remoção conferida; nunca prune", async (t) => {
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, { killCloses: true, running: "false" });
  const controller = new AbortController();
  const pending = runner.runInSandbox(cancelRequest(controller.signal));
  await untilStarted(fake);
  controller.abort();
  controller.abort(); // cancelamento repetido: idempotente
  const result = await pending;
  assert.deepEqual([result.status, result.stop, result.removal], ["cancelled", "confirmed", "confirmed"]);
  assert.equal(result.output, null, "resultado do agente descartado");
  const kills = fake.calls.filter((c) => c[0] === "kill");
  assert.deepEqual(kills, [["kill", CONTAINER_ID]], "um único kill, direcionado ao id");
  assert.ok(!fake.calls.some((c) => c[0] === "container" || c.includes("prune")), "cancelamento nunca usa prune");
  assert.deepEqual(fake.calls.slice(-3), [["inspect", "--format", "{{.State.Running}}", CONTAINER_ID], ["rm", "--force", "--volumes", CONTAINER_ID], ["inspect", "--format", "{{.Id}}", CONTAINER_ID]]);
});

test("M1: motor ainda mostra o contêiner em execução, ou não responde → `unconfirmed` (nunca presume encerrado)", async (t) => {
  for (const running of ["true", "erro"]) {
    const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, { killCloses: true, running, removed: false });
    const controller = new AbortController();
    const pending = runner.runInSandbox(cancelRequest(controller.signal));
    await untilStarted(fake);
    controller.abort();
    const result = await pending;
    assert.deepEqual([result.status, result.stop, result.removal], ["cancelled", "unconfirmed", "unconfirmed"], running);
  }
});

test("M1: `docker kill` travado e cliente que ignora sinais → guarda de 15 s; parada só confirmada pelo motor", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Motor diz "em execução" E a remoção não se confirma: nada prova a parada.
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, { running: "true", removed: false });
  const controller = new AbortController();
  let settled = false;
  const pending = runner.runInSandbox(cancelRequest(controller.signal)).then((result) => ((settled = true), result));
  await untilStarted(fake);
  controller.abort();
  await settle();
  t.mock.timers.tick(14_999);
  await settle();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await settle(60);
  const result = await pending;
  assert.deepEqual([result.status, result.stop, result.removal], ["cancelled", "unconfirmed", "unconfirmed"], "o motor ainda informa em execução");
  assert.ok(fake.signals.includes("start:SIGKILL"));
});

test("M1 (revisão, achados 1 e 2): kill que falha é REPETIDO; abort já ocorrido é tratado; remoção confirmada prova a parada", async (t) => {
  // O primeiro `docker kill` falha (contêiner ainda não iniciado pelo motor); o segundo funciona.
  let kills = 0;
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, { running: "erro", killReply: () => ((kills += 1), kills === 1 ? 1 : 0) });
  const controller = new AbortController();
  const pending = runner.runInSandbox(cancelRequest(controller.signal));
  await untilStarted(fake);
  controller.abort();
  await settle(40);
  await new Promise((resolve) => setTimeout(resolve, 300)); // passa a espera de 200 ms entre tentativas
  fake.start!.emit("close", 137);
  const result = await pending;
  assert.ok(kills >= 2, `kill repetido (${kills})`);
  assert.ok(fake.calls.filter((c) => c[0] === "kill").every((c) => c[1] === CONTAINER_ID), "sempre o id desta execução");
  // Estado desconhecido no motor, mas o contêiner foi REMOVIDO (confirmado): parada confirmada.
  assert.deepEqual([result.status, result.stop, result.removal], ["cancelled", "confirmed", "confirmed"]);
});


test("M1: cancelado antes de existir contêiner → nada é criado; resultado natural antes do cancelamento é preservado", async (t) => {
  const natural = await loadRunnerWithFakeDocker(t, (child) => {
    child.stdout.end("saida-sem-enquadramento");
    child.stderr.end();
    setImmediate(() => child.emit("close", 0));
  }, { inspect: "false 0" });
  const early = new AbortController();
  early.abort();
  const result = await natural.runner.runInSandbox(cancelRequest(early.signal));
  assert.deepEqual([result.status, result.stop, result.removal], ["cancelled", "confirmed", "not-created"]);
  assert.deepEqual(natural.fake.calls, [], "nem consulta o motor");

  // Rodada que termina sozinha: o cancelamento depois do fim não muda o resultado nem envia kill.
  const late = new AbortController();
  const done = await natural.runner.runInSandbox(cancelRequest(late.signal));
  late.abort();
  assert.equal(done.status, "invalid-output");
  assert.equal(done.stop, "not-requested");
  assert.ok(!natural.fake.calls.some((c) => c[0] === "kill"));
});

test("M1 (revisão, achado 2): abort que chega DURANTE o spawn do `docker start` (antes do listener) ainda para o contêiner", async (t) => {
  const controller = new AbortController();
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, { killCloses: true, running: "false", onStartSpawn: () => controller.abort() });
  const result = await runner.runInSandbox(cancelRequest(controller.signal));
  assert.deepEqual(fake.calls.filter((c) => c[0] === "kill"), [["kill", CONTAINER_ID]]);
  assert.deepEqual([result.status, result.stop], ["cancelled", "confirmed"]);
});

// ---------------------------------------------------------------------------
// Revisão de testes (IA, 2026-12-23): mutantes sobreviventes D3, D5, D7, D8.
// ---------------------------------------------------------------------------

test("D3: motor fora do ar na confirmação ('error during connect', status 1) NUNCA vira remoção confirmada", async (t) => {
  const { runner } = await loadRunnerWithFakeDocker(t, (child) => {
    child.stdout.end("saida-sem-enquadramento");
    child.stderr.end();
    setImmediate(() => child.emit("close", 0));
  }, { inspect: "false 0", removedStderr: "error during connect: Get \"http://%2F%2F.%2Fpipe%2FdockerDesktopLinuxEngine/v1.47/containers/x/json\": open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file specified.\n" });
  const result = await runner.runInSandbox(fakeRequest());
  assert.equal(result.removal, "unconfirmed", "só 'No such object/container' prova a remoção");
});

test("D5: abort entre create e start → parada conferida no motor; contêiner que o motor mostra vivo = unconfirmed", async (t) => {
  const controller = new AbortController();
  const { runner, fake } = await loadRunnerWithFakeDocker(t, () => {}, { running: "true", removed: false, onCreate: () => controller.abort() });
  const result = await runner.runInSandbox(cancelRequest(controller.signal));
  assert.deepEqual([result.status, result.stop], ["cancelled", "unconfirmed"]);
  assert.ok(fake.calls.some((c) => c[0] === "inspect" && c[2] === "{{.State.Running}}"), "o motor foi consultado");
  assert.ok(!fake.calls.some((c) => c[0] === "start"), "nunca iniciado");
});

test("D7: abort DEPOIS do resultado natural não envia `docker kill` nem arma a guarda de 15 s (listener removido no fim)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { runner, fake } = await loadRunnerWithFakeDocker(t, (child) => {
    child.stdout.end("saida-sem-enquadramento");
    child.stderr.end();
    setImmediate(() => child.emit("close", 0));
  }, { inspect: "false 0" });
  const controller = new AbortController();
  const result = await runner.runInSandbox(cancelRequest(controller.signal));
  controller.abort();
  await settle(20);
  t.mock.timers.tick(15_000);
  await settle(20);
  assert.equal(result.status, "invalid-output");
  assert.ok(!fake.calls.some((c) => c[0] === "kill"), "nenhum kill espúrio");
  assert.deepEqual(fake.signals, [], "nenhum SIGKILL tardio no cliente já encerrado");
});

test("D8: estouro de saída E cancelamento juntos → uma única parada (um kill)", async (t) => {
  const controller = new AbortController();
  const { runner, fake } = await loadRunnerWithFakeDocker(t, (child) => {
    child.stdout.write(Buffer.alloc(4096, 0x41));
    setImmediate(() => controller.abort());
  }, { killCloses: true, running: "false" });
  const result = await runner.runInSandbox({ ...cancelRequest(controller.signal), maxOutputBytes: 1024 });
  await settle(20);
  assert.equal(fake.calls.filter((c) => c[0] === "kill").length, 1);
  assert.ok(["cancelled", "output-too-large"].includes(result.status), result.status);
});
