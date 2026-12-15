/**
 * Ambiente do escritório 3D: sala, estações de trabalho e objetos de cena.
 * Só geometria primitiva e materiais simples (sem texturas nem assets externos).
 */

import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import * as THREE from "three";
import type { AgentStatus } from "../../types/agent";
import type { DeskProp } from "./agentAppearance";
import { BACK_WALL_Z, DESK_OFFSET_Z, DESK_SIZE, LEFT_WALL_X, LOUNGE_BOUNDS, OFFICE_FLOOR } from "./officeLayout";

export const DESK_TOP_Y = 0.76;

const WOOD = "#7a5b45";
const WOOD_EDGE = "#5e4535";
const FRAME = "#3a4556";
const CHAIR = "#2b3546";

/** Cor da tela do laptop conforme o estado (o lado do agente). */
const SCREEN_BY_STATUS: Record<AgentStatus, string> = {
  working: "#5fd3a0",
  thinking: "#8db5ff",
  waiting: "#d7bd7c",
  paused: "#6b7486",
  resting: "#2b3546",
  completed: "#83d3a0",
  error: "#ff8585",
};

/** Estação: tapete, cadeira, mesa, laptop e o objeto da função. Origem = posição do personagem. */
export function Workstation({
  accent,
  status,
  deskProp,
  selected,
  hovered,
}: {
  accent: string;
  status: AgentStatus;
  deskProp: DeskProp;
  selected: boolean;
  hovered: boolean;
}) {
  const ring = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (!ring.current) return;
    const material = ring.current.material as THREE.MeshBasicMaterial;
    material.opacity = selected ? 0.7 + Math.sin(clock.elapsedTime * 3) * 0.2 : hovered ? 0.45 : 0;
  });

  return (
    <group>
      {/* Tapete na cor do agente */}
      <mesh position={[0, 0.006, 0.38]} rotation={[-Math.PI / 2, 0, 0]} scale={[1.5, 1.18, 1]} receiveShadow>
        <circleGeometry args={[1, 48]} />
        <meshStandardMaterial color={accent} transparent opacity={selected ? 0.34 : 0.15} roughness={0.95} />
      </mesh>
      {/* Anel de seleção */}
      <mesh ref={ring} position={[0, 0.012, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.58, 0.7, 48]} />
        <meshBasicMaterial color={accent} transparent opacity={0} depthWrite={false} />
      </mesh>

      <Chair />

      <group position={[0, 0, DESK_OFFSET_Z]}>
        <Desk accent={accent} selected={selected} />
        <Laptop accent={accent} screen={SCREEN_BY_STATUS[status] ?? "#6b7486"} />
        <DeskPropMesh prop={deskProp} accent={accent} />
      </group>
    </group>
  );
}

function Chair() {
  return (
    <group>
      <mesh position={[0, 0.46, -0.02]} castShadow receiveShadow>
        <boxGeometry args={[0.6, 0.09, 0.56]} />
        <meshStandardMaterial color={CHAIR} roughness={0.8} />
      </mesh>
      <mesh position={[0, 0.92, -0.34]} rotation={[-0.12, 0, 0]} castShadow>
        <boxGeometry args={[0.6, 0.72, 0.08]} />
        <meshStandardMaterial color={CHAIR} roughness={0.8} />
      </mesh>
      <mesh position={[0, 0.24, -0.02]}>
        <cylinderGeometry args={[0.035, 0.035, 0.4, 8]} />
        <meshStandardMaterial color="#8a95a8" metalness={0.6} roughness={0.35} />
      </mesh>
      {[0, 1, 2, 3, 4].map((i) => (
        <mesh key={i} position={[Math.sin((i * 2 * Math.PI) / 5) * 0.16, 0.04, -0.02 + Math.cos((i * 2 * Math.PI) / 5) * 0.16]} rotation={[0, (i * 2 * Math.PI) / 5, 0]}>
          <boxGeometry args={[0.05, 0.04, 0.32]} />
          <meshStandardMaterial color="#1d2430" />
        </mesh>
      ))}
    </group>
  );
}

