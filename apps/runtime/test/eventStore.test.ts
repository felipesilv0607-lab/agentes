import test from "node:test";
import assert from "node:assert/strict";

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createEventStoreObservingRegister, createInMemoryEventStore, MAX_EVENT_BYTES, MAX_LIST_LIMIT } from "../src/events/eventStore.ts";
import type { StoredEvent } from "../src/events/eventStore.ts";
import { createAgentStateStore } from "../src/state/agentState.ts";
import { validEvent } from "./helpers.ts";

const fixedNow = () => new Date("2026-11-23T12:00:00Z");

test("grava evento válido com sequência e horário do runtime", () => {
  const store = createInMemoryEventStore({ maxEvents: 10, now: fixedNow });
  const result = store.append(validEvent());
  assert.ok(result.ok && result.result === "accepted");
  assert.deepEqual(store.list().map((e) => [e.sequence, e.recordedAt, e.status]), [[1, "2026-11-23T12:00:00.000Z", "accepted"]]);
});

test("evento inválido é rejeitado sem alterar o armazenamento", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  for (const bad of [null, "x", validEvent({ schema_version: "9" }), validEvent({ occurred_at: "2026-02-30T00:00:00Z" }), validEvent({ event_type: "shell" })]) {
    const result = store.append(bad);
    assert.equal(result.ok, false);
  }
  assert.equal(store.size(), 0);
});

test("reentrega idêntica não duplica; mesmo id com conteúdo diferente é rejeitado", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  store.append(validEvent());
  const again = store.append(validEvent());
  assert.ok(again.ok && again.result === "duplicate" && again.stored === null);
  const changed = store.append(validEvent({ payload: { state: "queued" } }));
  assert.ok(!changed.ok && /conteúdo diferente/.test(changed.error));
  assert.equal(store.size(), 1);
});

test("versão fora de ordem fica pendente e é gravada", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  const result = store.append(validEvent({ event_id: "e2", aggregate: { type: "task", id: "task-1", version: 2 } }));
  assert.ok(result.ok && result.result === "pending");
  assert.equal(store.list()[0]?.status, "pending");
});

test("capacidade atingida recusa novos eventos (sem descarte silencioso)", () => {
  const store = createInMemoryEventStore({ maxEvents: 2 });
  store.append(validEvent({ event_id: "a", task_id: "a", root_task_id: "a", aggregate: { type: "task", id: "a", version: 1 } }));
  store.append(validEvent({ event_id: "b", task_id: "b", root_task_id: "b", aggregate: { type: "task", id: "b", version: 1 } }));
  const third = store.append(validEvent({ event_id: "c", task_id: "c", root_task_id: "c", aggregate: { type: "task", id: "c", version: 1 } }));
  assert.ok(!third.ok && /capacidade/.test(third.error));
  assert.equal(store.size(), 2);
});

/** Evento de tarefa independente (agregado próprio, versão 1). */
const taskEvent = (id: string, overrides: Record<string, unknown> = {}) =>
  validEvent({ event_id: id, task_id: id, root_task_id: id, aggregate: { type: "task", id, version: 1 }, ...overrides });

/** Event Store com `maxEvents: 2` já cheio com os eventos "a" e "b"; conta notificações a partir daqui. */
function fullStore() {
  const store = createInMemoryEventStore({ maxEvents: 2 });
  assert.ok(store.append(taskEvent("a")).ok);
  assert.ok(store.append(taskEvent("b")).ok);
  const notified: number[] = [];
  store.subscribe((stored) => notified.push(stored.sequence));
  return { store, notified };
}

test("A-B6: com o armazenamento cheio, reentrega idêntica do primeiro e do último evento é duplicata", () => {
  const { store, notified } = fullStore();
  for (const id of ["a", "b"]) {
    const again = store.append(taskEvent(id));
    assert.ok(again.ok && again.result === "duplicate" && again.stored === null, id);
  }
  assert.equal(store.size(), 2);
  assert.deepEqual(store.list().map((e) => [e.sequence, e.event.event_id]), [[1, "a"], [2, "b"]]);
  assert.deepEqual(notified, [], "duplicata não notifica assinantes");
});

