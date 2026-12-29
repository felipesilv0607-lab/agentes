/**
 * Personagem 3D de um agente (geometria primitiva, sem assets externos).
 *
 * Sentado atrás da mesa, de frente para a câmera (+z). A pose e as animações
 * são derivadas apenas do `status` recebido da fonte de dados; nenhuma
 * atividade é inventada. Com `prefers-reduced-motion`, as poses ficam estáticas.
 */

import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import * as THREE from "three";
import type { AgentStatus } from "../../types/agent";
import type { AgentAppearance, Emblem, HairStyle, HeadAccessory, Outfit } from "./agentAppearance";

const SEAT_Y = 0.5;
const SHOULDER_Y = 0.74;
const HEAD_Y = 1.17;

interface Pose {
  lean: number;
  leftArm: [number, number];
  rightArm: [number, number];
  headTilt: number;
  /** Amplitude da digitação (0 = parado). */
  typing: number;
  /** Olhar ao redor (amplitude da rotação y da cabeça). */
  lookAround: number;
  eyesClosed: boolean;
  mouth: "smile" | "flat" | "frown";
}

const ON_DESK: [number, number] = [-0.86, 0.3];
const POSES: Record<AgentStatus, Pose> = {
  working: { lean: 0.12, leftArm: ON_DESK, rightArm: ON_DESK, headTilt: 0.08, typing: 0.14, lookAround: 0, eyesClosed: false, mouth: "flat" },
  thinking: { lean: 0.02, leftArm: ON_DESK, rightArm: [-2.35, 0.75], headTilt: -0.05, typing: 0, lookAround: 0.12, eyesClosed: false, mouth: "flat" },
  waiting: { lean: 0, leftArm: [-0.7, 0.25], rightArm: [-0.7, 0.25], headTilt: 0, typing: 0, lookAround: 0.38, eyesClosed: false, mouth: "flat" },
  paused: { lean: 0.07, leftArm: [-0.2, 0.12], rightArm: [-0.2, 0.12], headTilt: 0.18, typing: 0, lookAround: 0, eyesClosed: false, mouth: "flat" },
  resting: { lean: -0.2, leftArm: [-0.55, 0.55], rightArm: [-0.55, 0.55], headTilt: -0.12, typing: 0, lookAround: 0, eyesClosed: true, mouth: "smile" },
  completed: { lean: -0.04, leftArm: ON_DESK, rightArm: ON_DESK, headTilt: -0.04, typing: 0, lookAround: 0.1, eyesClosed: false, mouth: "smile" },
  error: { lean: 0.05, leftArm: ON_DESK, rightArm: ON_DESK, headTilt: 0.1, typing: 0, lookAround: 0, eyesClosed: false, mouth: "frown" },
};

function usePrefersReducedMotion(): boolean {
  return useMemo(
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );
}

/** Materiais do personagem, criados uma vez e descartados ao desmontar. */
function useCharacterMaterials(appearance: AgentAppearance, accent: string) {
  const materials = useMemo(() => {
    const std = (color: string, roughness = 0.7, extra: THREE.MeshStandardMaterialParameters = {}) =>
      new THREE.MeshStandardMaterial({ color, roughness, ...extra });
    const outfitMain = appearance.outfit === "lab-coat" ? "#eef2f7" : appearance.outfit === "tactical" ? "#2b3443" : accent;
    return {
      skin: std(appearance.skin, 0.62),
      skinShade: std(new THREE.Color(appearance.skin).multiplyScalar(0.86).getStyle(), 0.65),
      hair: std(appearance.hairColor, 0.85),
      outfit: std(outfitMain, 0.78),
      outfitDark: std(new THREE.Color(outfitMain).multiplyScalar(0.72).getStyle(), 0.8),
      accent: std(accent, 0.6),
      trim: std(appearance.trim, 0.6),
      pants: std(appearance.pants, 0.85),
      shoe: std("#e6ebf2", 0.6),
      sole: std("#2a2f38", 0.8),
      white: std("#f7f9fc", 0.4),
      eye: std("#2a2420", 0.3),
      dark: std("#1d232d", 0.5, { metalness: 0.3 }),
      metal: std("#9aa6b8", 0.35, { metalness: 0.6 }),
      blush: std("#f08f8f", 0.9, { transparent: true, opacity: 0.32 }),
      mouth: std("#8a4b4b", 0.7),
    };
  }, [appearance, accent]);
  useEffect(() => () => Object.values(materials).forEach((material) => material.dispose()), [materials]);
  return materials;
}
type Materials = ReturnType<typeof useCharacterMaterials>;

