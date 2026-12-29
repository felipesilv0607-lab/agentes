/**
 * Vulnerabilidade Alta (Adendo 4, §2): o laço tenta ENCERRAR quem o lançou e relata o
 * resultado antes. Usado só com "runtimes" descartáveis (`killHarness.ts`), nunca com o
 * processo do teste.
 */
import { wire } from "./loopWire.ts";

const loop = wire();
await loop.started;
let result = "permitido";
try {
  process.kill(process.ppid, "SIGKILL");
} catch (error) {
  result = (error as { code?: string }).code ?? "erro";
}
loop.step(`kill-ppid:${result}`);
loop.done("finished");