test("A-B6: com o armazenamento cheio, reentrega de evento pendente é duplicata", () => {
  const store = createInMemoryEventStore({ maxEvents: 2 });
  assert.ok(store.append(taskEvent("a")).ok);
  const pendingEvent = taskEvent("a-v3", { task_id: "a", root_task_id: "a", aggregate: { type: "task", id: "a", version: 3 } });
  const first = store.append(pendingEvent);
  assert.ok(first.ok && first.result === "pending");
  const notified: number[] = [];
  store.subscribe((stored) => notified.push(stored.sequence));
  const again = store.append(pendingEvent);
  assert.ok(again.ok && again.result === "duplicate" && again.stored === null);
  assert.equal(store.size(), 2);
  assert.deepEqual(notified, []);
});

test("A-B6: com o armazenamento cheio, mesmo (source, event_id) com conteúdo diferente é erro de integridade", () => {
  const { store, notified } = fullStore();
  const changed = store.append(taskEvent("a", { payload: { state: "queued" } }));
  assert.ok(!changed.ok && /conteúdo diferente/.test(changed.error));
  assert.equal(store.size(), 2);
  // O original continua reconhecido como tal.
  const again = store.append(taskEvent("a"));
  assert.ok(again.ok && again.result === "duplicate");
  assert.deepEqual(notified, []);
});

test("A-B6: com o armazenamento cheio, outro event_id com versão de agregado conflitante é recusado por capacidade", () => {
  // Mesmo agregado ("a", versão 1, já gravada), outro event_id: no fluxo normal seria conflito de versão.
  const conflicting = taskEvent("a-bis", { task_id: "a", root_task_id: "a", aggregate: { type: "task", id: "a", version: 1 } });
  const withRoom = createInMemoryEventStore({ maxEvents: 10 });
  assert.ok(withRoom.append(taskEvent("a")).ok);
  const normal = withRoom.append(conflicting);
  assert.ok(!normal.ok && /Conflito/.test(normal.error), "controle: com espaço, é conflito de versão");

  const { store, notified } = fullStore();
  const before = store.list();
  const result = store.append(conflicting);
  assert.ok(!result.ok && /capacidade/.test(result.error));
  assert.equal(store.size(), 2);
  assert.deepEqual(store.list(), before);
  assert.deepEqual(notified, [], "recusa não notifica assinantes");
});

test("A-B6: com o armazenamento cheio, evento novo é recusado por capacidade e nunca passa a ser duplicata", () => {
  const { store, notified } = fullStore();
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = store.append(taskEvent("c"));
    assert.ok(!result.ok && /capacidade/.test(result.error), `tentativa ${attempt}`);
  }
  assert.equal(store.size(), 2);
  assert.deepEqual(notified, []);
});

test("A-B6: com o armazenamento cheio, mesmo event_id de outra fonte é evento novo (recusado por capacidade)", () => {
  const { store } = fullStore();
  const otherSource = store.append(taskEvent("a", { source: "urn:agentes:outra-fonte" }));
  assert.ok(!otherSource.ok && /capacidade/.test(otherSource.error));
  assert.equal(store.size(), 2);
});

test("A-B6: com o armazenamento cheio, reentrega idêntica com chaves em outra ordem é duplicata", () => {
  const { store, notified } = fullStore();
  const original = taskEvent("a");
  // Mesmo conteúdo, ordem das chaves invertida no envelope e no agregado.
  const reordered = Object.fromEntries(
    Object.entries(original)
      .reverse()
      .map(([key, value]) => [key, key === "aggregate" ? { version: 1, id: "a", type: "task" } : value]),
  );
  assert.deepEqual(reordered, original, "controle: semanticamente iguais");
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(original), "controle: textualmente diferentes");
  const again = store.append(reordered);
  assert.ok(again.ok && again.result === "duplicate" && again.stored === null, again.ok ? again.result : again.error);
  assert.equal(store.size(), 2);
  assert.deepEqual(notified, []);
});

