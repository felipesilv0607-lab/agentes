/**
 * Identidade visual dos nove personagens e enquadramento da câmera do
 * escritório 3D (módulos puros, sem WebGL).
 */

import test from "node:test";
import assert from "node:assert/strict";

import { agentCatalog } from "../src/data/agentCatalog.ts";
import { agentAppearance, appearanceFor, fallbackAppearance } from "../src/features/virtual-office/agentAppearance.ts";
import { fitCamera, framingPoints, viewAnglesFor } from "../src/features/virtual-office/cameraFit.ts";
import { buildOfficeStations } from "../src/features/virtual-office/officeLayout.ts";
import type { Vec3 } from "../src/features/virtual-office/officeLayout.ts";

const HEX = /^#[0-9a-f]{6}$/i;

test("cada agente do catálogo tem aparência própria, e nenhuma sobra fora do catálogo", () => {
  const catalogIds = agentCatalog.map((agent) => agent.id).sort();
  assert.deepEqual(Object.keys(agentAppearance).sort(), catalogIds);
});

test("os nove personagens são visualmente distintos (sigla, cabelo, roupa, objeto e emblema únicos)", () => {
  const all = Object.values(agentAppearance);
  for (const key of ["badge", "hair", "outfit", "deskProp", "emblem"] as const) {
    assert.equal(new Set(all.map((a) => a[key])).size, all.length, `${key} repetido entre agentes`);
  }
  // As cores de identidade vêm do catálogo e também são únicas.
  assert.equal(new Set(agentCatalog.map((a) => a.accentColor.toLowerCase())).size, agentCatalog.length);
});

test("cores da aparência são hexadecimais válidas", () => {
  for (const [id, a] of Object.entries(agentAppearance)) {
    for (const key of ["hairColor", "skin", "trim", "pants"] as const) {
      assert.match(a[key], HEX, `${id}.${key}`);
    }
  }
});

test("id desconhecido (ou chave do protótipo) recebe a aparência neutra", () => {
  assert.equal(appearanceFor("nao-existe"), fallbackAppearance);
  assert.equal(appearanceFor("constructor"), fallbackAppearance);
  assert.equal(appearanceFor("__proto__"), fallbackAppearance);
  assert.equal(appearanceFor("developer"), agentAppearance.developer);
});

/** Projeta um ponto e confere se cabe no frustum (com a mesma margem do ajuste). */
function insideFrustum(point: Vec3, fit: ReturnType<typeof fitCamera>, fovDeg: number, aspect: number): boolean {
  const [cx, cy, cz] = fit.position;
  const [tx, ty, tz] = fit.target;
  const f = normalize([tx - cx, ty - cy, tz - cz]);
  const r = normalize(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const p: Vec3 = [point[0] - cx, point[1] - cy, point[2] - cz];
  const depth = dot(p, f);
  const tanV = Math.tan((fovDeg * Math.PI) / 360);
  return depth > 0 && Math.abs(dot(p, r)) <= depth * tanV * aspect + 1e-6 && Math.abs(dot(p, u)) <= depth * tanV + 1e-6;
}

test("a câmera enquadra as nove estações em desktop, tablet e celular", () => {
  const points = framingPoints(buildOfficeStations(9));
  for (const aspect of [1.82, 1.25, 0.95, 0.8]) {
    const fit = fitCamera(points, { fovDeg: 40, aspect, ...viewAnglesFor(aspect), fill: 0.94 });
    assert.ok(Number.isFinite(fit.distance) && fit.distance > 0, `distância inválida para ${aspect}`);
    for (const point of points) {
      assert.ok(insideFrustum(point, fit, 40, aspect), `ponto ${point} fora da tela na proporção ${aspect}`);
    }
  }
});

test("tela estreita aproxima a vista frontal e não aproxima demais em tela larga", () => {
  const narrow = viewAnglesFor(0.8);
  const wide = viewAnglesFor(1.8);
  assert.ok(narrow.azimuth < wide.azimuth);
  const points = framingPoints(buildOfficeStations(9));
  const wideFit = fitCamera(points, { fovDeg: 40, aspect: 1.8, ...wide, fill: 0.94 });
  const narrowFit = fitCamera(points, { fovDeg: 40, aspect: 0.8, ...narrow, fill: 0.94 });
  assert.ok(narrowFit.distance > wideFit.distance, "no celular a câmera precisa recuar para caber a largura");
});

function dot(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(a: Vec3): Vec3 {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
