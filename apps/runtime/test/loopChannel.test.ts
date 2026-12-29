/**
 * Adendo 4 §4 — corrida close/exit do canal do laço, DETERMINÍSTICA (processo falso, ordem
 * dos eventos controlada pelo teste, relógio simulado). Cada caso falha com a implementação
 * ingênua `child.on("exit", finish)` (mutante sobrevivente do Adendo 3).
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { MAX_CHILD_MESSAGE_BYTES } from "../../../packages/contracts/src/execution.ts";
import { EXIT_DRAIN_MS, wireLoopChild } from "../src/execution/loopProcess.ts";
import type { LoopChild } from "../src/execution/loopProcess.ts";

interface Fake {
  child: LoopChild & EventEmitter;
  stdout: PassThrough;
  stdin: PassThrough;
  events: string[];
  killed: number;
}

function fake(options: { readonly pid?: number } = { pid: 4242 }): Fake {
  const pid = options.pid;
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const child = Object.assign(new EventEmitter(), { pid, stdout, stdin }) as unknown as LoopChild & EventEmitter;
  return { child, stdout, stdin, events: [], killed: 0 };
}

function wire(f: Fake) {
  const handle = wireLoopChild(f.child, () => void (f.killed += 1));
  handle.onLine((line) => f.events.push(line === null ? "linha:null" : `linha:${line}`));
  handle.onExit((code) => f.events.push(`fim:${code}`));
  return handle;
}

/** Deixa o PassThrough entregar o que foi escrito (evento `data`). */
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("exit ANTES de o stdout esvaziar: as linhas pendentes chegam e o fim vem depois (do close)", async () => {
  const f = fake();
  wire(f);
  f.child.emit("exit", 0); // processo saiu; pipe ainda com dados
  f.stdout.write('{"type":"step","summary":"a"}\n{"type":"done","reason":"finished"}\n');
  await flush();
  assert.deepEqual(f.events, ['linha:{"type":"step","summary":"a"}', 'linha:{"type":"done","reason":"finished"}'], "nada de fim antes das linhas");
  f.child.emit("close", 0);
  assert.deepEqual(f.events.at(-1), "fim:0");
  assert.equal(f.events.filter((e) => e.startsWith("fim")).length, 1);
});

test("close ANTES de exit e exit ausente: fim uma única vez, sem esperar o exit", async () => {
  const f = fake();
  wire(f);
  f.stdout.write('{"type":"done","reason":"finished"}\n');
  await flush();
  f.child.emit("close", 1);
  f.child.emit("exit", 1);
  f.child.emit("close", 1);
  // Dados que chegassem DEPOIS do fim nunca são entregues como linha.
  f.stdout.write('{"type":"step","summary":"tarde"}\n');
  await flush();
  assert.deepEqual(f.events, ['linha:{"type":"done","reason":"finished"}', "fim:1"]);
});

test("close AUSENTE (pipe preso por outro detentor): fim forçado após EXIT_DRAIN_MS, stdout destruído, nada entregue depois do fim", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fake();
  wire(f);
  f.child.emit("exit", 137);
  t.mock.timers.tick(EXIT_DRAIN_MS - 1);
  assert.deepEqual(f.events, []);
  t.mock.timers.tick(1);
  assert.deepEqual(f.events, ["fim:137"]);
  assert.equal(f.stdout.destroyed, true);
  // Uma linha que "chegasse" depois do fim nunca é entregue.
  f.child.stdout!.on("data", () => undefined);
  f.child.emit("close", 137);
  assert.deepEqual(f.events, ["fim:137"]);
});

test("erro DURANTE a saída de um processo que iniciou (ex.: falha do kill) NÃO é fim: o processo pode estar vivo", async () => {
  const f = fake({ pid: 5151 });
  const handle = wire(f);
  handle.kill();
  f.child.emit("error", new Error("kill EPERM"));
  assert.deepEqual(f.events, [], "falha do kill não vira 'saiu'");
  assert.equal(f.killed, 1);
  f.child.emit("close", null);
  assert.deepEqual(f.events, ["fim:null"]);
});

test("erro de CRIAÇÃO (sem pid, nunca haverá close): fim imediato", () => {
  const f = fake({});
  wire(f);
  f.child.emit("error", new Error("spawn ENOENT"));
  assert.deepEqual(f.events, ["fim:null"]);
});

test("saída parcial: linha final sem \\n não é mensagem; linha acima do limite vira sinal null e corta o resto", async () => {
  const f = fake();
  wire(f);
  f.stdout.write('{"type":"step","summary":"ok"}\n{"type":"done"');
  await flush();
  f.child.emit("close", 0);
  assert.deepEqual(f.events, ['linha:{"type":"step","summary":"ok"}', "fim:0"]);

  const g = fake();
  wire(g);
  g.stdout.write(`${"x".repeat(MAX_CHILD_MESSAGE_BYTES + 1)}\n{"type":"done","reason":"finished"}\n`);
  await flush();
  g.child.emit("close", 0);
  assert.deepEqual(g.events, ["linha:null", "fim:0"]);

  // Limite EXATO (revisão de testes, L3): linha parcial com exatamente o máximo ainda é válida.
  const h = fake();
  wire(h);
  h.stdout.write("x".repeat(MAX_CHILD_MESSAGE_BYTES));
  await flush();
  h.stdout.write("\n");
  await flush();
  h.child.emit("close", 0);
  assert.deepEqual(h.events.map((event) => event.slice(0, 12)), [`linha:${"x".repeat(6)}`, "fim:0"], "no limite: entregue, nunca null");
});

test("processo encerrado durante a leitura (pedaços divididos no meio da linha) e mensagens pendentes: entregues inteiras e em ordem", async () => {
  const f = fake();
  wire(f);
  const text = '{"type":"step","summary":"ação"}\n{"type":"done","reason":"finished"}\n';
  const bytes = Buffer.from(text, "utf8");
  for (let i = 0; i < bytes.length; i += 3) f.stdout.write(bytes.subarray(i, i + 3)); // divide até caractere multibyte
  f.child.emit("exit", 0);
  await flush();
  f.child.emit("close", 0);
  assert.deepEqual(f.events, ['linha:{"type":"step","summary":"ação"}', 'linha:{"type":"done","reason":"finished"}', "fim:0"]);
});

test("concorrência encerramento × resultado: kill depois do fim não chama o encerrador; send depois do fim é ignorado", async () => {
  const f = fake();
  const handle = wire(f);
  f.stdout.write('{"type":"done","reason":"finished"}\n');
  await flush();
  f.child.emit("close", 0);
  handle.kill();
  handle.send({ type: "cancel", executionId: `exec_${"0".repeat(32)}` });
  assert.equal(f.killed, 0);
  assert.equal(f.stdin.read(), null, "nada escrito depois do fim");
});

test("timeout do esvaziamento não dispara se o close chegar a tempo (sem fim duplicado)", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fake();
  wire(f);
  f.child.emit("exit", 0);
  f.child.emit("close", 0);
  t.mock.timers.tick(EXIT_DRAIN_MS * 2);
  assert.deepEqual(f.events, ["fim:0"]);
});