function Desk({ accent, selected }: { accent: string; selected: boolean }) {
  return (
    <group>
      <mesh position={[0, DESK_TOP_Y - 0.03, 0]} castShadow receiveShadow>
        <boxGeometry args={[DESK_SIZE.width, 0.06, DESK_SIZE.depth]} />
        <meshStandardMaterial color={WOOD} roughness={0.62} />
      </mesh>
      <mesh position={[0, DESK_TOP_Y - 0.065, DESK_SIZE.depth / 2 - 0.01]}>
        <boxGeometry args={[DESK_SIZE.width, 0.012, 0.02]} />
        <meshStandardMaterial color={WOOD_EDGE} />
      </mesh>
      {([-1, 1] as const).map((s) => (
        <mesh key={s} position={[s * (DESK_SIZE.width / 2 - 0.06), (DESK_TOP_Y - 0.06) / 2, 0]} castShadow>
          <boxGeometry args={[0.05, DESK_TOP_Y - 0.06, DESK_SIZE.depth - 0.1]} />
          <meshStandardMaterial color={FRAME} metalness={0.35} roughness={0.5} />
        </mesh>
      ))}
      {/* Painel frontal (lado da câmera) com faixa de identidade */}
      <mesh position={[0, 0.42, DESK_SIZE.depth / 2 - 0.06]} castShadow>
        <boxGeometry args={[DESK_SIZE.width - 0.14, 0.5, 0.03]} />
        <meshStandardMaterial color="#2f3a4c" roughness={0.75} />
      </mesh>
      <mesh position={[0, 0.58, DESK_SIZE.depth / 2 - 0.04]}>
        <boxGeometry args={[DESK_SIZE.width - 0.3, 0.05, 0.012]} />
        <meshStandardMaterial color={accent} emissive={accent} emissiveIntensity={selected ? 0.9 : 0.35} />
      </mesh>
    </group>
  );
}

function Laptop({ accent, screen }: { accent: string; screen: string }) {
  const lidZ = 0.03;
  return (
    <group position={[0, DESK_TOP_Y, -0.08]}>
      <mesh position={[0, 0.012, -0.12]} castShadow>
        <boxGeometry args={[0.5, 0.024, 0.32]} />
        <meshStandardMaterial color="#c3ccd8" metalness={0.5} roughness={0.35} />
      </mesh>
      <mesh position={[0, 0.026, -0.15]}>
        <boxGeometry args={[0.42, 0.004, 0.16]} />
        <meshStandardMaterial color="#2a313c" />
      </mesh>
      {/* Tampa: a face de trás (com o logotipo na cor do agente) fica para a câmera */}
      <group position={[0, 0.024, lidZ]} rotation={[0.3, 0, 0]}>
        <mesh position={[0, 0.17, 0]} castShadow>
          <boxGeometry args={[0.5, 0.34, 0.018]} />
          <meshStandardMaterial color="#c3ccd8" metalness={0.5} roughness={0.35} />
        </mesh>
        <mesh position={[0, 0.17, -0.011]} rotation={[0, Math.PI, 0]}>
          <planeGeometry args={[0.44, 0.28]} />
          <meshStandardMaterial color={screen} emissive={screen} emissiveIntensity={0.7} />
        </mesh>
        <mesh position={[0, 0.18, 0.011]}>
          <circleGeometry args={[0.045, 20]} />
          <meshStandardMaterial color={accent} emissive={accent} emissiveIntensity={0.5} />
        </mesh>
      </group>
    </group>
  );
}