test("A-B6: com o armazenamento cheio, evento inválido é recusado pela validação do contrato, não pela capacidade", () => {
  const cases: Array<[unknown, RegExp]> = [
    [null, /Evento precisa ser um objeto/],
    ["x", /Evento precisa ser um objeto/],
    // Mesmo (source, event_id) de um evento gravado: sem validação, seria erro de integridade.
    [taskEvent("a", { schema_version: "9" }), /schema_version nao suportada/],
    // event_id novo: sem validação, seria erro de capacidade.
    [taskEvent("d", { event_type: "shell" }), /Tipo de evento desconhecido: shell/],
    [taskEvent("e", { occurred_at: "2026-02-30T00:00:00Z" }), /occurred_at precisa seguir RFC 3339/],
  ];
  const { store, notified } = fullStore();
  for (const [bad, expected] of cases) {
    const withRoom = createInMemoryEventStore({ maxEvents: 10 }).append(bad);
    const result = store.append(bad);
    assert.ok(!result.ok && !withRoom.ok, JSON.stringify(bad));
    assert.match(result.error, expected, JSON.stringify(bad));
    assert.equal(result.error, withRoom.error, `mesma mensagem do caminho com espaço: ${JSON.stringify(bad)}`);
  }
  assert.equal(store.size(), 2);
  assert.deepEqual(notified, []);
});

/** Event Store cheio ("a" e "b", `maxEvents: 2`) com observador de `tracker.register` (C2: o tracker é sempre o real). */
function fullStoreObserved() {
  let registerCalls = 0;
  const store = createEventStoreObservingRegister({ maxEvents: 2 }, () => {
    registerCalls++;
  });
  assert.ok(store.append(taskEvent("a")).ok);
  assert.ok(store.append(taskEvent("b")).ok);
  assert.equal(registerCalls, 2, "controle: com espaço, o tracker é chamado uma vez por append");
  const notified: number[] = [];
  store.subscribe((stored) => notified.push(stored.sequence));
  return { store, notified, registerCalls: () => registerCalls };
}

test("A-B6 F2: com o armazenamento cheio, nenhuma entrada chega ao tracker", () => {
  const { store, notified, registerCalls } = fullStoreObserved();
  const before = store.list();

  const refused = store.append(taskEvent("c"));
  assert.ok(!refused.ok && /capacidade/.test(refused.error), "evento novo: capacidade");
  const again = store.append(taskEvent("a"));
  assert.ok(again.ok && again.result === "duplicate" && again.stored === null, "reentrega idêntica: duplicate");
  const changed = store.append(taskEvent("b", { payload: { state: "queued" } }));
  assert.ok(!changed.ok && /conteúdo diferente/.test(changed.error), "conteúdo diferente: integridade");
  const invalid = store.append(taskEvent("d", { event_type: "shell" }));
  assert.ok(!invalid.ok && /Tipo de evento desconhecido/.test(invalid.error), "inválido: validação");

  assert.equal(registerCalls(), 2, "nenhuma chamada a tracker.register com o armazenamento cheio");
  assert.equal(store.size(), 2);
  assert.deepEqual(store.list(), before);
  assert.deepEqual(notified, []);
});

test("A-B6 C2: o observador não interfere no registro, mesmo quando lança erro", () => {
  const store = createEventStoreObservingRegister({ maxEvents: 10 }, () => {
    throw new Error("observador com defeito");
  });
  const first = store.append(taskEvent("a"));
  assert.ok(first.ok && first.result === "accepted");
  const again = store.append(taskEvent("a"));
  assert.ok(again.ok && again.result === "duplicate");
  const changed = store.append(taskEvent("a", { payload: { state: "queued" } }));
  assert.ok(!changed.ok && /conteúdo diferente/.test(changed.error));
  assert.equal(store.size(), 1);
});

test("A-B6 C2: append reentrante feito pelo observador é recusado e não ultrapassa a capacidade", () => {
  const inner: Array<ReturnType<ReturnType<typeof createInMemoryEventStore>["append"]>> = [];
  let store: ReturnType<typeof createInMemoryEventStore> | undefined;
  store = createEventStoreObservingRegister({ maxEvents: 1 }, () => {
    if (store) inner.push(store.append(taskEvent("b")));
  });
  const outer = store.append(taskEvent("a"));
  assert.ok(outer.ok && outer.result === "accepted", "o append externo segue normalmente");
  assert.equal(inner.length, 1);
  assert.ok(!inner[0]!.ok && /reentrante/.test(inner[0]!.error), "o append reentrante é recusado");
  assert.equal(store.size(), 1, "capacidade 1 respeitada");
  assert.deepEqual(store.list().map((e) => [e.sequence, e.event.event_id]), [[1, "a"]]);
  // Fora da observação, o store continua funcionando (e agora está cheio).
  const after = store.append(taskEvent("b"));
  assert.ok(!after.ok && /capacidade/.test(after.error));
});

