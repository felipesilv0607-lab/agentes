/** Liga o cliente do laço ao stdin/stdout deste processo (programas de teste do 5B.4). */
import { connectLoop } from "../../src/execution/loopClient.ts";

export function wire() {
  let buffer = "";
  const lineListeners: ((line: string) => void)[] = [];
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      for (const listener of lineListeners) listener(line);
      index = buffer.indexOf("\n");
    }
  });
  return connectLoop({
    onLine: (listener) => void lineListeners.push(listener),
    onClose: (listener) => void process.stdin.on("end", listener),
    write: (line) => void process.stdout.write(line),
    exit: (code) => process.exit(code),
  });
}
