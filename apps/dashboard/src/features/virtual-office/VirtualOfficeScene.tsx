import { Html, OrbitControls } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import * as THREE from "three";
import { agentCatalog } from "../../data/agentCatalog";
import {
  agentStatusLabels as statusLabels,
  agentStatusSceneColors as statusColors,
} from "../../data/agentStatus";
import type { Agent, AgentStatus } from "../../types/agent";
import { AgentCharacter } from "./AgentCharacter";
import { appearanceFor } from "./agentAppearance";
import { fitCamera, framingPoints, viewAnglesFor } from "./cameraFit";
import { OfficeRoom, Workstation } from "./OfficeRoom";
import { buildOfficeStations } from "./officeLayout";
import type { OfficeStation, Vec3 } from "./officeLayout";
import "./VirtualOfficeScene.css";

interface VirtualOfficeSceneProps {
  agents: readonly Agent[];
  selectedAgentId: string;
  /** Agentes propostos no plano da conversa aberta: anel no piso e rótulo (sem mudar animação). */
  proposedAgentIds: ReadonlySet<string>;
  onSelect: (agentId: string) => void;
  htmlPortal: RefObject<HTMLElement>;
}

const FOV = 40;
/** Base do rótulo (o rótulo cresce para cima a partir daqui). */
const LABEL_Y = 2.55;
const FALLBACK_ACCENT = "#7d8cff";
const LABEL_WRAPPER_STYLE: CSSProperties = { pointerEvents: "none" };

/** Identidade visual vinda do catálogo único (data/agentCatalog.ts). */
function catalogEntry(agentId: string) {
  return agentCatalog.find((definition) => definition.id === agentId);
}

/** Indicador de estado flutuante sobre a cabeça. */
function StatusBeacon({ status, selected }: { status: AgentStatus; selected: boolean }) {
  const ring = useRef<THREE.Mesh>(null);
  const orb = useRef<THREE.Mesh>(null);
  const color = statusColors[status] ?? "#8db5ff";
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    if (ring.current) ring.current.rotation.z = t * 1.2;
    if (orb.current) orb.current.scale.setScalar(status === "error" ? 1 + Math.abs(Math.sin(t * 4)) * 0.35 : 1);
  });
  return (
    <group position={[0, 2.34, 0]}>
      <mesh ref={orb}>
        <sphereGeometry args={[selected ? 0.085 : 0.07, 16, 12]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.9} />
      </mesh>
      <mesh ref={ring} rotation={[Math.PI / 2.4, 0, 0]}>
        <torusGeometry args={[0.13, 0.012, 6, 28, Math.PI * 1.4]} />
        <meshBasicMaterial color={color} transparent opacity={0.75} />
      </mesh>
    </group>
  );
}