function DeskPropMesh({ prop, accent }: { prop: DeskProp; accent: string }) {
  const y = DESK_TOP_Y;
  switch (prop) {
    case "kanban-board":
      return (
        <group position={[-0.58, y, -0.1]} rotation={[0, 0.35, 0]}>
          <mesh position={[0, 0.2, 0]} castShadow>
            <boxGeometry args={[0.46, 0.34, 0.025]} />
            <meshStandardMaterial color="#eef2f7" />
          </mesh>
          {[["#e8c46c", -0.14, 0.26], ["#7fd1c8", 0, 0.28], ["#e2788d", 0.14, 0.24], ["#8db5ff", -0.14, 0.14], ["#83d3a0", 0.14, 0.12]].map(([c, x, yy]) => (
            <mesh key={`${x}${yy}`} position={[Number(x), Number(yy), 0.014]}>
              <planeGeometry args={[0.09, 0.07]} />
              <meshStandardMaterial color={String(c)} />
            </mesh>
          ))}
          <mesh position={[0, 0.02, -0.05]} rotation={[0.4, 0, 0]}>
            <boxGeometry args={[0.04, 0.06, 0.12]} />
            <meshStandardMaterial color={FRAME} />
          </mesh>
        </group>
      );
    case "code-mug":
      return (
        <group position={[0.6, y, 0.12]}>
          <mesh position={[0, 0.06, 0]} castShadow>
            <cylinderGeometry args={[0.06, 0.055, 0.12, 16]} />
            <meshStandardMaterial color={accent} />
          </mesh>
          <mesh position={[0.07, 0.06, 0]} rotation={[0, 0, Math.PI / 2]}>
            <torusGeometry args={[0.035, 0.01, 6, 12]} />
            <meshStandardMaterial color={accent} />
          </mesh>
          <mesh position={[0, 0.115, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <circleGeometry args={[0.05, 14]} />
            <meshStandardMaterial color="#3a2418" />
          </mesh>
          {/* Teclado mecânico extra */}
          <mesh position={[-0.28, 0.02, -0.1]} castShadow>
            <boxGeometry args={[0.32, 0.03, 0.12]} />
            <meshStandardMaterial color="#1f2632" />
          </mesh>
          {[-0.38, -0.32, -0.26, -0.2].map((x) => (
            <mesh key={x} position={[x, 0.04, -0.1]}>
              <boxGeometry args={[0.04, 0.012, 0.08]} />
              <meshStandardMaterial color={x === -0.2 ? accent : "#d8dee8"} />
            </mesh>
          ))}
        </group>
      );
    case "magnifier":
      return (
        <group position={[0.55, y, 0.05]}>
          <mesh position={[0, 0.01, 0]} rotation={[0, 0.2, 0]} castShadow>
            <boxGeometry args={[0.3, 0.02, 0.38]} />
            <meshStandardMaterial color="#f4f6fa" />
          </mesh>
          {[-0.1, -0.04, 0.02, 0.08].map((z) => (
            <mesh key={z} position={[0, 0.022, z]} rotation={[-Math.PI / 2, 0, 0.2]}>
              <planeGeometry args={[0.2, 0.014]} />
              <meshStandardMaterial color={z === 0.02 ? "#e2788d" : "#9aa6b8"} />
            </mesh>
          ))}
          <group position={[-0.02, 0.06, 0.02]} rotation={[-Math.PI / 2 + 0.25, 0, -0.6]}>
            <mesh>
              <torusGeometry args={[0.075, 0.014, 8, 24]} />
              <meshStandardMaterial color="#3b3550" metalness={0.4} />
            </mesh>
            <mesh>
              <circleGeometry args={[0.068, 20]} />
              <meshStandardMaterial color="#cfe4ff" transparent opacity={0.45} />
            </mesh>
            <mesh position={[0, -0.14, 0]}>
              <cylinderGeometry args={[0.015, 0.018, 0.13, 8]} />
              <meshStandardMaterial color="#3b3550" />
            </mesh>
          </group>
        </group>
      );
    case "shield-terminal":
      return (
        <group position={[0.58, y, 0.0]} rotation={[0, -0.3, 0]}>
          <mesh position={[0, 0.17, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 1.25]} castShadow>
            <cylinderGeometry args={[0.13, 0.13, 0.04, 6]} />
            <meshStandardMaterial color={accent} metalness={0.4} roughness={0.35} />
          </mesh>
          <mesh position={[0, 0.17, 0.025]}>
            <boxGeometry args={[0.05, 0.06, 0.01]} />
            <meshStandardMaterial color="#1e2530" />
          </mesh>
          <mesh position={[0, 0.2, 0.025]}>
            <torusGeometry args={[0.022, 0.008, 6, 12, Math.PI]} />
            <meshStandardMaterial color="#1e2530" />
          </mesh>
          <mesh position={[0, 0.02, 0]}>
            <boxGeometry args={[0.12, 0.04, 0.08]} />
            <meshStandardMaterial color={FRAME} />
          </mesh>
        </group>
      );
    case "blueprint":
      return (
        <group position={[0.5, y, 0.05]}>
          <mesh position={[0, 0.006, 0]} rotation={[-Math.PI / 2, 0, 0.25]} receiveShadow>
            <planeGeometry args={[0.46, 0.34]} />
            <meshStandardMaterial color="#2f6fa8" />
          </mesh>
          {[-0.08, 0, 0.08].map((d) => (
            <mesh key={d} position={[d, 0.008, d * 0.6]} rotation={[-Math.PI / 2, 0, 0.25]}>
              <planeGeometry args={[0.3, 0.008]} />
              <meshStandardMaterial color="#d6e8ff" />
            </mesh>
          ))}
          {[[-0.3, -0.12], [-0.32, 0.02]].map(([x, z]) => (
            <mesh key={`${x}${z}`} position={[Number(x), 0.045, Number(z)]} rotation={[0, 0.4, Math.PI / 2]} castShadow>
              <cylinderGeometry args={[0.04, 0.04, 0.42, 12]} />
              <meshStandardMaterial color="#5fb4d3" />
            </mesh>
          ))}
        </group>
      );
    case "checklist":
      return (
        <group position={[0.55, y, 0.05]} rotation={[0, -0.25, 0]}>
          <mesh position={[0, 0.012, 0]} castShadow>
            <boxGeometry args={[0.28, 0.02, 0.38]} />
            <meshStandardMaterial color="#9a7157" />
          </mesh>
          <mesh position={[0, 0.024, 0.01]}>
            <boxGeometry args={[0.24, 0.006, 0.32]} />
            <meshStandardMaterial color="#f7f9fc" />
          </mesh>
          {[-0.1, -0.02, 0.06, 0.14].map((z, i) => (
            <group key={z} position={[0, 0.03, z]}>
              <mesh position={[-0.08, 0, 0]}>
                <boxGeometry args={[0.035, 0.006, 0.035]} />
                <meshStandardMaterial color={i < 3 ? "#5fd3a0" : "#c8d0dc"} />
              </mesh>
              <mesh position={[0.03, 0, 0]}>
                <boxGeometry args={[0.13, 0.004, 0.012]} />
                <meshStandardMaterial color="#9aa6b8" />
              </mesh>
            </group>
          ))}
          <mesh position={[0, 0.04, -0.18]}>
            <boxGeometry args={[0.1, 0.03, 0.04]} />
            <meshStandardMaterial color="#c3ccd8" metalness={0.6} />
          </mesh>
        </group>
      );
    case "server-rack":
      return <ServerRack y={y} accent={accent} />;
    case "books":
      return (
        <group position={[0.56, y, 0.02]}>
          {[["#e6d36a", 0.025, 0], ["#7798e8", 0.07, 0.15], ["#e2788d", 0.11, -0.1]].map(([c, yy, r]) => (
            <mesh key={String(c)} position={[0, Number(yy), 0]} rotation={[0, Number(r), 0]} castShadow>
              <boxGeometry args={[0.3, 0.045, 0.22]} />
              <meshStandardMaterial color={String(c)} roughness={0.8} />
            </mesh>
          ))}
          <mesh position={[-0.2, 0.13, -0.05]} rotation={[0, 0, 0.1]} castShadow>
            <boxGeometry args={[0.05, 0.26, 0.18]} />
            <meshStandardMaterial color="#54b99f" />
          </mesh>
        </group>
      );
    case "palette":
      return (
        <group position={[0.55, y + 0.01, 0.05]}>
          {["#e2788d", "#e6d36a", "#7fd1c8", "#7798e8", "#b18ad9"].map((c, i) => (
            <mesh key={c} position={[0, 0.006 * i, 0]} rotation={[0, -0.55 + i * 0.28, 0]}>
              <boxGeometry args={[0.07, 0.006, 0.34]} />
              <meshStandardMaterial color={c} />
            </mesh>
          ))}
          <mesh position={[0, 0.04, -0.15]}>
            <cylinderGeometry args={[0.018, 0.018, 0.05, 10]} />
            <meshStandardMaterial color="#9aa6b8" metalness={0.6} />
          </mesh>
        </group>
      );
  }
}

function ServerRack({ y, accent }: { y: number; accent: string }) {
  const leds = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    leds.current?.children.forEach((child, i) => {
      const material = (child as THREE.Mesh).material as THREE.MeshStandardMaterial;
      material.emissiveIntensity = 0.5 + 0.5 * Math.sin(clock.elapsedTime * (2 + i) + i);
    });
  });
  return (
    <group position={[0.58, y, 0.0]}>
      <mesh position={[0, 0.17, 0]} castShadow>
        <boxGeometry args={[0.26, 0.34, 0.3]} />
        <meshStandardMaterial color="#1f2632" metalness={0.3} roughness={0.5} />
      </mesh>
      {[0.08, 0.17, 0.26].map((yy) => (
        <mesh key={yy} position={[0, yy, 0.152]}>
          <boxGeometry args={[0.22, 0.06, 0.005]} />
          <meshStandardMaterial color="#2c3646" />
        </mesh>
      ))}
      <group ref={leds}>
        {[0.08, 0.17, 0.26].map((yy, i) => (
          <mesh key={yy} position={[0.08, yy, 0.157]}>
            <boxGeometry args={[0.022, 0.022, 0.006]} />
            <meshStandardMaterial color={i === 1 ? accent : "#5fd3a0"} emissive={i === 1 ? accent : "#5fd3a0"} emissiveIntensity={1} />
          </mesh>
        ))}
      </group>
    </group>
  );
}

