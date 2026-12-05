/**
 * Enquadramento da câmera do escritório 3D (puro, testável no Node).
 *
 * Calcula a menor distância, ao longo de uma direção fixa, em que todos os
 * pontos de interesse (estações, personagens e rótulos) cabem no frustum da
 * câmera perspectiva, para qualquer proporção de tela.
 */

import type { OfficeStation, Vec3 } from "./officeLayout.ts";

export interface CameraFit {
  position: Vec3;
  target: Vec3;
  distance: number;
}

export interface CameraFitOptions {
  /** Campo de visão vertical em graus. */
  fovDeg: number;
  aspect: number;
  /** Ângulo horizontal a partir de +z (radianos). */
  azimuth: number;
  /** Elevação acima do plano do piso (radianos). */
  elevation: number;
  /** Fração do frustum usada (margem visual), 0–1. */
  fill: number;
}

/** Altura até o topo do rótulo flutuante sobre o personagem. */
const LABEL_TOP_Y = 2.95;
/** Folga horizontal ao redor das estações (mesa, tapete). */
const STATION_PAD_X = 1.1;
const STATION_PAD_BACK = 0.6;
const STATION_PAD_FRONT = 1.35;

/** Pontos que precisam caber na tela: a caixa das estações, do piso ao rótulo. */
export function framingPoints(stations: readonly OfficeStation[]): Vec3[] {
  if (stations.length === 0) return [[0, 0, 0]];
  const xs = stations.map((s) => s.agent[0]);
  const zs = stations.map((s) => s.agent[2]);
  const minX = Math.min(...xs) - STATION_PAD_X;
  const maxX = Math.max(...xs) + STATION_PAD_X;
  const minZ = Math.min(...zs) - STATION_PAD_BACK;
  const maxZ = Math.max(...zs) + STATION_PAD_FRONT;
  const points: Vec3[] = [];
  for (const x of [minX, maxX]) for (const z of [minZ, maxZ]) for (const y of [0, LABEL_TOP_Y]) points.push([x, y, z]);
  return points;
}

export function fitCamera(points: readonly Vec3[], options: CameraFitOptions): CameraFit {
  const { fovDeg, aspect, azimuth, elevation, fill } = options;
  // Alvo: centro da caixa dos pontos.
  const axis = (i: 0 | 1 | 2) => {
    const values = points.map((p) => p[i]);
    return (Math.min(...values) + Math.max(...values)) / 2;
  };
  const target: Vec3 = [axis(0), axis(1) * 0.55, axis(2)];

  // Base da câmera: dir (alvo → câmera), right e up ortonormais.
  const dir: Vec3 = [
    Math.cos(elevation) * Math.sin(azimuth),
    Math.sin(elevation),
    Math.cos(elevation) * Math.cos(azimuth),
  ];
  const right: Vec3 = normalize(cross([0, 1, 0], dir));
  const up: Vec3 = cross(dir, right);

  const tanV = Math.tan(((fovDeg * Math.PI) / 180) / 2) * fill;
  const tanH = tanV * Math.max(aspect, 0.1);

  let distance = 0;
  for (const point of points) {
    const p: Vec3 = [point[0] - target[0], point[1] - target[1], point[2] - target[2]];
    const along = dot(p, dir);
    const x = Math.abs(dot(p, right));
    const y = Math.abs(dot(p, up));
    distance = Math.max(distance, along + x / tanH, along + y / tanV);
  }

  return {
    distance,
    target,
    position: [target[0] + dir[0] * distance, target[1] + dir[1] * distance, target[2] + dir[2] * distance],
  };
}

/** Ângulos por proporção: telas estreitas olham mais de frente (a grade fica mais estreita). */
export function viewAnglesFor(aspect: number): { azimuth: number; elevation: number } {
  const t = Math.min(1, Math.max(0, (aspect - 0.8) / (1.6 - 0.8)));
  return { azimuth: 0.18 + t * 0.4, elevation: 0.78 - t * 0.12 };
}

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(a: Vec3): Vec3 {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}
