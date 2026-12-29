/**
 * "Runtime" descartável para a reprodução da vulnerabilidade Alta: lança o laço que tenta
 * encerrá-lo e, se SOBREVIVER 3 s, imprime "runtime-vivo". argv[2] = "processo" | "conteiner"; argv[3] = imagem por digest.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProcessLauncher } from "../../src/execution/loopProcess.ts";
import type { LoopLauncher } from "../../src/execution/loopProcess.ts";

const fixtures = path.dirname(fileURLToPath(import.meta.url));
const runtimeRoot = path.resolve(fixtures, "../..");
let launcher: LoopLauncher;
if (process.argv[2] === "conteiner") {
  const { createContainerLauncher } = await import("../../src/sandbox/loopContainer.ts");
  launcher = await createContainerLauncher({ image: process.argv[3]!, root: runtimeRoot, program: "test/fixtures/loopKillParent.ts", modules: ["test/fixtures/loopWire.ts", "src/execution/loopClient.ts"] });
} else {
  launcher = createProcessLauncher(path.join(fixtures, "loopKillParent.ts"), process.env, process.execPath, [path.join(fixtures, "loopWire.ts"), path.join(runtimeRoot, "src/execution/loopClient.ts")]);
}
const handle = launcher.launch();
handle.onLine((line) => process.stdout.write(`linha:${line}\n`));
handle.send({ type: "start", executionId: `exec_${"9".repeat(32)}`, bindingHash: "9".repeat(64) });
setTimeout(() => {
  process.stdout.write("runtime-vivo\n");
  // Espera o fim CONFIRMADO (contêiner removido e preparo apagado); prazo de reserva.
  handle.onExit(() => process.exit(0));
  handle.kill();
  setTimeout(() => process.exit(0), 20_000).unref();
}, 3000);