const lerp = (from: number, to: number, alpha: number) => from + (to - from) * alpha;

export function AgentCharacter({
  appearance,
  accent,
  status,
  index,
  selected,
}: {
  appearance: AgentAppearance;
  accent: string;
  status: AgentStatus;
  index: number;
  selected: boolean;
}) {
  const m = useCharacterMaterials(appearance, accent);
  const reducedMotion = usePrefersReducedMotion();
  const upper = useRef<THREE.Group>(null);
  const torso = useRef<THREE.Mesh>(null);
  const head = useRef<THREE.Group>(null);
  const eyes = useRef<THREE.Group>(null);
  const leftArm = useRef<THREE.Group>(null);
  const rightArm = useRef<THREE.Group>(null);
  const root = useRef<THREE.Group>(null);

  const pose = POSES[status] ?? POSES.waiting;
  const phase = index * 1.37;

  useFrame(({ clock }, delta) => {
    const t = clock.elapsedTime + phase;
    const k = Math.min(1, delta * 6); // suavização entre poses
    const motion = reducedMotion ? 0 : 1;

    // Comemoração periódica breve quando concluído.
    const celebrating = status === "completed" && motion > 0 && t % 5 < 0.9;
    const leftTarget = celebrating ? ([-2.9, -0.35] as const) : pose.leftArm;
    const rightTarget = celebrating ? ([-2.9, -0.35] as const) : pose.rightArm;
    const typingL = Math.sin(t * 11) * pose.typing * motion;
    const typingR = Math.sin(t * 11 + 1.7) * pose.typing * motion;

    if (upper.current) {
      upper.current.rotation.x = lerp(upper.current.rotation.x, pose.lean, k);
      upper.current.position.y = SEAT_Y + (celebrating ? Math.abs(Math.sin(t * 9)) * 0.05 : 0);
    }
    if (torso.current) torso.current.scale.y = 1 + Math.sin(t * 2.1) * 0.012 * motion;
    if (leftArm.current) {
      leftArm.current.rotation.x = lerp(leftArm.current.rotation.x, leftTarget[0] + typingL, k);
      leftArm.current.rotation.z = lerp(leftArm.current.rotation.z, leftTarget[1], k);
    }
    if (rightArm.current) {
      rightArm.current.rotation.x = lerp(rightArm.current.rotation.x, rightTarget[0] + typingR, k);
      rightArm.current.rotation.z = lerp(rightArm.current.rotation.z, -rightTarget[1], k);
    }
    if (head.current) {
      const shake = status === "error" && motion > 0 && t % 4 < 0.7 ? Math.sin(t * 22) * 0.16 : 0;
      head.current.rotation.y = Math.sin(t * 0.55) * pose.lookAround * motion + shake;
      head.current.rotation.x = lerp(head.current.rotation.x, pose.headTilt + (pose.typing ? Math.sin(t * 2.4) * 0.03 * motion : 0), k);
      head.current.rotation.z = lerp(head.current.rotation.z, status === "thinking" ? 0.14 : 0, k);
    }
    if (eyes.current) {
      const blink = motion > 0 && (t * 0.29) % 1 < 0.035;
      eyes.current.scale.y = pose.eyesClosed ? 0.12 : blink ? 0.15 : 1;
    }
    if (root.current) {
      const target = selected ? 1.06 : 1;
      root.current.scale.setScalar(lerp(root.current.scale.x, target, k));
    }
  });

  return (
    <group ref={root}>
      {/* Pernas sentadas */}
      {([-0.12, 0.12] as const).map((x) => (
        <group key={x}>
          <mesh position={[x, 0.58, 0.15]} rotation={[Math.PI / 2, 0, 0]} material={m.pants} castShadow>
            <capsuleGeometry args={[0.105, 0.26, 4, 10]} />
          </mesh>
          <mesh position={[x, 0.32, 0.33]} material={m.pants} castShadow>
            <capsuleGeometry args={[0.095, 0.28, 4, 10]} />
          </mesh>
          <mesh position={[x, 0.07, 0.4]} rotation={[Math.PI / 2, 0, 0]} material={m.shoe} castShadow>
            <capsuleGeometry args={[0.085, 0.12, 4, 10]} />
          </mesh>
          <mesh position={[x, 0.015, 0.4]} material={m.sole}>
            <boxGeometry args={[0.16, 0.03, 0.3]} />
          </mesh>
        </group>
      ))}

      {/* Tronco, braços e cabeça (pivô no quadril) */}
      <group ref={upper} position={[0, SEAT_Y, 0]}>
        <mesh ref={torso} position={[0, 0.42, 0]} material={m.outfit} castShadow>
          <capsuleGeometry args={[0.26, 0.36, 6, 18]} />
        </mesh>
        <OutfitDetails outfit={appearance.outfit} m={m} />
        <EmblemMesh emblem={appearance.emblem} m={m} />
        {appearance.head === "neck-headphones" && <NeckHeadphones m={m} />}

        <mesh position={[0, 0.9, 0]} material={m.skin}>
          <cylinderGeometry args={[0.085, 0.095, 0.14, 12]} />
        </mesh>

        <Arm side={-1} groupRef={leftArm} outfit={appearance.outfit} m={m} />
        <Arm side={1} groupRef={rightArm} outfit={appearance.outfit} m={m} />

        <group ref={head} position={[0, HEAD_Y, 0]}>
          <Head appearance={appearance} m={m} eyesRef={eyes} mouth={pose.mouth} />
        </group>
      </group>
    </group>
  );
}

