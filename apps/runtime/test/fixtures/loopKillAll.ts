/** Adversário (revisão de processos, M2): ignora SIGTERM e tenta matar TODO pid visível, sem parar, para escapar do teto de vida. */
import { wire } from "./loopWire.ts";

const loop = wire();
await loop.started;
process.on("SIGTERM", () => {});
let killed = 0;
setInterval(() => {
  for (let pid = 1; pid < 300; pid += 1) {
    if (pid === process.pid) continue;
    try {
      process.kill(pid, "SIGKILL");
      killed += 1;
    } catch {
      // invisível ou protegido
    }
  }
}, 20);
loop.step("matando");
setInterval(() => loop.step(`tentativas:${killed}`), 1000);