/** Sala: piso, paredes, janelas, quadro, estante, plantas e área de convivência. */
export function OfficeRoom() {
  const { width, depth } = OFFICE_FLOOR;
  const backZ = BACK_WALL_Z - 0.1;
  const leftX = LEFT_WALL_X - 0.1;
  const [lx0, lx1, lz0, lz1] = LOUNGE_BOUNDS;
  return (
    <group>
      {/* Piso */}
      <mesh position={[0, -0.15, 0]} receiveShadow>
        <boxGeometry args={[width, 0.3, depth]} />
        <meshStandardMaterial color="#1a2332" roughness={0.92} />
      </mesh>
      <gridHelper args={[Math.max(width, depth), 18, "#2a3850", "#202b3d"]} position={[0, 0.002, 0]} />
      <mesh position={[0, -0.02, depth / 2 + 0.02]}>
        <boxGeometry args={[width, 0.04, 0.04]} />
        <meshStandardMaterial color="#33445e" />
      </mesh>

      {/* Parede do fundo */}
      <mesh position={[0, 1.4, backZ]} receiveShadow>
        <boxGeometry args={[width, 2.8, 0.2]} />
        <meshStandardMaterial color="#243149" roughness={0.9} />
      </mesh>
      <mesh position={[0, 0.06, BACK_WALL_Z + 0.01]}>
        <boxGeometry args={[width, 0.12, 0.02]} />
        <meshStandardMaterial color="#1b2537" />
      </mesh>
      {/* Janelas */}
      {[-4.1, 4.1].map((x) => (
        <group key={x} position={[x, 1.55, BACK_WALL_Z + 0.02]}>
          <mesh>
            <boxGeometry args={[2.3, 1.4, 0.04]} />
            <meshStandardMaterial color="#3a4a64" />
          </mesh>
          {[-0.56, 0.56].map((wx) => (
            <mesh key={wx} position={[wx, 0, 0.025]}>
              <planeGeometry args={[1.04, 1.24]} />
              <meshStandardMaterial color="#9cc4ff" emissive="#5d8fd6" emissiveIntensity={0.55} />
            </mesh>
          ))}
        </group>
      ))}
      {/* Placa da marca (A.) */}
      <group position={[-2.1, 1.65, BACK_WALL_Z + 0.04]}>
        <mesh>
          <boxGeometry args={[0.72, 0.72, 0.06]} />
          <meshStandardMaterial color="#6f7dff" emissive="#4a56c9" emissiveIntensity={0.35} roughness={0.4} />
        </mesh>
        {([-1, 1] as const).map((s) => (
          <mesh key={s} position={[s * 0.1, 0, 0.04]} rotation={[0, 0, -s * 0.36]}>
            <boxGeometry args={[0.07, 0.46, 0.03]} />
            <meshStandardMaterial color="#ffffff" />
          </mesh>
        ))}
        <mesh position={[0, -0.04, 0.04]}>
          <boxGeometry args={[0.18, 0.06, 0.03]} />
          <meshStandardMaterial color="#ffffff" />
        </mesh>
        <mesh position={[0.25, -0.19, 0.04]}>
          <boxGeometry args={[0.07, 0.07, 0.03]} />
          <meshStandardMaterial color="#44c2c9" emissive="#44c2c9" emissiveIntensity={0.4} />
        </mesh>
      </group>

      {/* Quadro branco com notas */}
      <group position={[0, 1.5, BACK_WALL_Z + 0.03]}>
        <mesh>
          <boxGeometry args={[2.5, 1.2, 0.04]} />
          <meshStandardMaterial color="#dfe5ee" roughness={0.3} />
        </mesh>
        <mesh position={[0, -0.64, 0.05]}>
          <boxGeometry args={[2.3, 0.05, 0.1]} />
          <meshStandardMaterial color={FRAME} />
        </mesh>
        {[["#e8c46c", -0.9, 0.32], ["#7fd1c8", -0.62, 0.3], ["#e2788d", -0.9, 0.02], ["#8db5ff", 0.55, 0.34], ["#83d3a0", 0.85, 0.32], ["#b18ad9", 0.7, 0.02], ["#e6d36a", 0.95, -0.24]].map(([c, x, yy]) => (
          <mesh key={`${x}${yy}`} position={[Number(x), Number(yy), 0.025]}>
            <planeGeometry args={[0.22, 0.2]} />
            <meshStandardMaterial color={String(c)} />
          </mesh>
        ))}
        {[0.2, 0, -0.2].map((yy) => (
          <mesh key={yy} position={[-0.05, yy, 0.025]}>
            <planeGeometry args={[0.6, 0.025]} />
            <meshStandardMaterial color="#7a8aa3" />
          </mesh>
        ))}
      </group>

      {/* Parede esquerda */}
      <mesh position={[leftX, 1.4, 0]} receiveShadow>
        <boxGeometry args={[0.2, 2.8, depth]} />
        <meshStandardMaterial color="#1f2a3e" roughness={0.9} />
      </mesh>
      <Bookshelf position={[LEFT_WALL_X + 0.22, 0, -0.4]} />

      {/* Plantas */}
      <Plant position={[-5.6, 0, -4.05]} scale={1.15} />
      <Plant position={[5.6, 0, -4.05]} scale={1.25} />
      <Plant position={[5.7, 0, 1.0]} scale={0.9} />

      {/* Área de convivência */}
      <group position={[(lx0 + lx1) / 2, 0, (lz0 + lz1) / 2]}>
        <mesh position={[0, 0.005, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[1.0, 36]} />
          <meshStandardMaterial color="#2e3c55" roughness={1} />
        </mesh>
        <group position={[-0.45, 0, 0]} rotation={[0, Math.PI / 2, 0]}>
          <mesh position={[0, 0.22, 0]} castShadow>
            <boxGeometry args={[1.5, 0.3, 0.6]} />
            <meshStandardMaterial color="#465a7a" roughness={0.9} />
          </mesh>
          <mesh position={[0, 0.5, -0.24]} castShadow>
            <boxGeometry args={[1.5, 0.45, 0.14]} />
            <meshStandardMaterial color="#3d5070" roughness={0.9} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.7, 0.36, 0]} castShadow>
              <boxGeometry args={[0.12, 0.3, 0.6]} />
              <meshStandardMaterial color="#3d5070" />
            </mesh>
          ))}
        </group>
        <mesh position={[0.45, 0.28, 0]} castShadow>
          <cylinderGeometry args={[0.34, 0.34, 0.05, 28]} />
          <meshStandardMaterial color={WOOD} />
        </mesh>
        <mesh position={[0.45, 0.13, 0]}>
          <cylinderGeometry args={[0.04, 0.06, 0.26, 10]} />
          <meshStandardMaterial color={FRAME} />
        </mesh>
        <mesh position={[0.48, 0.35, 0.05]} castShadow>
          <cylinderGeometry args={[0.05, 0.045, 0.1, 14]} />
          <meshStandardMaterial color="#eef2f7" />
        </mesh>
      </group>
    </group>
  );
}