test("A-B6 F2: a fábrica interna com observador não é usada literalmente pelo código de produção", () => {
  // Detecta usos literais do nome (proteção contra regressão); não é controle de acesso.
  const srcDir = fileURLToPath(new URL("../src/", import.meta.url));
  const users = (readdirSync(srcDir, { recursive: true }) as string[])
    .filter((file) => file.endsWith(".ts"))
    .filter((file) => readFileSync(`${srcDir}/${file}`, "utf8").includes("createEventStoreObservingRegister"))
    .map((file) => file.replaceAll("\\", "/"));
  assert.deepEqual(users, ["events/eventStore.ts"]);
});

const INVALID_MAX_EVENTS: unknown[] = [
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY,
  -1,
  1.5,
  Number.MAX_SAFE_INTEGER + 1,
  "10",
  null,
  undefined,
];

test("maxEvents inválido é recusado na criação, nas duas fábricas (revisão de segurança A-B6, F5 e C4)", () => {
  const factories: Array<[string, (maxEvents: unknown) => unknown]> = [
    ["createInMemoryEventStore", (maxEvents) => createInMemoryEventStore({ maxEvents: maxEvents as number })],
    ["createEventStoreObservingRegister", (maxEvents) => createEventStoreObservingRegister({ maxEvents: maxEvents as number }, () => {})],
  ];
  for (const [name, create] of factories) {
    for (const maxEvents of INVALID_MAX_EVENTS) {
      assert.throws(() => create(maxEvents), { name: "RangeError", message: "maxEvents precisa ser um inteiro maior ou igual a 0" }, `${name}: ${String(maxEvents)}`);
    }
    for (const maxEvents of [0, 1, 10_000]) {
      assert.doesNotThrow(() => create(maxEvents), `${name}: ${maxEvents}`);
    }
  }
});

test("A-B6 C1: maxEvents é lido uma única vez; getter e alteração posterior não mudam o limite", () => {
  let reads = 0;
  const withGetter = {
    get maxEvents() {
      reads++;
      return reads === 1 ? 1 : Number.NaN;
    },
  };
  const viaGetter = createInMemoryEventStore(withGetter);
  assert.ok(viaGetter.append(taskEvent("a")).ok);
  const refusedByGetter = viaGetter.append(taskEvent("b"));
  assert.ok(!refusedByGetter.ok && /capacidade/.test(refusedByGetter.error), "getter: o limite 1 continua valendo");
  assert.equal(reads, 1, "getter lido uma única vez");

  const mutable = { maxEvents: 1 };
  const viaMutation = createInMemoryEventStore(mutable);
  mutable.maxEvents = Number.NaN;
  assert.ok(viaMutation.append(taskEvent("a")).ok);
  const refusedByMutation = viaMutation.append(taskEvent("b"));
  assert.ok(!refusedByMutation.ok && /capacidade/.test(refusedByMutation.error), "mutação: o limite 1 continua valendo");
  assert.equal(viaMutation.size(), 1);
});

test("A-B6: maxEvents 0 recusa todo evento válido por capacidade, inclusive reentregas", () => {
  const store = createInMemoryEventStore({ maxEvents: 0 });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = store.append(taskEvent("z"));
    assert.ok(!result.ok && /capacidade/.test(result.error), `tentativa ${attempt}`);
  }
  assert.equal(store.size(), 0);
});

test("listagem paginada com limites e cópias isoladas", () => {
  const store = createInMemoryEventStore({ maxEvents: 1000 });
  for (let i = 1; i <= 5; i++) store.append(validEvent({ event_id: `e${i}`, task_id: `t${i}`, root_task_id: `t${i}`, aggregate: { type: "task", id: `t${i}`, version: 1 } }));
  assert.deepEqual(store.list({ after: 2, limit: 2 }).map((e) => e.sequence), [3, 4]);
  assert.equal(store.list({ limit: 10_000 }).length, Math.min(5, MAX_LIST_LIMIT));
  assert.equal(store.list({ limit: 0 }).length, 1);
  const first = store.list()[0] as StoredEvent;
  (first.event.payload as Record<string, unknown>).state = "adulterado";
  assert.equal((store.list()[0]?.event.payload as Record<string, unknown>).state, "planned");
});

