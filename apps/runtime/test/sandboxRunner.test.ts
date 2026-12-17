/**
 * Sandbox Runner sem Docker (suíte padrão): perfil fixo dos argumentos, trava
 * de execução e validação de entrada. A integração real com Docker fica em
 * `test/sandbox.docker.ts` (`npm run test:sandbox`, opcional e explícita).
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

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
    "printf '\\nAGENTES-END %s %s\\n' \"$n\" \"$code\"",
  ]);
  assert.ok(!/AGENTES-EXIT|>&2/.test(WRAPPER), "nenhum marcador em stderr");
});

test("enquadramento: só aceita saída que começa e termina com o MESMO nonce; prefixo injetado é recusado", () => {
  const n = "0f1e2d3c-4b5a-4968-8778-a1b2c3d4e5f6";
  const other = "11111111-2222-4333-8444-555555555555";
  const tar = Buffer.concat([Buffer.from("conteudo"), Buffer.alloc(1024)]);
  const frame = (begin: string, code: string, end = begin): Buffer =>
    Buffer.concat([Buffer.from(`AGENTES-BEGIN ${begin}\n`), tar, Buffer.from(`\nAGENTES-END ${end} ${code}\n`)]);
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
