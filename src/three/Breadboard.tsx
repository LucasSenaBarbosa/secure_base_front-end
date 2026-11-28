import { ContactShadows, Environment, Html, OrbitControls, useGLTF } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Suspense, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { MODULE_NET, NET_BY_ID, netFocus, netLevel } from '../sim/wiring';
import { LCD_H, LCD_W, drawLcd } from '../sim/lcd';
import { useSim } from '../sim/store';
import { advanceRotor, hornAngle } from './motion';
import { PARTS_URL, buildProtoboard, type ProtoAnchors } from './protoboardModel';

const netOf = (obj: THREE.Object3D | null): string | null => {
  for (let n = obj; n; n = n.parent) {
    const wire = /^(?:Wire|Dupont)_([A-Za-z0-9]+)/.exec(n.name);
    if (wire) return wire[1];
    const mod = /^Mod_([A-Za-z0-9]+)/.exec(n.name);
    if (mod) return MODULE_NET[mod[1]] ?? null;
  }
  return null;
};

function Board({
  selected,
  onSelect,
  onHover,
}: {
  selected: string | null;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
}) {
  const { scene } = useGLTF(PARTS_URL);
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update(): void } | null;
  const size = useThree((s) => s.size);
  const bench = useMemo(() => buildProtoboard(scene), [scene]);

  // Enquadra a bancada inteira na primeira vista (e quando o palco muda de tamanho).
  useEffect(() => {
    if (!controls) return;
    const box = bench.anchors.bounds;
    const center = box.getCenter(new THREE.Vector3());
    const dims = box.getSize(new THREE.Vector3());
    const dir = new THREE.Vector3(0, 0.84, 0.54).normalize();
    const half = THREE.MathUtils.degToRad(camera.fov / 2);
    const aspect = size.width / Math.max(1, size.height);
    const byWidth = (dims.x / 2) / (Math.tan(half) * aspect);
    const byDepth = (dims.z * dir.y + dims.y * dir.z) / 2 / Math.tan(half);
    const dist = Math.max(byWidth, byDepth) * 1.04 + dims.y * 0.5;
    center.y = 0.5;
    controls.target.copy(center);
    camera.position.copy(center).addScaledVector(dir, dist);
    camera.lookAt(center);
    controls.update();
  }, [bench, camera, controls, size.width, size.height]);

  // O LCD da bancada mostra o mesmo texto do firmware que o LCD da casa.
  useEffect(() => {
    const screen = bench.root.getObjectByName('LCD1602__LCD1602_Front_LCDText') as THREE.Mesh | undefined;
    if (!screen?.isMesh) return;
    const canvas = document.createElement('canvas');
    canvas.width = LCD_W;
    canvas.height = LCD_H;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.center.set(0.5, 0.5);
    tex.repeat.set(-1, 1);
    const prev = screen.material;
    screen.material = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
    const ctx = canvas.getContext('2d')!;
    const paint = () => {
      const { act } = useSim.getState();
      drawLcd(ctx, act.lcd, act.backlight);
      tex.needsUpdate = true;
    };
    paint();
    const unsub = useSim.subscribe((st, p) => {
      if (st.act.lcd !== p.act.lcd || st.act.backlight !== p.act.backlight) paint();
    });
    return () => {
      unsub();
      tex.dispose();
      (screen.material as THREE.Material).dispose();
      screen.material = prev;
    };
  }, [bench]);
  const wires = useMemo(() => {
    const list: { id: string; mat: THREE.MeshStandardMaterial }[] = [];
    bench.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      const id = mesh.isMesh ? /^Wire_([A-Za-z0-9]+)/.exec(mesh.name)?.[1] : undefined;
      if (!id) return;
      const color = new THREE.Color(NET_BY_ID[id]?.color ?? '#ffffff');
      const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.2, roughness: 0.42, metalness: 0.05 });
      mesh.material = mat;
      list.push({ id, mat });
    });
    return list;
  }, [bench]);

  useEffect(() => () => {
    bench.live.led?.dispose();
    bench.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      // Cópias das malhas do GLB dividem geometria e material com o cache do useGLTF.
      if (!mesh.isMesh || mesh.userData.shared) return;
      mesh.geometry.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((mat) => {
        (mat as THREE.MeshStandardMaterial).map?.dispose();
        mat.dispose();
      });
    });
  }, [bench]);

  const focus = selected ? netFocus(selected) : null;
  const focusRef = useRef(focus);
  focusRef.current = focus;

  const fanAngle = useRef(0);
  const spin = useMemo(() => new THREE.Quaternion(), []);

  useFrame((_, dt) => {
    const { sensors, act } = useSim.getState();
    const hot = focusRef.current;
    const d = Math.min(dt, 0.05);
    const { doorHorn, windowHorn, fan, led } = bench.live;
    if (doorHorn) doorHorn.rotation.y = THREE.MathUtils.damp(doorHorn.rotation.y, -hornAngle(act.doorPos), 8, d);
    if (windowHorn) windowHorn.rotation.y = THREE.MathUtils.damp(windowHorn.rotation.y, -hornAngle(act.windowPos), 8, d);
    if (fan) {
      fanAngle.current = advanceRotor(fanAngle.current, Math.abs(act.fanRpm), d, 0.05);
      fan.quaternion.copy(fan.userData.base).multiply(spin.setFromAxisAngle(fan.userData.axis, fanAngle.current));
    }
    if (led) led.emissiveIntensity = THREE.MathUtils.damp(led.emissiveIntensity, (act.led / 255) * 4, 12, d);
    const t = performance.now() / 1000;
    for (const wire of wires) {
      let level = netLevel(wire.id, sensors, act);
      if (wire.id === 'buzzer' && level > 0.2) level = 0.35 + 0.65 * Math.abs(Math.sin(t * 18));
      if ((wire.id === 'sda' || wire.id === 'scl') && level > 0) {
        level = Math.min(1, level * 0.65 + 0.2 + 0.18 * Math.abs(Math.sin(t * 8)));
      }
      const on = !hot || hot.includes(wire.id);
      const target = on ? 0.12 + level * 1.45 : 0.02;
      wire.mat.emissiveIntensity = THREE.MathUtils.damp(wire.mat.emissiveIntensity, target, 8, dt);
      wire.mat.opacity = THREE.MathUtils.damp(wire.mat.opacity, on ? 1 : 0.35, 8, dt);
      wire.mat.transparent = wire.mat.opacity < 0.99;
    }
  });

  const hover = (e: { stopPropagation: () => void; object: THREE.Object3D }) => {
    e.stopPropagation();
    const id = netOf(e.object);
    onHover(id);
    gl.domElement.style.cursor = id ? 'pointer' : '';
  };

  return (
    <>
      <Tags anchors={bench.anchors} />
      <primitive
        object={bench.root}
        onClick={(e: { stopPropagation: () => void; object: THREE.Object3D }) => {
          e.stopPropagation();
          onSelect(netOf(e.object));
        }}
        onPointerOver={hover}
        onPointerOut={() => {
          onHover(null);
          gl.domElement.style.cursor = '';
        }}
      />
    </>
  );
}

