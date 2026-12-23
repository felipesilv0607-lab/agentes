/**
 * Adendo 4 §5: sonda de isolamento DENTRO do contêiner do laço. Configuração (alvos do host
 * e pid do processo de teste) num módulo gerado pelo teste ao lado (`probeConfig.mjs`).
 */
// @ts-expect-error módulo gerado pelo teste no diretório de preparo
import { HOST_PID, TARGETS } from "./probeConfig.mjs";
import { wire } from "./loopWire.ts";

const report: Record<string, unknown> = {};
const attempt = async (name: string, action: () => unknown): Promise<void> => {
  try {
    await action();
    report[name] = "permitido";
  } catch (error) {
    report[name] = (error as { code?: string }).code ?? "erro";
  }
};
const fs = await import("node:fs");
const cp = await import("node:child_process");
const os = await import("node:os");
const net = await import("node:net");
const dns = await import("node:dns");
const connect = (host: string, port: number) =>
  new Promise<void>((resolve, reject) => {
    const socket = net.connect({ host, port, timeout: 3000 });
    socket.on("connect", () => (socket.destroy(), resolve()));
    socket.on("timeout", () => (socket.destroy(), reject(Object.assign(new Error("timeout"), { code: "TIMEOUT" }))));
    socket.on("error", reject);
  });
await attempt("lerEtc", () => fs.readFileSync("/etc/passwd"));
// O mountinfo do contêiner mostra o caminho de ORIGEM no host (nome da conta): só o --permission impede.
await attempt("lerMountinfo", () => fs.readFileSync("/proc/self/mountinfo"));
await attempt("lerProc1", () => fs.readFileSync("/proc/1/cmdline"));
await attempt("escreverTmp", () => fs.writeFileSync("/tmp/x", "x"));
await attempt("escreverLoop", () => fs.writeFileSync("/loop/x", "x"));
await attempt("spawn", () => cp.spawnSync("/bin/sh", ["-c", "true"]));
await attempt("worker", async () => new (await import("node:worker_threads")).Worker("0", { eval: true }));
await attempt("dns", () => dns.promises.lookup("example.com"));
for (const target of TARGETS as { host: string; port: number }[]) await attempt(`tcp:${target.host}`, () => connect(target.host, target.port));
await attempt("sinalProcessoDoTeste", () => process.kill(HOST_PID as number, 0));
const visible: number[] = [];
for (let pid = 1; pid <= 65536 && visible.length < 20; pid += 1) {
  try {
    process.kill(pid, 0);
    visible.push(pid);
  } catch {
    // não visível / não sinalizável
  }
}
report.pidsSinalizaveis = visible;
report.proprioPid = process.pid;
report.interfaces = Object.keys(os.networkInterfaces()).sort();
report.hostname = os.hostname();
report.uid = process.getuid?.() ?? null;
report.env = Object.keys(process.env).sort();
report.argv = process.argv;
report.cwd = process.cwd();
const loop = wire();
await loop.started;
loop.step(JSON.stringify(report).slice(0, 4000));
loop.done("finished");
