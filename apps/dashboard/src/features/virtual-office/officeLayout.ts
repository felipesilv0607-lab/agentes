/**
 * Layout das estações do escritório 3D.
 *
 * Gera uma estação (personagem + mesa) para cada agente recebido, em uma grade
 * de até três colunas, dentro dos limites do piso. O personagem fica atrás da
 * mesa, de frente para a câmera (+z), para que rosto e acessórios fiquem visíveis.
 */

export type Vec3 = [number, number, number];

export interface OfficeStation {
  /** Posição do personagem (centro da cadeira, no piso). */
  agent: Vec3;
  /** Centro da mesa, à frente do personagem. */
  desk: Vec3;
}

/** Piso: caixa centrada na origem. */
export const OFFICE_FLOOR = { width: 12.6, depth: 9.4 } as const;
/** Face interna da parede do fundo e da parede esquerda. */
export const BACK_WALL_Z = -OFFICE_FLOOR.depth / 2;
export const LEFT_WALL_X = -OFFICE_FLOOR.width / 2;
export const DESK_SIZE = { width: 1.75, depth: 0.9 } as const;
/** Distância personagem → centro da mesa no eixo z. */
export const DESK_OFFSET_Z = 0.82;
/** Raio ocupado pelo personagem e pela cadeira. */
export const AGENT_FOOTPRINT_RADIUS = 0.42;
/** Área de convivência (canto frontal esquerdo): [xMin, xMax, zMin, zMax]. */
export const LOUNGE_BOUNDS = [-6.1, -3.9, 3.35, 4.6] as const;

const MAX_COLUMNS = 3;
const COLUMN_SPACING = 3.6;
/** Faixa de profundidade disponível para os personagens. */
const AGENT_Z_BACK = -3.05;
const AGENT_Z_FRONT = 1.75;

export function buildOfficeStations(count: number): OfficeStation[] {
  const total = Math.max(0, Math.floor(count));
  if (total === 0) return [];

  const columns = Math.min(MAX_COLUMNS, total);
  const rows = Math.ceil(total / columns);
  const rowSpacing = rows > 1 ? (AGENT_Z_FRONT - AGENT_Z_BACK) / (rows - 1) : 0;
  const firstRowZ = rows > 1 ? AGENT_Z_BACK : (AGENT_Z_BACK + AGENT_Z_FRONT) / 2;

  const stations: OfficeStation[] = [];
  for (let index = 0; index < total; index += 1) {
    const row = Math.floor(index / columns);
    const column = index % columns;
    // Centraliza linhas incompletas (ex.: a última linha com 1 ou 2 agentes).
    const inRow = Math.min(columns, total - row * columns);
    const x = (column - (inRow - 1) / 2) * COLUMN_SPACING;
    const z = firstRowZ + row * rowSpacing;
    stations.push({ agent: [x, 0, z], desk: [x, 0, z + DESK_OFFSET_Z] });
  }
  return stations;
}