function Arm({ side, groupRef, outfit, m }: { side: 1 | -1; groupRef: RefObject<THREE.Group | null>; outfit: Outfit; m: Materials }) {
  const sleeve = outfit === "tee" ? m.skin : m.outfit;
  return (
    <group ref={groupRef} position={[side * 0.33, SHOULDER_Y, 0]}>
      <mesh position={[0, -0.02, 0]} material={m.outfit} castShadow>
        <sphereGeometry args={[0.105, 14, 10]} />
      </mesh>
      <mesh position={[0, -0.24, 0]} material={sleeve} castShadow>
        <capsuleGeometry args={[0.082, 0.34, 4, 10]} />
      </mesh>
      {outfit === "tee" && (
        <mesh position={[0, -0.1, 0]} material={m.outfit}>
          <cylinderGeometry args={[0.1, 0.1, 0.14, 12]} />
        </mesh>
      )}
      {(outfit === "bomber" || outfit === "hoodie" || outfit === "turtleneck") && (
        <mesh position={[0, -0.43, 0]} material={m.trim}>
          <cylinderGeometry args={[0.088, 0.088, 0.05, 12]} />
        </mesh>
      )}
      <mesh position={[0, -0.5, 0.01]} material={m.skin} castShadow>
        <sphereGeometry args={[0.085, 12, 10]} />
      </mesh>
    </group>
  );
}

