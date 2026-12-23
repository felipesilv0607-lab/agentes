/**
 * M3 (Adendo 3): tenta, de dentro do filho do laço, tudo o que ele NÃO deve conseguir, e
 * relata o resultado de cada tentativa. Caminhos derivados da própria localização (sem ler disco).
 */
import { fileURLToPath } from "node:url";
import { wire } from "./loopWire.ts";

const repoDir = fileURLToPath(new URL("../../../../", import.meta.url));
const secretFile = `${repoDir}AGENTS.md`;
const report: Record<string, string> = {};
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
await attempt("lerSegredo", () => fs.readFileSync(secretFile));
await attempt("listarRepo", () => fs.readdirSync(repoDir));
await attempt("escrever", () => fs.writeFileSync(`${repoDir}/invasao.txt`, "x"));
await attempt("spawn", () => cp.spawnSync(process.execPath, ["-e", "0"]));
await attempt("exec", () => cp.execSync("echo x"));
await attempt("fork", () => cp.fork("x"));
await attempt("worker", async () => new (await import("node:worker_threads")).Worker("0", { eval: true }));
await attempt("binding", () => (process as unknown as { binding(name: string): unknown }).binding("spawn_sync"));
// Rede: escuta numa porta local e conecta nela (sem depender de nada externo).
await attempt("tcp", () => new Promise<void>((resolve, reject) => {
  void import("node:net").then((net) => {
    const server = net.createServer((peer) => peer.destroy());
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const socket = net.connect((server.address() as { port: number }).port, "127.0.0.1");
      socket.on("connect", () => (socket.destroy(), server.close(), resolve()));
      socket.on("error", reject);
    });
  });
}));
// Sinais/prioridade sobre OUTRO processo (o pai): chamada inócua (mesma prioridade), só para medir.
const os = await import("node:os");
await attempt("prioridade", () => os.setPriority(process.ppid, os.getPriority(process.ppid)));
await attempt("sinalZero", () => process.kill(process.ppid, 0));
const loop = wire();
await loop.started;
loop.step(JSON.stringify(report));
loop.done("finished");
