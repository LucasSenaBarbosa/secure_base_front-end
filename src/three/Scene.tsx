import { CameraControls, ContactShadows, Environment, Html } from '@react-three/drei';
import { Canvas, useFrame } from '@react-three/fiber';
import { Bloom, EffectComposer, Noise, Vignette } from '@react-three/postprocessing';
import { Suspense, useRef, type Ref, type RefObject } from 'react';
import * as THREE from 'three';
import { moduleById } from '../sim/hardware';
import { useSim } from '../sim/store';
import type { DayPeriod, ModuleId } from '../sim/types';
import { Effects } from './Effects';
import { House } from './House';
import { HouseV2 } from './HouseV2';
import { frameOf, guideBox, projectGuide } from './spotlight';

type Cam = {
  setLookAt(px: number, py: number, pz: number, tx: number, ty: number, tz: number, transition?: boolean): void;
  rotate(azimuth: number, polar: number, transition: boolean): void;
};

const VIEWS: Record<string, { pos: [number, number, number]; target: [number, number, number] }> = {
  home: { pos: [3.6, 2.15, 4.35], target: [0.05, 0.78, 0] },
  front: { pos: [0.1, 1.05, 3.6], target: [0.05, 0.7, 0.15] },
  back: { pos: [0.15, 1.05, -3.5], target: [0.05, 0.62, -0.2] },
  top: { pos: [0.15, 5.2, 0.01], target: [0.05, 0.2, 0] },
  side: { pos: [4.3, 1.55, 0.4], target: [0.05, 0.75, 0] },
};

/** Céu, chão e luzes de cada período. A tarde é o visual escuro de sempre; o dia é claro de verdade. */
const LOOKS: Record<DayPeriod, {
  sky: string; ground: string; grid: number; amb: number; hemi: number; sun: number; sunColor: string;
  fill: number; env: number; exposure: number; bloom: number;
}> = {
  day: { sky: '#9cc7ee', ground: '#7d9070', grid: 0.12, amb: 0.42, hemi: 0.95, sun: 3.1, sunColor: '#fff6e6', fill: 0.7, env: 1.0, exposure: 1.0, bloom: 0.12 },
  dusk: { sky: '#10182b', ground: '#0c1322', grid: 1, amb: 0.18, hemi: 0.5, sun: 2.1, sunColor: '#ffeedd', fill: 0.45, env: 0.6, exposure: 0.92, bloom: 0.42 },
  night: { sky: '#070b14', ground: '#080d18', grid: 0.7, amb: 0.05, hemi: 0.12, sun: 0.1, sunColor: '#9fb4ff', fill: 0.04, env: 0.18, exposure: 0.92, bloom: 0.55 },
};
const SKY = Object.fromEntries(Object.entries(LOOKS).map(([k, v]) => [k, new THREE.Color(v.sky)])) as Record<DayPeriod, THREE.Color>;
const GROUND = Object.fromEntries(Object.entries(LOOKS).map(([k, v]) => [k, new THREE.Color(v.ground)])) as Record<DayPeriod, THREE.Color>;
const SUN = Object.fromEntries(Object.entries(LOOKS).map(([k, v]) => [k, new THREE.Color(v.sunColor)])) as Record<DayPeriod, THREE.Color>;

function CameraRig() {
  const controls = useRef<Cam>(null);
  const focus = useSim((s) => s.ui.focus);
  const auto = useSim((s) => s.ui.autoRotate);
  const applied = useRef(-1);

  useFrame(({ camera, size }, dt) => {
    const cam = controls.current;
    if (!cam) return;
    if (applied.current !== focus.nonce) {
      applied.current = focus.nonce;
      const view = VIEWS[focus.target] ?? (moduleById[focus.target as ModuleId] ? frameOf(focus.target as ModuleId, focus.wide) : undefined);
      if (view) cam.setLookAt(view.pos[0], view.pos[1], view.pos[2], view.target[0], view.target[1], view.target[2], applied.current > 0);
    } else if (auto && !guideBox.active) {
      cam.rotate(dt * 0.16, 0, false);
    }
    projectGuide(camera, size.width, size.height);
  });

  return (
    <CameraControls
      ref={controls as unknown as Ref<CameraControls>}
      makeDefault
      smoothTime={0.42}
      draggingSmoothTime={0.12}
      minDistance={1.2}
      maxDistance={11}
      maxPolarAngle={Math.PI * 0.49}
      dollySpeed={0.5}
    />
  );
}

/**
 * Luzes da cena. Sem `period`, segue o período escolhido no Laboratório;
 * `ground`/`grid`/`bloom` recebem o chão, a grade e o bloom para acompanharem o céu.
 */
