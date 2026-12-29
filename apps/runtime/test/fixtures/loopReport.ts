/** Relata o próprio ambiente (nomes das variáveis, argumentos do Node, diretório) e lê um arquivo. */
import { wire } from "./loopWire.ts";

const loop = wire();
await loop.started;
// Só os NOMES das flags (os caminhos de leitura do --permission são longos) e os valores de caminho do ambiente.
const values = ["USERNAME", "USERPROFILE", "TEMP", "TMP", "HOMEPATH", "PATH"].map((key) => process.env[key] ?? "").join("|");
loop.step(JSON.stringify({ user: process.env.USERNAME ?? null, values, env: Object.keys(process.env).sort(), flags: process.execArgv.map((arg) => arg.split("=")[0]), cwd: process.cwd() }).slice(0, 1000));
const result = await loop.requestTool("read_file", { path: "README.md" });
loop.step(result.untrusted === true ? `untrusted:${result.ok}` : "trusted");
loop.done("finished");