function AgentStation({
  agent,
  station,
  index,
  selected,
  proposed,
  onSelect,
  htmlPortal,
}: {
  agent: Agent;
  station: OfficeStation;
  index: number;
  selected: boolean;
  proposed: boolean;
  onSelect: () => void;
  htmlPortal: RefObject<HTMLElement>;
}) {
  const [hovered, setHovered] = useState(false);
  const definition = catalogEntry(agent.id);
  const accent = definition?.accentColor ?? FALLBACK_ACCENT;
  const appearance = appearanceFor(agent.id);
  const statusColor = statusColors[agent.status] ?? "#8db5ff";
  const displayName =
    typeof agent.name === "string" && agent.name.trim().length > 0 ? agent.name.trim() : definition?.name ?? agent.id;

  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = "pointer";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hovered]);

  return (
    <group
      position={station.agent}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      onPointerOver={(event) => {
        event.stopPropagation();
        setHovered(true);
      }}
      onPointerOut={() => setHovered(false)}
    >
      {/* Área de toque ampliada (invisível): facilita selecionar no celular */}
      <mesh position={[0, 1.1, 0.25]}>
        <cylinderGeometry args={[0.72, 0.72, 2.3, 12]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </mesh>

      {proposed && (
        // Anel estático no piso: destaque do plano, sem animação nova.
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0.25]}>
          <ringGeometry args={[0.78, 0.9, 40]} />
          <meshBasicMaterial color={accent} transparent opacity={0.85} depthWrite={false} />
        </mesh>
      )}
      <Workstation accent={accent} status={agent.status} deskProp={appearance.deskProp} selected={selected} hovered={hovered} />
      <AgentCharacter appearance={appearance} accent={accent} status={agent.status} index={index} selected={selected} />
      <StatusBeacon status={agent.status} selected={selected} />

      <group position={[0, LABEL_Y, 0]}>
        {/* Sem distanceFactor: tamanho fixo em pixels, legível em qualquer zoom e sem
            rótulos gigantes na fileira da frente. */}
        <Html
          transform={false}
          occlude={false}
          // Os wrappers do drei também não podem capturar toques/cliques do personagem
          // (sem `transform`, o drei aplica `style` à div interna e ignora `pointerEvents`).
          style={LABEL_WRAPPER_STYLE}
          wrapperClass="scene-label-anchor"
          portal={htmlPortal}
          // Rótulo do selecionado fica acima dos demais.
          zIndexRange={selected ? [16777272, 16777272] : undefined}
        >
          <div
            className={`scene-agent-label${selected ? " is-selected" : ""}${hovered ? " is-hovered" : ""}${proposed ? " is-proposed" : ""}`}
            style={{ "--agent-color": accent } as CSSProperties}
          >
            <b className="scene-agent-initial" aria-hidden="true">{appearance.badge}</b>
            <strong>
              <i style={{ backgroundColor: statusColor }} />
              {displayName}
            </strong>
            <span>{statusLabels[agent.status]}</span>
            <small>{agent.currentTask ?? "Sem tarefa informada"}</small>
            {proposed && <em className="scene-agent-proposed">Proposto no plano</em>}
          </div>
        </Html>
      </group>
    </group>
  );
}

/** Luz de destaque que acompanha a estação selecionada. */
function SelectionLight({ position }: { position: Vec3 | null }) {
  const light = useRef<THREE.SpotLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  const goal = useMemo(() => new THREE.Vector3(), []);
  useFrame(() => {
    if (!light.current || !position) return;
    goal.set(position[0] + 0.6, 6.2, position[2] + 1.6);
    light.current.position.lerp(goal, 0.12);
    goal.set(position[0], 0.6, position[2] + 0.3);
    target.position.lerp(goal, 0.12);
    target.updateMatrixWorld();
  });
  if (!position) return null;
  return (
    <>
      <primitive object={target} />
      <spotLight ref={light} target={target} position={[position[0], 6.2, position[2] + 1.6]} angle={0.36} penumbra={0.75} intensity={55} distance={14} decay={1.6} color="#fff1dc" />
    </>
  );
}

interface FitControls {
  target: THREE.Vector3;
  minDistance: number;
  maxDistance: number;
  update: () => void;
}

/** Enquadra as estações para a proporção atual (desktop, tablet ou celular). */
function CameraRig({ stations, resetKey }: { stations: readonly OfficeStation[]; resetKey: number }) {
  const camera = useThree((state) => state.camera);
  const width = useThree((state) => state.size.width);
  const height = useThree((state) => state.size.height);
  const controls = useThree((state) => state.controls) as unknown as FitControls | null;

  useEffect(() => {
    if (!controls || height <= 0 || !(camera instanceof THREE.PerspectiveCamera)) return;
    const aspect = width / height;
    const { azimuth, elevation } = viewAnglesFor(aspect);
    const fit = fitCamera(framingPoints(stations), { fovDeg: camera.fov, aspect, azimuth, elevation, fill: 0.94 });
    camera.position.set(...fit.position);
    controls.target.set(...fit.target);
    controls.minDistance = fit.distance * 0.45;
    controls.maxDistance = fit.distance * 1.3;
    controls.update();
  }, [camera, controls, width, height, stations, resetKey]);

  return null;
}