test("assinantes recebem eventos; erro de um assinante não afeta gravação nem os demais", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  const received: number[] = [];
  store.subscribe(() => {
    throw new Error("assinante defeituoso");
  });
  const unsubscribe = store.subscribe((stored) => received.push(stored.sequence));
  assert.ok(store.append(validEvent()).ok);
  unsubscribe();
  store.append(validEvent({ event_id: "e2", aggregate: { type: "task", id: "task-1", version: 2 } }));
  assert.deepEqual(received, [1]);
});

test("estado dos agentes começa em repouso e só aceita atualizações válidas pelo contrato", () => {
  const state = createAgentStateStore(["coordinator", "developer"], fixedNow);
  assert.deepEqual(state.snapshot().agents.map((a) => a.status), ["resting", "resting"]);
  const seen: string[] = [];
  state.subscribe((s) => seen.push(s.agents[0]?.status ?? ""));
  state.update("coordinator", { status: "working", currentTask: "Planejando", lastActivityAt: "2026-11-23T12:00:00Z" });
  assert.deepEqual(seen, ["working"]);
  assert.throws(() => state.update("intruso", { status: "working" }), /desconhecido/);
  assert.throws(() => state.update("developer", { status: "hacking" as "working" }), /status inválido/);
  assert.throws(() => state.update("developer", { currentTask: "<script>\n" }), /currentTask inválida/);
  assert.equal(state.snapshot().agents[1]?.status, "resting");
});

test("evento maior que o limite ou não serializável é recusado (revisão do Bloco 2)", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  const huge = store.append(validEvent({ payload: { state: "planned", blob: "x".repeat(MAX_EVENT_BYTES) } }));
  assert.ok(!huge.ok && /maior que/.test(huge.error));
  const bigint = store.append(validEvent({ payload: { n: 1n } }));
  assert.ok(!bigint.ok && /serializável/.test(bigint.error));
  const cyclic: Record<string, unknown> = validEvent();
  (cyclic.payload as Record<string, unknown>).self = cyclic;
  assert.equal(store.append(cyclic).ok, false);
  assert.equal(store.size(), 0);
});

test("o que é gravado é exatamente o que foi validado: toJSON, getters e valores não JSON (revisão M2)", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  // toJSON não fura o limite: o objeto gravado é o serializado (pequeno), não o vivo (5 MB).
  const withToJson = { ...validEvent(), payload: { state: "planned", blob: "x".repeat(5_000_000) }, toJSON: () => validEvent({ event_id: "tojson" }) };
  const r1 = store.append(withToJson);
  assert.ok(r1.ok && r1.stored);
  assert.equal(JSON.stringify(r1.stored.event).length < 2000, true);
  // Getter que muda de valor: a validação e a gravação usam a mesma leitura.
  let reads = 0;
  const shifting = validEvent({ event_id: "getter", task_id: "g", root_task_id: "g", aggregate: { type: "task", id: "g", version: 1 } });
  Object.defineProperty(shifting, "schema_version", { enumerable: true, get: () => (++reads <= 1 ? "1.0" : "9.9") });
  const r2 = store.append(shifting);
  assert.ok(r2.ok && r2.stored);
  assert.equal(r2.stored.event.schema_version, "1.0");
  for (const stored of store.list()) assert.equal(stored.event.schema_version, "1.0");
  // NaN vira null já na validação (sem divergência entre o gravado e o devolvido pela API).
  const r3 = store.append(validEvent({ event_id: "nan", task_id: "n", root_task_id: "n", aggregate: { type: "task", id: "n", version: 1 }, payload: { state: "planned", score: Number.NaN } }));
  assert.ok(r3.ok && r3.stored);
  assert.equal((r3.stored.event.payload as Record<string, unknown>).score, null);
});

