/** Envia `done` e sai IMEDIATAMENTE (ordem exit/close; revisão, achado 2). */
import { wire } from "./loopWire.ts";

const loop = wire();
await loop.started;
loop.done("finished");
process.exit(0);