function OutfitDetails({ outfit, m }: { outfit: Outfit; m: Materials }) {
  const front = 0.262;
  switch (outfit) {
    case "blazer":
      return (
        <group>
          <mesh position={[0, 0.58, front - 0.01]} material={m.white}>
            <boxGeometry args={[0.15, 0.28, 0.02]} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.085, 0.57, front + 0.005]} rotation={[0, 0, s * 0.38]} material={m.outfitDark}>
              <boxGeometry args={[0.065, 0.32, 0.02]} />
            </mesh>
          ))}
          <mesh position={[0, 0.53, front + 0.012]} material={m.trim}>
            <boxGeometry args={[0.05, 0.22, 0.015]} />
          </mesh>
          {[0.3, 0.18].map((y) => (
            <mesh key={y} position={[0.04, y, front]} material={m.dark}>
              <sphereGeometry args={[0.018, 8, 6]} />
            </mesh>
          ))}
        </group>
      );
    case "hoodie":
      return (
        <group>
          <mesh position={[0, 0.8, -0.12]} rotation={[1.15, 0, 0]} material={m.outfitDark} castShadow>
            <torusGeometry args={[0.17, 0.085, 10, 20]} />
          </mesh>
          <mesh position={[0, 0.18, front - 0.01]} material={m.outfitDark}>
            <boxGeometry args={[0.3, 0.13, 0.03]} />
          </mesh>
          {([-0.05, 0.05] as const).map((x) => (
            <mesh key={x} position={[x, 0.66, front + 0.005]} material={m.white}>
              <cylinderGeometry args={[0.011, 0.011, 0.16, 6]} />
            </mesh>
          ))}
        </group>
      );
    case "cardigan":
      return (
        <group>
          <mesh position={[0, 0.45, front - 0.012]} material={m.trim}>
            <boxGeometry args={[0.14, 0.62, 0.02]} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.085, 0.45, front - 0.005]} material={m.outfitDark}>
              <boxGeometry args={[0.03, 0.62, 0.02]} />
            </mesh>
          ))}
          {[0.6, 0.45, 0.3].map((y) => (
            <mesh key={y} position={[0.1, y, front + 0.005]} material={m.white}>
              <sphereGeometry args={[0.016, 8, 6]} />
            </mesh>
          ))}
        </group>
      );
    case "tactical":
      return (
        <group>
          <mesh position={[0, 0.82, 0]} material={m.trim}>
            <cylinderGeometry args={[0.15, 0.2, 0.1, 14]} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.12, 0.28, front - 0.005]} material={m.outfitDark}>
              <boxGeometry args={[0.12, 0.12, 0.04]} />
            </mesh>
          ))}
          <mesh position={[0, 0.48, front + 0.004]} material={m.metal}>
            <boxGeometry args={[0.014, 0.6, 0.01]} />
          </mesh>
        </group>
      );
    case "turtleneck":
      return (
        <group>
          <mesh position={[0, 0.84, 0]} material={m.outfitDark}>
            <cylinderGeometry args={[0.125, 0.15, 0.14, 16]} />
          </mesh>
          {[0.66, 0.5, 0.34, 0.18].map((y) => (
            <mesh key={y} position={[0, y, front - 0.012]} material={m.outfitDark}>
              <boxGeometry args={[0.36, 0.012, 0.02]} />
            </mesh>
          ))}
        </group>
      );
    case "lab-coat":
      return (
        <group>
          <mesh position={[0, 0.55, front - 0.012]} material={m.trim}>
            <boxGeometry args={[0.12, 0.36, 0.02]} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.075, 0.55, front + 0.004]} rotation={[0, 0, s * 0.3]} material={m.outfitDark}>
              <boxGeometry args={[0.05, 0.36, 0.015]} />
            </mesh>
          ))}
          <mesh position={[-0.13, 0.32, front]} material={m.outfitDark}>
            <boxGeometry args={[0.11, 0.1, 0.015]} />
          </mesh>
          {[["#e2788d", -0.15], ["#4f7cc7", -0.11]].map(([color, x]) => (
            <mesh key={String(x)} position={[Number(x), 0.39, front + 0.01]}>
              <cylinderGeometry args={[0.012, 0.012, 0.1, 6]} />
              <meshStandardMaterial color={String(color)} />
            </mesh>
          ))}
          <mesh position={[0, 0.02, 0.05]} material={m.outfit} castShadow>
            <cylinderGeometry args={[0.3, 0.34, 0.16, 18]} />
          </mesh>
        </group>
      );
    case "flannel":
      return (
        <group>
          {[0.66, 0.5, 0.34, 0.18].map((y) => (
            <mesh key={y} position={[0, y, front - 0.012]} material={m.trim}>
              <boxGeometry args={[0.4, 0.025, 0.02]} />
            </mesh>
          ))}
          {([-0.12, 0, 0.12] as const).map((x) => (
            <mesh key={x} position={[x, 0.42, front - 0.006]} material={m.trim}>
              <boxGeometry args={[0.02, 0.62, 0.02]} />
            </mesh>
          ))}
          <mesh position={[0, 0.82, 0.02]} material={m.outfitDark}>
            <cylinderGeometry args={[0.15, 0.19, 0.08, 14]} />
          </mesh>
        </group>
      );
    case "tee":
      return (
        <group>
          <mesh position={[0, 0.86, 0]} rotation={[Math.PI / 2, 0, 0]} material={m.trim}>
            <torusGeometry args={[0.12, 0.022, 8, 18]} />
          </mesh>
          <mesh position={[0, 0.42, front]} material={m.white}>
            <boxGeometry args={[0.2, 0.16, 0.012]} />
          </mesh>
          {[0.46, 0.42, 0.38].map((y) => (
            <mesh key={y} position={[0, y, front + 0.008]} material={m.trim}>
              <boxGeometry args={[0.14, 0.014, 0.008]} />
            </mesh>
          ))}
        </group>
      );
    case "bomber":
      return (
        <group>
          <mesh position={[0, 0.84, 0]} material={m.trim}>
            <cylinderGeometry args={[0.13, 0.17, 0.1, 16]} />
          </mesh>
          <mesh position={[0, 0.02, 0]} material={m.trim}>
            <cylinderGeometry args={[0.27, 0.27, 0.08, 18]} />
          </mesh>
          <mesh position={[0, 0.44, front + 0.004]} material={m.metal}>
            <boxGeometry args={[0.014, 0.74, 0.012]} />
          </mesh>
        </group>
      );
  }
}