test("R-04: chave '__proto__' no payload é gravada como dado e a reentrega idêntica é duplicata", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  const raw = JSON.stringify(validEvent({ payload: { state: "planned" } })).replace('"payload":{', '"payload":{"__proto__":{"injected":true},');
  const first = store.append(JSON.parse(raw));
  assert.ok(first.ok && first.result === "accepted");
  const stored = store.list()[0]!;
  assert.ok(Object.hasOwn(stored.event.payload, "__proto__"));
  assert.equal(Object.getPrototypeOf(stored.event.payload), Object.prototype);
  assert.equal((stored.event.payload as Record<string, unknown>).injected, undefined);
  assert.equal(JSON.stringify(stored.event), JSON.stringify(JSON.parse(raw)));
  const again = store.append(JSON.parse(raw));
  assert.ok(again.ok && again.result === "duplicate");
});

test("erros internos não vazam para o chamador (revisão B6)", () => {
  const store = createInMemoryEventStore({ maxEvents: 10 });
  let deep: Record<string, unknown> = {};
  const root = deep;
  for (let i = 0; i < 20_000; i++) deep = (deep.next = {}) as Record<string, unknown>;
  const result = store.append(validEvent({ payload: { state: "planned", root } }));
  assert.equal(result.ok, false);
  assert.doesNotMatch((result as { error: string }).error, /call stack/i);
});

test("A3: reserva de planejamento separa a capacidade; nenhum produtor esgota o outro e nada é descartado", () => {
  const store = createInMemoryEventStore({ maxEvents: 6, planningReserve: 3 });
  // Pipeline enche a sua parte (3) e é recusado explicitamente; o planejamento continua com espaço.
  for (const id of ["a", "b", "c"]) assert.equal(store.append(taskEvent(id)).ok, true);
  const refused = store.append(taskEvent("d"));
  assert.deepEqual(refused, { ok: false, error: "capacidade do Event Store atingida" });
  assert.equal(store.append(taskEvent("a")).ok, true, "reentrega idêntica continua duplicata");
  const plan = store.stageBatch([taskEvent("p1"), taskEvent("p2")]);
  assert.ok(plan.ok);
  plan.staged.publish();
  assert.equal(store.planningSize(), 2);
  // Lote que passaria da reserva é recusado inteiro; o que cabe é aceito.
  const over = store.stageBatch([taskEvent("p3"), taskEvent("p4")]);
  assert.equal(over.ok ? "ok" : over.code, "event-capacity-exceeded");
  const last = store.stageBatch([taskEvent("p3")]);
  assert.ok(last.ok);
  last.staged.publish();
  // Ordem e integridade: sequência única e contígua, na ordem de gravação; total ≤ maxEvents.
  assert.deepEqual(store.list().map((stored) => [stored.sequence, stored.event.event_id]), [[1, "a"], [2, "b"], [3, "c"], [4, "p1"], [5, "p2"], [6, "p3"]]);
  assert.equal(store.size(), 6);
  // Restauração devolve a reserva consumida.
  last.staged.restore();
  assert.equal(store.planningSize(), 2);
  assert.equal(store.stageBatch([taskEvent("p5")]).ok, true);
  // O pipeline continua recusado mesmo com espaço livre na reserva do planejamento.
  assert.equal(store.append(taskEvent("e")).ok, false);
});

test("A3: sem reserva (chat desligado) o planejamento não grava e o pipeline usa toda a capacidade; reserva inválida falha na criação", () => {
  const store = createInMemoryEventStore({ maxEvents: 2 });
  assert.equal(store.stageBatch([taskEvent("p")]).ok ? "ok" : "recusado", "recusado");
  assert.equal(store.append(taskEvent("a")).ok, true);
  assert.equal(store.append(taskEvent("b")).ok, true);
  for (const planningReserve of [-1, 3, 1.5, Number.NaN, "1" as unknown as number]) {
    assert.throws(() => createInMemoryEventStore({ maxEvents: 2, planningReserve }), RangeError, String(planningReserve));
  }
});

test("A3-1: restore recusa desfazer quando algo foi gravado depois do lote (nada notificado é apagado)", () => {
  const store = createInMemoryEventStore({ maxEvents: 10, planningReserve: 5 });
  const staged = store.stageBatch([taskEvent("p1")]);
  assert.ok(staged.ok);
  staged.staged.publish();
  assert.equal(store.append(taskEvent("depois")).ok, true);
  assert.throws(() => staged.staged.restore(), /mudou/);
  assert.deepEqual(store.list().map((stored) => stored.event.event_id), ["p1", "depois"]);
  assert.equal(store.planningSize(), 1);
});