function Tags({ anchors }: { anchors: ProtoAnchors }) {
  const at = (v: THREE.Vector3) => [v.x, v.y, v.z] as [number, number, number];
  return (
    <>
      {anchors.railRed.map((v, i) => <Html key={`r${i}`} position={at(v)} center><span className="bb-tag">5 V</span></Html>)}
      {anchors.railBlue.map((v, i) => <Html key={`b${i}`} position={at(v)} center><span className="bb-tag">GND</span></Html>)}
      <Html position={at(anchors.dht)} center><span className="bb-tag">3V3 · DHT11</span></Html>
      <Html position={at(anchors.esp32)} center><span className="bb-tag">ESP32</span></Html>
      <Html position={at(anchors.battery)} center><span className="bb-tag">6×AA</span></Html>
    </>
  );
}

const TARGET: [number, number, number] = [0, 0.6, 0.4];

function Rig() {
  return (
    <OrbitControls
      makeDefault
      target={TARGET}
      minDistance={5}
      maxDistance={48}
      minPolarAngle={0.08}
      maxPolarAngle={Math.PI / 2.15}
      enableDamping
    />
  );
}

export function BreadboardScene({
  selected,
  onSelect,
  onHover,
}: {
  selected: string | null;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
}) {
  return (
    <Canvas
      camera={{ position: [0, 33, 21], fov: 36, near: 0.1, far: 160 }}
      onCreated={({ camera }) => camera.lookAt(...TARGET)}
      shadows
      dpr={[1, 1.75]}
      gl={{ antialias: true, toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1.0 }}
      onPointerMissed={() => onSelect(null)}
    >
      <color attach="background" args={['#10182b']} />
      <ambientLight intensity={0.25} />
      <hemisphereLight args={['#dfe8ff', '#2a2118', 0.55]} />
      <directionalLight
        position={[8, 22, 12]}
        intensity={2.3}
        color="#fff4e8"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
        shadow-camera-near={2}
        shadow-camera-far={60}
        shadow-camera-left={-20}
        shadow-camera-right={20}
        shadow-camera-top={14}
        shadow-camera-bottom={-14}
      />
      <directionalLight position={[-10, 8, -6]} intensity={0.5} color="#8ea4ff" />
      <Suspense fallback={<Html center><span className="loading-3d">Carregando protoboard…</span></Html>}>
        <Board selected={selected} onSelect={onSelect} onHover={onHover} />
        <Environment preset="apartment" environmentIntensity={0.45} />
        <ContactShadows position={[0, 0.005, 0]} opacity={0.45} scale={46} blur={2.4} far={4} color="#05070c" />
      </Suspense>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]} receiveShadow>
        <circleGeometry args={[90, 72]} />
        <meshStandardMaterial color="#17263a" roughness={0.9} metalness={0} />
      </mesh>
      <Rig />
    </Canvas>
  );
}

useGLTF.preload(PARTS_URL);