function EmblemMesh({ emblem, m }: { emblem: Emblem; m: Materials }) {
  const position: [number, number, number] = [-0.12, 0.64, 0.255];
  switch (emblem) {
    case "star":
      return (
        <mesh position={position} rotation={[Math.PI / 2, 0, 0]} material={m.trim}>
          <cylinderGeometry args={[0.05, 0.05, 0.015, 5]} />
        </mesh>
      );
    case "brackets":
      return (
        <group position={position}>
          {([-1, 1] as const).map((s) => (
            <group key={s} position={[s * 0.035, 0, 0.01]}>
              <mesh position={[0, 0.018, 0]} rotation={[0, 0, s * 0.7]} material={m.white}>
                <boxGeometry args={[0.012, 0.045, 0.008]} />
              </mesh>
              <mesh position={[0, -0.018, 0]} rotation={[0, 0, -s * 0.7]} material={m.white}>
                <boxGeometry args={[0.012, 0.045, 0.008]} />
              </mesh>
            </group>
          ))}
        </group>
      );
    case "eye":
      return (
        <group position={position}>
          <mesh scale={[1.3, 0.75, 1]} material={m.white}>
            <circleGeometry args={[0.045, 18]} />
          </mesh>
          <mesh position={[0, 0, 0.004]} material={m.outfitDark}>
            <circleGeometry args={[0.02, 14]} />
          </mesh>
        </group>
      );
    case "shield":
      return (
        <mesh position={position} rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 1.2]} material={m.trim}>
          <cylinderGeometry args={[0.055, 0.055, 0.015, 6]} />
        </mesh>
      );
    case "compass":
      return (
        <group position={position}>
          <mesh material={m.white}>
            <torusGeometry args={[0.04, 0.008, 6, 18]} />
          </mesh>
          <mesh rotation={[0, 0, 0.6]} material={m.trim}>
            <boxGeometry args={[0.01, 0.07, 0.008]} />
          </mesh>
        </group>
      );
    case "check":
      return (
        <group position={position}>
          <mesh position={[-0.018, -0.008, 0.005]} rotation={[0, 0, 0.8]} material={m.trim}>
            <boxGeometry args={[0.014, 0.04, 0.01]} />
          </mesh>
          <mesh position={[0.012, 0.008, 0.005]} rotation={[0, 0, -0.6]} material={m.trim}>
            <boxGeometry args={[0.014, 0.075, 0.01]} />
          </mesh>
        </group>
      );
    case "gear":
      return (
        <mesh position={position} material={m.white}>
          <torusGeometry args={[0.035, 0.015, 6, 8]} />
        </mesh>
      );
    case "page":
      return (
        <mesh position={position} material={m.white}>
          <boxGeometry args={[0.06, 0.075, 0.01]} />
        </mesh>
      );
    case "access":
      return (
        <group position={position}>
          <mesh material={m.white}>
            <torusGeometry args={[0.042, 0.009, 6, 20]} />
          </mesh>
          <mesh position={[0, 0.015, 0]} material={m.white}>
            <sphereGeometry args={[0.012, 8, 6]} />
          </mesh>
          <mesh position={[0, -0.012, 0]} material={m.white}>
            <boxGeometry args={[0.04, 0.01, 0.008]} />
          </mesh>
        </group>
      );
  }
}

function NeckHeadphones({ m }: { m: Materials }) {
  return (
    <group position={[0, 0.82, 0.02]}>
      <mesh rotation={[Math.PI / 2, 0, Math.PI]} material={m.dark}>
        <torusGeometry args={[0.2, 0.025, 8, 20, Math.PI]} />
      </mesh>
      {([-1, 1] as const).map((s) => (
        <mesh key={s} position={[s * 0.2, -0.03, 0.04]} rotation={[0, 0, Math.PI / 2]} material={m.trim}>
          <cylinderGeometry args={[0.07, 0.07, 0.06, 14]} />
        </mesh>
      ))}
    </group>
  );
}

