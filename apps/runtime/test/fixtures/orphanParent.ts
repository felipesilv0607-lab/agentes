/** "Runtime" descartável: lança o laço parado, informa o pid do filho e morre sem limpar. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProcessLauncher } from "../../src/execution/loopProcess.ts";

const program = path.join(path.dirname(fileURLToPath(import.meta.url)), "loopHang.ts");
const handle = createProcessLauncher(program, process.env, process.execPath).launch();
handle.send({ type: "start", executionId: `exec_${"0".repeat(32)}`, bindingHash: "0".repeat(64) });
handle.onLine(() => {
  process.stdout.write(`${handle.pid}\n`);
  process.exit(0);
});