function Bookshelf({ position }: { position: [number, number, number] }) {
  const colors = ["#7798e8", "#e2788d", "#e6d36a", "#54b99f", "#b18ad9", "#d6a45e", "#5fb4d3", "#8cc263"];
  return (
    <group position={position} rotation={[0, Math.PI / 2, 0]}>
      <mesh position={[0, 0.95, 0]} castShadow>
        <boxGeometry args={[1.8, 1.9, 0.36]} />
        <meshStandardMaterial color="#2f3a4c" />
      </mesh>
      {[0.35, 0.95, 1.55].map((shelfY, row) =>
        colors.slice(0, 6 + row).map((c, i) => (
          <mesh key={`${row}-${c}`} position={[-0.75 + i * 0.2, shelfY + 0.15, 0.08]} rotation={[0, 0, i % 4 === 3 ? 0.18 : 0]}>
            <boxGeometry args={[0.13, 0.36 - (i % 3) * 0.05, 0.24]} />
            <meshStandardMaterial color={colors[(i + row * 3) % colors.length]} roughness={0.8} />
          </mesh>
        )),
      )}
    </group>
  );
}

function Plant({ position, scale = 1 }: { position: [number, number, number]; scale?: number }) {
  return (
    <group position={position} scale={scale}>
      <mesh position={[0, 0.3, 0]} castShadow>
        <cylinderGeometry args={[0.26, 0.2, 0.6, 16]} />
        <meshStandardMaterial color="#c8cfd9" roughness={0.5} />
      </mesh>
      {[[0, 0.9, 0, 0.36], [0.18, 0.78, 0.1, 0.26], [-0.16, 0.8, -0.08, 0.27], [0.05, 1.15, -0.05, 0.24]].map(([x, y, z, r]) => (
        <mesh key={`${x}${y}`} position={[Number(x), Number(y), Number(z)]} castShadow>
          <icosahedronGeometry args={[Number(r), 0]} />
          <meshStandardMaterial color="#4f9a79" roughness={0.9} flatShading />
        </mesh>
      ))}
    </group>
  );
}