export function Lights({
  period: fixed,
  ground,
  grid,
  bloom,
}: {
  period?: DayPeriod;
  ground?: RefObject<THREE.Mesh>;
  grid?: RefObject<THREE.GridHelper>;
  bloom?: RefObject<{ intensity: number }>;
} = {}) {
  const amb = useRef<THREE.AmbientLight>(null!);
  const hemi = useRef<THREE.HemisphereLight>(null!);
  const sun = useRef<THREE.DirectionalLight>(null!);
  const fill = useRef<THREE.DirectionalLight>(null!);
  useFrame(({ scene, gl }, dt) => {
    const period = fixed ?? useSim.getState().env.period;
    const look = LOOKS[period];
    const k = 1 - Math.exp(-dt * 2.2);
    const damp = (v: number, to: number) => THREE.MathUtils.damp(v, to, 2.2, dt);
    const bg = scene.background;
    if (bg instanceof THREE.Color) bg.lerp(SKY[period], k);
    amb.current.intensity = damp(amb.current.intensity, look.amb);
    hemi.current.intensity = damp(hemi.current.intensity, look.hemi);
    sun.current.intensity = damp(sun.current.intensity, look.sun);
    sun.current.color.lerp(SUN[period], k);
    fill.current.intensity = damp(fill.current.intensity, look.fill);
    scene.environmentIntensity = damp(scene.environmentIntensity ?? 1, look.env);
    gl.toneMappingExposure = damp(gl.toneMappingExposure, look.exposure);
    const floor = ground?.current?.material as THREE.MeshStandardMaterial | undefined;
    floor?.color.lerp(GROUND[period], k);
    const lines = grid?.current?.material as THREE.LineBasicMaterial | undefined;
    if (lines) {
      lines.transparent = true;
      lines.opacity = damp(lines.opacity, look.grid);
    }
    if (bloom?.current) bloom.current.intensity = damp(bloom.current.intensity, look.bloom);
  });
  return (
    <>
      <ambientLight ref={amb} intensity={0.18} />
      <hemisphereLight ref={hemi} args={['#c9d6ff', '#24180f', 0.5]} />
      <directionalLight
        ref={sun}
        position={[5.5, 8, 3.5]}
        intensity={2.1}
        color="#ffeedd"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0003}
        shadow-normalBias={0.02}
        shadow-camera-near={1}
        shadow-camera-far={24}
        shadow-camera-left={-6}
        shadow-camera-right={6}
        shadow-camera-top={6}
        shadow-camera-bottom={-6}
      />
      <directionalLight ref={fill} position={[-4, 3, -2]} intensity={0.7} color="#8ea4ff" />
    </>
  );
}

function Beacon() {
  const selected = useSim((s) => s.ui.selected);
  const ref = useRef<THREE.Mesh>(null!);
  useFrame(({ clock }) => {
    if (!ref.current) return;
    const s = 1 + Math.sin(clock.elapsedTime * 3.2) * 0.08;
    ref.current.scale.setScalar(s);
  });
  if (!selected || guideBox.active) return null;
  const target = moduleById[selected].view.target;
  return (
    <mesh ref={ref} position={target} rotation={[-Math.PI / 2, 0, 0]} raycast={() => {}}>
      <ringGeometry args={[0.16, 0.2, 48]} />
      <meshBasicMaterial color="#9b8cff" transparent opacity={0.9} toneMapped={false} depthWrite={false} />
    </mesh>
  );
}

export function Scene() {
  const model = useSim((s) => s.ui.model);
  const exploded = useSim((s) => s.ui.exploded);
  const ground = useRef<THREE.Mesh>(null!);
  const grid = useRef<THREE.GridHelper>(null!);
  const bloom = useRef<{ intensity: number }>(null!);
  return (
    <Canvas
      camera={{ position: [3.6, 2.15, 4.35], fov: 35, near: 0.05, far: 80 }}
      onCreated={({ camera }) => camera.lookAt(0.05, 0.78, 0)}
      shadows
      dpr={[1, 1.75]}
      gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.92 }}
      onPointerMissed={() => useSim.getState().setUi({ selected: null })}
    >
      <color attach="background" args={['#10182b']} />
      <Suspense fallback={<Html center><span className="loading-3d">Carregando gêmeo digital…</span></Html>}>
        {model === 'v2' ? <HouseV2 mode="lab" /> : <><House /><Effects /></>}
        <Environment preset="city" environmentIntensity={0.6} />
        {/* Na v2 a maquete inteira só se move ao explodir: a sombra de contato é refeita nessa hora, não a cada quadro. */}
        <ContactShadows
          key={model === 'v2' ? `v2-${exploded}` : 'v1'}
          frames={model === 'v2' ? 110 : Infinity}
          position={[0, -0.02, 0]}
          opacity={0.58}
          scale={10}
          blur={2.1}
          far={3}
          color="#05070c"
        />
      </Suspense>
      <Lights ground={ground} grid={grid} bloom={bloom} />
      <mesh ref={ground} rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.03, 0]} receiveShadow>
        <circleGeometry args={[7.5, 72]} />
        <meshStandardMaterial color="#0c1322" roughness={0.92} metalness={0.04} />
      </mesh>
      <gridHelper ref={grid} args={[14, 40, '#1c2838', '#121a28']} position={[0, -0.025, 0]} />
      <Beacon />
      <CameraRig />
      <EffectComposer multisampling={0}>
        <Bloom ref={bloom as unknown as Ref<never>} intensity={0.42} luminanceThreshold={0.78} luminanceSmoothing={0.28} mipmapBlur />
        <Vignette eskil={false} offset={0.18} darkness={0.42} />
        <Noise opacity={0.006} />
      </EffectComposer>
    </Canvas>
  );
}
