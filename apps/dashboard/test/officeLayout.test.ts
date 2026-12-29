/**
 * Layout do escritório 3D: cada agente do catálogo precisa de uma estação
 * própria, dentro do piso e sem sobreposição. Regressão: a cena tinha quatro
 * estações fixas e `agents.slice(0, 4)` escondia cinco dos nove agentes.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { agentCatalog } from "../src/data/agentCatalog.ts";
import { demoAgents } from "../src/mocks/agents.ts";
import {
  AGENT_FOOTPRINT_RADIUS,
  BACK_WALL_Z,
  buildOfficeStations,
  DESK_SIZE,
  LEFT_WALL_X,
  LOUNGE_BOUNDS,
  OFFICE_FLOOR,
} from "../src/features/virtual-office/officeLayout.ts";

const halfW = OFFICE_FLOOR.width / 2;
const halfD = OFFICE_FLOOR.depth / 2;

test("o catálogo e o provider demo têm nove agentes com ids únicos", () => {
  assert.equal(agentCatalog.length, 9);
  assert.equal(demoAgents.length, 9);
  assert.equal(new Set(demoAgents.map((agent) => agent.id)).size, 9);
});

test("há uma estação (mesa + personagem) para cada um dos nove agentes", () => {
  const stations = buildOfficeStations(demoAgents.length);
  assert.equal(stations.length, 9);
  const keys = new Set(stations.map((s) => s.agent.join(",")));
  assert.equal(keys.size, 9, "posições de personagem repetidas");
});

test("personagem fica atrás da mesa, de frente para a câmera (+z)", () => {
  for (const { agent, desk } of buildOfficeStations(9)) {
    assert.equal(agent[0], desk[0]);
    assert.ok(desk[2] > agent[2], "a mesa deve ficar entre o personagem e a câmera");
  }
});

test("estações ficam dentro do piso, sem colidir com paredes ou com a área de convivência", () => {
  const [lx0, lx1, lz0, lz1] = LOUNGE_BOUNDS;
  for (const { desk, agent } of buildOfficeStations(9)) {
    assert.ok(Math.abs(desk[0]) + DESK_SIZE.width / 2 < halfW, `mesa fora do piso: ${desk}`);
    assert.ok(desk[2] + DESK_SIZE.depth / 2 < halfD, `mesa fora do piso: ${desk}`);
    assert.ok(agent[2] - AGENT_FOOTPRINT_RADIUS > BACK_WALL_Z + 0.5, `personagem colado na parede do fundo: ${agent}`);
    assert.ok(agent[0] - AGENT_FOOTPRINT_RADIUS > LEFT_WALL_X + 0.5, `personagem colado na parede esquerda: ${agent}`);
    const deskOverlapsLounge =
      desk[0] + DESK_SIZE.width / 2 > lx0 && desk[0] - DESK_SIZE.width / 2 < lx1 &&
      desk[2] + DESK_SIZE.depth / 2 > lz0 && desk[2] - DESK_SIZE.depth / 2 < lz1;
    assert.ok(!deskOverlapsLounge, `mesa sobre a área de convivência: ${desk}`);
  }
});

test("personagens não se sobrepõem a outros personagens nem a mesas alheias", () => {
  const stations = buildOfficeStations(9);
  stations.forEach((a, i) => {
    stations.forEach((b, j) => {
      if (i === j) return;
      const dist = Math.hypot(a.agent[0] - b.agent[0], a.agent[2] - b.agent[2]);
      assert.ok(dist > 2 * AGENT_FOOTPRINT_RADIUS + 1, `personagens ${i} e ${j} próximos demais`);
      const insideDeskX = Math.abs(a.agent[0] - b.desk[0]) < DESK_SIZE.width / 2 + AGENT_FOOTPRINT_RADIUS;
      const insideDeskZ = Math.abs(a.agent[2] - b.desk[2]) < DESK_SIZE.depth / 2 + AGENT_FOOTPRINT_RADIUS;
      assert.ok(!(insideDeskX && insideDeskZ), `personagem ${i} dentro da mesa ${j}`);
    });
  });
});

test("quantidades menores continuam válidas e centralizadas", () => {
  assert.deepEqual(buildOfficeStations(0), []);
  assert.equal(buildOfficeStations(4).length, 4);
  const one = buildOfficeStations(1);
  assert.equal(one[0]?.agent[0], 0);
});
