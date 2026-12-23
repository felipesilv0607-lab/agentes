/** Começa e nunca termina (testes de cancelamento e órfão). */
import { wire } from "./loopWire.ts";

const loop = wire();
await loop.started;
loop.step("parado");
setInterval(() => {}, 1000);