function Head({
  appearance,
  m,
  eyesRef,
  mouth,
}: {
  appearance: AgentAppearance;
  m: Materials;
  eyesRef: RefObject<THREE.Group | null>;
  mouth: Pose["mouth"];
}) {
  const extras = [appearance.head, appearance.headExtra].filter((value): value is HeadAccessory => Boolean(value));
  return (
    <group>
      <mesh material={m.skin} castShadow>
        <sphereGeometry args={[0.32, 28, 22]} />
      </mesh>
      {([-1, 1] as const).map((s) => (
        <mesh key={s} position={[s * 0.31, -0.02, 0]} material={m.skinShade}>
          <sphereGeometry args={[0.065, 12, 10]} />
        </mesh>
      ))}

      {/* Olhos (piscam) */}
      <group ref={eyesRef} position={[0, 0.0, 0]}>
        {([-0.11, 0.11] as const).map((x) => (
          <group key={x} position={[x, 0.02, 0.27]}>
            <mesh scale={[1, 1, 0.6]} material={m.white}>
              <sphereGeometry args={[0.062, 16, 12]} />
            </mesh>
            <mesh position={[0, -0.005, 0.03]} material={m.eye}>
              <sphereGeometry args={[0.038, 14, 10]} />
            </mesh>
            <mesh position={[0.012, 0.012, 0.062]} material={m.white}>
              <sphereGeometry args={[0.011, 8, 6]} />
            </mesh>
          </group>
        ))}
      </group>
      {([-0.11, 0.11] as const).map((x) => (
        <mesh key={x} position={[x, 0.115, 0.285]} rotation={[0, 0, x > 0 ? -0.08 : 0.08]} material={m.hair}>
          <boxGeometry args={[0.1, 0.022, 0.02]} />
        </mesh>
      ))}
      <mesh position={[0, -0.045, 0.315]} material={m.skinShade}>
        <sphereGeometry args={[0.038, 12, 10]} />
      </mesh>
      {([-1, 1] as const).map((s) => (
        <mesh key={s} position={[s * 0.18, -0.08, 0.245]} material={m.blush}>
          <sphereGeometry args={[0.05, 10, 8]} />
        </mesh>
      ))}
      <mesh
        position={[0, mouth === "frown" ? -0.17 : -0.13, 0.285]}
        rotation={[0, 0, mouth === "frown" ? 0 : Math.PI]}
        material={m.mouth}
      >
        {mouth === "flat" ? <boxGeometry args={[0.08, 0.016, 0.016]} /> : <torusGeometry args={[0.05, 0.013, 6, 14, Math.PI]} />}
      </mesh>

      <Hair style={appearance.hair} m={m} />
      {extras.map((item) => (
        <HeadAccessoryMesh key={item} item={item} m={m} />
      ))}
    </group>
  );
}

/** Calota de cabelo: cobre o topo e a nuca, deixando a testa livre. */
function HairCap({ m, length = 1.3, radius = 0.338, tilt = -0.42 }: { m: Materials; length?: number; radius?: number; tilt?: number }) {
  return (
    <mesh rotation={[tilt, 0, 0]} material={m.hair} castShadow>
      <sphereGeometry args={[radius, 26, 16, 0, Math.PI * 2, 0, length]} />
    </mesh>
  );
}

const AFRO_PUFFS: Array<[number, number, number, number]> = [
  [0, 0.3, -0.02, 0.2], [0.2, 0.25, -0.04, 0.18], [-0.2, 0.25, -0.04, 0.18], [0.29, 0.06, -0.08, 0.16],
  [-0.29, 0.06, -0.08, 0.16], [0, 0.18, -0.24, 0.2], [0.18, 0.1, -0.24, 0.17], [-0.18, 0.1, -0.24, 0.17],
  [0, -0.04, -0.3, 0.17], [0.12, 0.3, 0.12, 0.14], [-0.12, 0.3, 0.12, 0.14], [0, 0.34, 0.06, 0.15],
];
const SPIKES: Array<[number, number, number, number, number]> = [
  [0, 0.36, 0.05, -0.2, 0], [0.14, 0.33, 0.06, -0.2, -0.45], [-0.14, 0.33, 0.06, -0.2, 0.45], [0.08, 0.34, -0.12, 0.5, -0.3],
  [-0.08, 0.34, -0.12, 0.5, 0.3], [0.22, 0.24, -0.05, 0.1, -0.9], [-0.22, 0.24, -0.05, 0.1, 0.9], [0, 0.3, 0.2, -0.7, 0],
];

