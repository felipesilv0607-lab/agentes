/**
 * V08 (ADR 0003 rev. 6, seção 4.2): custo do `fork()` com o Event Store cheio.
 *
 * Medição local (2026-12-14, Windows, Node 24.15, 9 989 eventos + lote de 11 =
 * capacidade de 10 000): estágio + publicação com mediana ~4 ms e máximo ~20 ms
 * em 50 repetições (medição avulsa); o teste usa 31 repetições. Limite fixado: **mediana ≤ 50 ms** (margem ~12× para
 * runners mais lentos). Acima disso, avaliar o registro de desfazer (undo log)
 * da seção 4.2 antes de qualquer rota POST.
 */

import assert from "node:assert/strict";
import { it } from "node:test";
import { createInMemoryEventStore } from "../src/events/eventStore.ts";

export const FORK_MEDIAN_LIMIT_MS = 50;

const event = (id: string) => ({
  event_id: `${id}-1`,
  source: "agentes://runtime/planning",
  event_type: "task",
  schema_version: "1.0",
  occurred_at: "2026-12-14T12:00:00Z",
  task_id: id,
  root_task_id: id,
  aggregate: { type: "task", id, version: 1 },
  payload: { state: "planned", created_at: "2026-12-14T12:00:00Z" },
});

it(`V08: estágio + publicação de um lote de 11 eventos com o Event Store cheio tem mediana ≤ ${FORK_MEDIAN_LIMIT_MS} ms`, () => {
  // Configuração do runtime com chat (A3): metade reservada ao planejamento; ambas as partes cheias.
  const store = createInMemoryEventStore({ maxEvents: 10_000, planningReserve: 5_000 });
  for (let i = 0; i < 5_000; i += 1) assert.equal(store.append(event(`t${i}`)).ok, true);
  for (let i = 0; i < 4_989; i += 1) {
    const filler = store.stageBatch([event(`p${i}`)]);
    assert.ok(filler.ok);
    filler.staged.publish();
  }
  const batch = Array.from({ length: 11 }, (_, i) => event(`b${i}`));
  const times: number[] = [];
  for (let run = 0; run < 31; run += 1) {
    const start = process.hrtime.bigint();
    const staged = store.stageBatch(batch);
    assert.ok(staged.ok);
    staged.staged.publish();
    times.push(Number(process.hrtime.bigint() - start) / 1e6);
    assert.equal(store.size(), 10_000);
    staged.staged.restore();
  }
  times.sort((a, b) => a - b);
  const median = times[15]!;
  assert.ok(median <= FORK_MEDIAN_LIMIT_MS, `mediana ${median.toFixed(2)} ms acima do limite`);
  // O lote seguinte não cabe: capacidade total respeitada, nada descartado.
  const full = store.stageBatch([...batch, event("extra")]);
  assert.equal(full.ok ? "ok" : full.code, "event-capacity-exceeded");
});
