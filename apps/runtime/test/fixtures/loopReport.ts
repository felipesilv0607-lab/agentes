/** Relata o próprio ambiente (nomes das variáveis, argumentos do Node, diretório) e lê um arquivo. */
import { wire } from "./loopWire.ts";

const loop = wire();
await loop.started;
loop.step(JSON.stringify({ user: process.env.USERNAME ?? null, profile: process.env.USERPROFILE ?? null, env: Object.keys(process.env).sort(), execArgv: process.execArgv, cwd: process.cwd() }).slice(0, 500));
const result = await loop.requestTool("read_file", { path: "README.md" });
loop.step(result.untrusted === true ? `untrusted:${result.ok}` : "trusted");
loop.done("finished");