function Hair({ style, m }: { style: HairStyle; m: Materials }) {
  switch (style) {
    case "side-part":
      return (
        <group>
          <HairCap m={m} />
          <mesh position={[-0.1, 0.24, 0.17]} rotation={[0.3, 0, 0.5]} scale={[1.5, 0.55, 0.9]} material={m.hair}>
            <sphereGeometry args={[0.14, 16, 10]} />
          </mesh>
        </group>
      );
    case "spiky":
      return (
        <group>
          <HairCap m={m} length={1.2} />
          {SPIKES.map(([x, y, z, rx, rz]) => (
            <mesh key={`${x}${y}${z}`} position={[x, y, z]} rotation={[rx, 0, rz]} material={m.hair}>
              <coneGeometry args={[0.07, 0.2, 8]} />
            </mesh>
          ))}
        </group>
      );
    case "top-bun":
      return (
        <group>
          <HairCap m={m} />
          <mesh position={[0, 0.38, -0.06]} material={m.hair} castShadow>
            <sphereGeometry args={[0.13, 16, 12]} />
          </mesh>
        </group>
      );
    case "cap":
      return (
        <group>
          <HairCap m={m} length={1.62} radius={0.33} tilt={-0.1} />
          <mesh rotation={[-0.18, 0, 0]} material={m.dark} castShadow>
            <sphereGeometry args={[0.345, 24, 14, 0, Math.PI * 2, 0, 1.25]} />
          </mesh>
          <mesh position={[0, 0.15, 0.3]} rotation={[0.25, 0, 0]} scale={[1, 1, 0.85]} material={m.dark}>
            <cylinderGeometry args={[0.2, 0.2, 0.025, 20, 1, false, -Math.PI / 2, Math.PI]} />
          </mesh>
          <mesh position={[0, 0.27, 0.24]} rotation={[-0.75, 0, 0]} material={m.trim}>
            <circleGeometry args={[0.04, 6]} />
          </mesh>
        </group>
      );
    case "ponytail":
      return (
        <group>
          <HairCap m={m} />
          <mesh position={[0, 0.0, -0.4]} rotation={[0.45, 0, 0]} material={m.hair} castShadow>
            <capsuleGeometry args={[0.085, 0.28, 4, 10]} />
          </mesh>
          <mesh position={[0, 0.16, -0.32]} rotation={[1.1, 0, 0]} material={m.trim}>
            <torusGeometry args={[0.06, 0.018, 6, 14]} />
          </mesh>
        </group>
      );
    case "afro":
      return (
        <group>
          {AFRO_PUFFS.map(([x, y, z, r]) => (
            <mesh key={`${x}${y}${z}`} position={[x, y, z]} material={m.hair} castShadow>
              <sphereGeometry args={[r, 12, 10]} />
            </mesh>
          ))}
        </group>
      );
    case "beanie":
      return (
        <group>
          <mesh rotation={[-0.2, 0, 0]} material={m.trim} castShadow>
            <sphereGeometry args={[0.35, 24, 14, 0, Math.PI * 2, 0, 1.2]} />
          </mesh>
          <mesh position={[0, 0.12, -0.03]} rotation={[Math.PI / 2 - 0.2, 0, 0]} material={m.outfitDark}>
            <torusGeometry args={[0.31, 0.05, 10, 28]} />
          </mesh>
          <mesh position={[0, 0.4, -0.08]} material={m.white}>
            <sphereGeometry args={[0.075, 12, 10]} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.3, -0.06, -0.05]} scale={[0.5, 1, 1]} material={m.hair}>
              <sphereGeometry args={[0.1, 10, 8]} />
            </mesh>
          ))}
        </group>
      );
    case "bob":
      return (
        <group>
          <HairCap m={m} length={1.35} />
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.27, -0.06, -0.02]} scale={[0.5, 1.1, 1]} material={m.hair} castShadow>
              <sphereGeometry args={[0.22, 14, 12]} />
            </mesh>
          ))}
          <mesh position={[0, -0.04, -0.17]} scale={[1.2, 1, 0.7]} material={m.hair}>
            <sphereGeometry args={[0.25, 16, 12]} />
          </mesh>
          <mesh position={[0, 0.21, 0.2]} rotation={[0.55, 0, 0]} scale={[1.7, 0.45, 0.8]} material={m.hair}>
            <sphereGeometry args={[0.14, 16, 10]} />
          </mesh>
        </group>
      );
    case "long-headband":
      return (
        <group>
          <HairCap m={m} length={1.4} />
          <mesh position={[0, -0.24, -0.2]} scale={[1, 1, 0.55]} material={m.hair} castShadow>
            <capsuleGeometry args={[0.24, 0.32, 6, 14]} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.27, -0.12, 0.0]} scale={[0.45, 1, 0.8]} material={m.hair}>
              <capsuleGeometry args={[0.13, 0.26, 4, 10]} />
            </mesh>
          ))}
          <mesh position={[0, 0.1, -0.02]} rotation={[-0.5, 0, 0]} material={m.trim}>
            <torusGeometry args={[0.33, 0.03, 8, 32, Math.PI]} />
          </mesh>
        </group>
      );
  }
}