function SceneContents({
  agents,
  selectedAgentId,
  proposedAgentIds,
  onSelect,
  htmlPortal,
  resetKey,
}: VirtualOfficeSceneProps & { resetKey: number }) {
  // Uma estação por agente recebido.
  const stations = useMemo(() => buildOfficeStations(agents.length), [agents.length]);
  const selectedIndex = agents.findIndex((agent) => agent.id === selectedAgentId);
  const selectedStation = selectedIndex >= 0 ? stations[selectedIndex]?.agent ?? null : null;

  return (
    <>
      <color attach="background" args={["#0d1420"]} />
      <fog attach="fog" args={["#0d1420", 30, 60]} />

      <hemisphereLight args={["#d2ddff", "#1e2738", 1.45]} />
      <ambientLight intensity={0.25} />
      <directionalLight
        position={[7, 13, 9]}
        intensity={2.5}
        castShadow
        shadow-mapSize-width={2048}
        shadow-mapSize-height={2048}
        shadow-camera-left={-9}
        shadow-camera-right={9}
        shadow-camera-top={9}
        shadow-camera-bottom={-9}
        shadow-camera-near={1}
        shadow-camera-far={40}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />
      <pointLight position={[-4.1, 2.2, -3.6]} intensity={6} distance={7} decay={1.6} color="#9cc4ff" />
      <pointLight position={[4.1, 2.2, -3.6]} intensity={6} distance={7} decay={1.6} color="#9cc4ff" />
      <SelectionLight position={selectedStation} />

      <OfficeRoom />

      {agents.map((agent, index) => {
        const station = stations[index];
        if (!station) return null;
        return (
          <AgentStation
            key={agent.id}
            agent={agent}
            station={station}
            index={index}
            selected={selectedAgentId === agent.id}
            proposed={proposedAgentIds.has(agent.id)}
            onSelect={() => onSelect(agent.id)}
            htmlPortal={htmlPortal}
          />
        );
      })}


      <OrbitControls
        makeDefault
        enablePan={false}
        enableDamping
        dampingFactor={0.08}
        minPolarAngle={0.35}
        maxPolarAngle={1.25}
      />
      <CameraRig stations={stations} resetKey={resetKey} />
    </>
  );
}

export function VirtualOfficeScene(props: Omit<VirtualOfficeSceneProps, "htmlPortal">) {
  const htmlPortal = useRef<HTMLElement>(null!);
  const [resetKey, setResetKey] = useState(0);

  const setHtmlPortal = useCallback((element: HTMLDivElement | null) => {
    if (element) {
      htmlPortal.current = element;
    }
  }, []);

  return (
    <div className="office-scene-wrap">
      <div
        className="office-scene"
        // A cena 3D é apenas visual para tecnologias assistivas (o canvas não é
        // operável por teclado). role="img" dá significado ao aria-label e evita
        // que os rótulos 3D sejam lidos em duplicidade; a seleção acessível fica
        // nos botões do seletor de agentes.
        role="img"
        aria-label={`Escritório virtual 3D com ${props.agents.length} agentes em suas estações. Use os botões de seleção de agente abaixo da cena.`}
      >
        <div ref={setHtmlPortal} className="office-html-portal" />

        <Canvas shadows="soft" dpr={[1, 1.75]} camera={{ position: [8, 9, 12], fov: FOV, near: 0.1, far: 120 }}>
          <SceneContents {...props} htmlPortal={htmlPortal} resetKey={resetKey} />
        </Canvas>
      </div>

      <div className="office-scene-toolbar">
        <span className="office-scene-hint">Toque ou clique em um agente · arraste para girar · role ou use pinça para aproximar</span>
        <button type="button" className="office-scene-reset" onClick={() => setResetKey((key) => key + 1)}>
          Recentralizar vista
        </button>
      </div>
    </div>
  );
}