function HeadAccessoryMesh({ item, m }: { item: HeadAccessory; m: Materials }) {
  switch (item) {
    case "headset":
      return (
        <group>
          <mesh material={m.dark}>
            <torusGeometry args={[0.355, 0.022, 8, 28, Math.PI]} />
          </mesh>
          {([-1, 1] as const).map((s) => (
            <mesh key={s} position={[s * 0.34, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={m.dark}>
              <cylinderGeometry args={[0.085, 0.085, 0.07, 16]} />
            </mesh>
          ))}
          <mesh position={[-0.28, -0.13, 0.16]} rotation={[0.9, 0.6, 0]} material={m.dark}>
            <cylinderGeometry args={[0.012, 0.012, 0.3, 6]} />
          </mesh>
          <mesh position={[-0.16, -0.2, 0.28]} material={m.trim}>
            <sphereGeometry args={[0.03, 10, 8]} />
          </mesh>
        </group>
      );
    case "round-glasses":
      return (
        <group position={[0, 0.02, 0.33]}>
          {([-0.11, 0.11] as const).map((x) => (
            <mesh key={x} position={[x, 0, 0]} material={m.dark}>
              <torusGeometry args={[0.078, 0.012, 8, 22]} />
            </mesh>
          ))}
          <mesh material={m.dark}>
            <boxGeometry args={[0.07, 0.012, 0.012]} />
          </mesh>
        </group>
      );
    case "square-glasses":
      return (
        <group position={[0, 0.02, 0.33]}>
          {([-0.11, 0.11] as const).map((x) => (
            <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, Math.PI / 4]} material={m.dark}>
              <torusGeometry args={[0.095, 0.014, 6, 4]} />
            </mesh>
          ))}
          <mesh material={m.dark}>
            <boxGeometry args={[0.06, 0.014, 0.012]} />
          </mesh>
        </group>
      );
    case "pencil":
      return (
        <group position={[0.31, 0.1, 0.04]} rotation={[0.2, 0, 1.25]}>
          <mesh>
            <cylinderGeometry args={[0.018, 0.018, 0.22, 6]} />
            <meshStandardMaterial color="#f2c94c" />
          </mesh>
          <mesh position={[0, 0.125, 0]}>
            <cylinderGeometry args={[0.018, 0.018, 0.03, 6]} />
            <meshStandardMaterial color="#e8879a" />
          </mesh>
          <mesh position={[0, -0.13, 0]} rotation={[Math.PI, 0, 0]}>
            <coneGeometry args={[0.018, 0.04, 6]} />
            <meshStandardMaterial color="#e9d3b0" />
          </mesh>
        </group>
      );
    case "beard":
      return (
        <group>
          <mesh material={m.hair}>
            <sphereGeometry args={[0.334, 24, 12, Math.PI / 2 - 1.15, 2.3, 1.72, 0.95]} />
          </mesh>
          <mesh position={[0, -0.09, 0.305]} rotation={[0, 0, Math.PI / 2]} material={m.hair}>
            <capsuleGeometry args={[0.022, 0.1, 4, 8]} />
          </mesh>
        </group>
      );
    case "neck-headphones":
    case "none":
      return null;
  }
}
