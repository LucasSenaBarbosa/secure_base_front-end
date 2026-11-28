import * as THREE from 'three';
import type { ModuleId } from '../sim/types';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { replaceEsp32 } from './esp32board';

export const HOUSE_V2_URL = '/models/casa_smart_premium_v02.glb';
export const PARTS_V2_URL = '/models/componentes_casa_premium_v02.glb';

/** Target height of the maquette in the lab, in the same units as the wooden house. */
const HOUSE_HEIGHT = 2.05;

const GROUP_MODULE: Record<string, ModuleId> = {
  ESP32: 'esp32',
  LCD1602: 'lcd',
  BOTAO_01: 'btnL',
  BOTAO_02: 'btnR',
  BATERIA: 'battery',
  RFID: 'rfid',
  PIR: 'pir',
  DHT11: 'dht',
  SENSOR_AGUA: 'steam',
  MQ2: 'gas',
  BUZZER: 'buzzer',
  LED_AMARELO: 'led',
  RGB6812: 'rgb',
  SERVO_PORTA: 'doorServo',
  SERVO_JANELA: 'windowServo',
  VENTOINHA: 'fan',
  PIVO_PORTA_ENTRADA: 'door',
};

const SKIP_CAST = /^(Folhas|ESP32|LCD|BOTAO|BATERIA|RFID|PIR|DHT|SENSOR|MQ2|BUZZER|LED_|RGB|SERVO|VENTOINHA|Internal|External|Eletroduto)/;

export interface ExplodePiece {
  obj: THREE.Object3D;
  base: THREE.Vector3;
  dir: THREE.Vector3;
}

export interface V2House {
  root: THREE.Group;
  door: THREE.Object3D | null;
  fan: THREE.Object3D | null;
  /** Braços dos servos, com pivô no centro da engrenagem (giram em Z). */
  windowHorn: THREE.Object3D | null;
  doorHorn: THREE.Object3D | null;
  /** Janela basculante da suíte (`PIVO_JANELA_SUITE`), dobradiça no topo (gira em X). */
  tiltWindow: THREE.Object3D | null;
  modules: Map<ModuleId, THREE.Mesh[]>;
  wallMats: THREE.MeshStandardMaterial[];
  wallMeshes: THREE.Mesh[];
  pieces: ExplodePiece[];
  warmLeds: THREE.MeshStandardMaterial[];
  yellow: THREE.MeshStandardMaterial | null;
  rgb: THREE.MeshStandardMaterial | null;
  blade: THREE.MeshStandardMaterial | null;
  lcd: THREE.Mesh | null;
  pir: THREE.Object3D | null;
  buzzer: THREE.Object3D | null;
  gas: THREE.Object3D | null;
  ledAnchor: THREE.Object3D | null;
  rgbAnchor: THREE.Object3D | null;
  /** Capas amarelas dos botões, num grupo que afunda ao longo de `userData.travel`. */
  btnL: THREE.Object3D | null;
  btnR: THREE.Object3D | null;
}

export interface ShowPart {
  prefix: string;
  title: string;
  text: string;
  object: THREE.Group;
  spin: THREE.Object3D | null;
  glow: THREE.MeshStandardMaterial[];
}

export const SHOW_PARTS: { prefix: string; title: string; text: string }[] = [
  { prefix: 'ESP32', title: 'ESP32 PLUS', text: 'O cérebro do kit. Wi-Fi, Bluetooth e um pino para cada módulo.' },
  { prefix: 'LCD1602', title: 'LCD 1602', text: 'O que o firmware escreve aparece no visor.' },
  { prefix: 'DHT11', title: 'DHT11', text: 'Temperatura e umidade, lidas o tempo todo.' },
  { prefix: 'SERVO_PORTA', title: 'Servo da porta', text: 'Abre a porta quando a cena pede.' },
  { prefix: 'PIR', title: 'Sensor PIR', text: 'Percebe presença e acende o aviso no laboratório.' },
  { prefix: 'MQ2', title: 'MQ-2', text: 'Sente gás e dispara o alarme no modelo.' },
  { prefix: 'LED_AMARELO', title: 'LED amarelo', text: 'Luz principal da casa, com brilho por PWM.' },
  { prefix: 'VENTOINHA', title: 'Ventilador', text: 'A velocidade sobe e desce com o PWM.' },
  { prefix: 'RGB6812', title: 'LED RGB', text: 'Quatro LEDs endereçáveis para a luz ambiente.' },
  { prefix: 'RFID', title: 'Leitor RFID', text: 'Lê o cartão e o chaveiro na entrada.' },
  { prefix: 'BUZZER', title: 'Buzzer', text: 'Campainha, aviso e sirene.' },
  { prefix: 'SENSOR_AGUA', title: 'Sensor de vapor', text: 'Detecta chuva e manda fechar a janela.' },
];

function moduleOfName(name: string): ModuleId | null {
  if (GROUP_MODULE[name]) return GROUP_MODULE[name];
  const head = name.split('__')[0];
  return GROUP_MODULE[head] ?? null;
}

function asStandard(material: THREE.Material | THREE.Material[]): THREE.MeshStandardMaterial | null {
  const mat = Array.isArray(material) ? material[0] : material;
  if (!mat || !('emissive' in mat)) return null;
  return mat as THREE.MeshStandardMaterial;
}

function retargetMaterials(root: THREE.Object3D) {
  const clones = new Map<string, THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const src = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!src) return;
    let copy = clones.get(src.uuid);
    if (!copy) {
      copy = src.clone();
      const std = copy as THREE.MeshStandardMaterial;
      if (std.map) std.map.anisotropy = 8;
      clones.set(src.uuid, copy);
    }
    mesh.material = copy;
  });
}

function prepareSurface(mesh: THREE.Mesh) {
  const mat = asStandard(mesh.material);
  if (!mat) return;
  const glass = mat.transparent && mat.opacity < 0.9;
  const leaves = mesh.name.startsWith('Folhas');
  mesh.castShadow = !glass && !leaves && !SKIP_CAST.test(mesh.name);
  mesh.receiveShadow = !glass;
  if (leaves) mat.side = THREE.DoubleSide;
  if (glass) {
    mat.depthWrite = false;
    mat.envMapIntensity = 1.35;
    mat.roughness = Math.min(mat.roughness ?? 0.2, 0.16);
  } else if ('envMapIntensity' in mat) {
    mat.envMapIntensity = 0.9;
  }
}

/**
 * Junta a capa e o atuador amarelos do botão num grupo que afunda em direção à
 * placa. `userData.travel` é o deslocamento do curso inteiro (coordenadas do pai).
 */
function buttonCap(prefix: string, side: 'Left' | 'Right', root: THREE.Object3D): THREE.Group | null {
  const cap = root.getObjectByName(`${prefix}__Button_${side}_YellowCap`);
  const stem = root.getObjectByName(`${prefix}__Button_${side}_Yellow`);
  const pcb = root.getObjectByName(`${prefix}__Button_${side}_PCB`);
  const parent = cap?.parent;
  if (!cap || !pcb || !parent) return null;
  root.updateMatrixWorld(true);
  const capBox = new THREE.Box3().setFromObject(cap);
  if (stem) capBox.expandByObject(stem);
  const toBoard = new THREE.Box3().setFromObject(pcb).getCenter(new THREE.Vector3()).sub(capBox.getCenter(new THREE.Vector3()));
  const group = new THREE.Group();
  group.name = `${prefix}__press`;
  parent.add(group);
  parent.updateMatrixWorld(true);
  group.attach(cap);
  if (stem) group.attach(stem);
  // Curso de ~1/4 da altura da capa, em direção à placa, convertido para o espaço do pai.
  const world = toBoard.normalize().multiplyScalar(capBox.getSize(new THREE.Vector3()).length() * 0.12);
  const inv = parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  const scale = parent.getWorldScale(new THREE.Vector3());
  group.userData.travel = world.applyQuaternion(inv).divide(scale);
  return group;
}

/**
 * Coloca o braço do servo num pivô no centro da engrenagem. No GLB o braço tem a
 * origem no centro do corpo do servo, a 6 mm da engrenagem; girar em torno dela
 * fazia o braço orbitar solto.
 */
function hornPivot(hornName: string, gearName: string, root: THREE.Object3D): THREE.Group | null {
  const horn = root.getObjectByName(hornName) as THREE.Mesh | undefined;
  const gear = root.getObjectByName(gearName) as THREE.Mesh | undefined;
  const parent = horn?.parent;
  if (!horn?.isMesh || !gear?.isMesh || !parent || gear.parent !== parent) return null;
  gear.geometry.computeBoundingBox();
  const pivot = new THREE.Group();
  pivot.name = `${hornName}__pivot`;
  pivot.position.copy(gear.geometry.boundingBox!.getCenter(new THREE.Vector3()).applyMatrix4(gear.matrix));
  parent.add(pivot);
  parent.updateMatrixWorld(true);
  pivot.attach(horn);
  return pivot;
}

/**
 * O GLB da v2 deixa a suíte aberta nos fundos: a parede leste e a laje da suíte
 * param antes da parede dos fundos (fresta vertical sem parede e sem teto), e há
 * frestas entre a parede leste e o caixilho da janela lateral. Fecha esses vãos
 * com caixas do mesmo material, medidas a partir das peças vizinhas.
 */
export function patchV2Gaps(clone: THREE.Object3D): THREE.Mesh[] {
  clone.updateMatrixWorld(true);
  const get = (name: string) => {
    const mesh = clone.getObjectByName(name) as THREE.Mesh | undefined;
    return mesh?.isMesh ? mesh : null;
  };
  const wall = get('Parede_suite_leste');
  const back = get('Fundos_T1_alvenaria_039');
  const roof = get('Cobertura_suite');
  const sill = get('Caixilho_lateral_suite_soleira');
  const head = get('Caixilho_lateral_suite_verga');
  const frame = get('Moldura_suite_dir');
  if (!wall || !back || !roof) return [];
  const W = new THREE.Box3().setFromObject(wall);
  const B = new THREE.Box3().setFromObject(back);
  const R = new THREE.Box3().setFromObject(roof);
  const eps = (W.max.y - W.min.y) * 0.002;
  const added: THREE.Mesh[] = [];

  const fill = (like: THREE.Mesh, name: string, min: THREE.Vector3, max: THREE.Vector3) => {
    if (max.x - min.x <= eps || max.y - min.y <= eps || max.z - min.z <= eps) return;
    const parent = like.parent ?? clone;
    const local = new THREE.Box3(min, max).applyMatrix4(parent.matrixWorld.clone().invert());
    const size = local.getSize(new THREE.Vector3());
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), like.material);
    mesh.geometry.userData.owned = true;
    mesh.name = name;
    mesh.position.copy(local.getCenter(new THREE.Vector3()));
    parent.add(mesh);
    added.push(mesh);
  };
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  // Parede leste até a parede dos fundos, incluindo o canto.
  fill(wall, 'Fechamento_suite_leste_fundos', v(W.min.x, W.min.y, B.min.z), v(W.max.x, W.max.y, W.min.z + eps));
  fill(wall, 'Fechamento_suite_canto', v(B.max.x - eps, W.min.y, B.min.z), v(W.min.x + eps, W.max.y, B.max.z));
  // Laje da suíte até os fundos, com o mesmo beiral da frente.
  const overhang = frame ? Math.max(0, R.max.z - new THREE.Box3().setFromObject(frame).max.z) : 0;
  fill(roof, 'Fechamento_cobertura_suite', v(R.min.x, R.min.y, B.min.z - overhang), v(R.max.x, R.max.y, R.min.z + eps));

  if (sill && head) {
    const S = new THREE.Box3().setFromObject(sill);
    const H = new THREE.Box3().setFromObject(head);
    const front = frame ? new THREE.Box3().setFromObject(frame).min.z : S.max.z;
    // Fresta entre a parede e o caixilho, e as faixas abaixo e acima da janela.
    fill(wall, 'Fechamento_suite_montante', v(W.min.x, W.min.y, W.max.z - eps), v(W.max.x, W.max.y, S.min.z + eps));
    fill(wall, 'Fechamento_suite_peitoril', v(W.min.x, W.min.y, W.max.z - eps), v(W.max.x, S.min.y + eps, front + eps));
    fill(wall, 'Fechamento_suite_verga', v(W.min.x, H.max.y - eps, W.max.z - eps), v(W.max.x, W.max.y, front + eps));
  }
  return added;
}

/** Espelhamento (escala negativa) inverte a ordem dos vértices; desfaz para a face não sumir. */
function flipWinding(geo: THREE.BufferGeometry) {
  if (geo.index) {
    const idx = geo.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const t = idx[i];
      idx[i] = idx[i + 2];
      idx[i + 2] = t;
    }
    geo.index.needsUpdate = true;
    return;
  }
  for (const attr of Object.values(geo.attributes) as THREE.BufferAttribute[]) {
    const { array, itemSize } = attr;
    for (let v = 0; v < attr.count; v += 3) {
      for (let k = 0; k < itemSize; k++) {
        const a = v * itemSize + k;
        const c = (v + 2) * itemSize + k;
        const t = array[a];
        array[a] = array[c];
        array[c] = t;
      }
    }
    attr.needsUpdate = true;
  }
}

/**
 * A v2 tem ~850 malhas, quase todas peças paradas (móveis, molduras, detalhes);
 * desenhar cada uma na imagem, na sombra e na sombra de contato travava a cena.
 * Junta, dentro de cada peça da explosão, as malhas estáticas que usam o mesmo
 * material numa só. Módulos, partes animadas e vidros ficam como estão.
 */
function mergeStatic(pieces: THREE.Object3D[], keep: (THREE.Object3D | null)[], wallMeshes: THREE.Mesh[]) {
  const frozen = new Set(keep.filter(Boolean) as THREE.Object3D[]);
  const walls = new Set(wallMeshes);
  const inv = new THREE.Matrix4();
  const rel = new THREE.Matrix4();
  for (const piece of pieces) {
    piece.updateMatrixWorld(true);
    inv.copy(piece.matrixWorld).invert();
    const groups = new Map<string, THREE.Mesh[]>();
    piece.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || mesh === piece || Array.isArray(mesh.material) || mesh.userData.module) return;
      for (let n: THREE.Object3D | null = mesh; n && n !== piece; n = n.parent) {
        if (frozen.has(n) || !n.visible) return;
      }
      const mat = mesh.material as THREE.Material;
      if (mat.transparent) return;
      const geo = mesh.geometry;
      const attrs = Object.keys(geo.attributes).sort().join(',');
      const key = [mat.uuid, mesh.castShadow, mesh.receiveShadow, walls.has(mesh), geo.index ? 'i' : 'n', attrs].join('|');
      const list = groups.get(key);
      if (list) list.push(mesh);
      else groups.set(key, [mesh]);
    });
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const geos = list.map((mesh) => {
        rel.multiplyMatrices(inv, mesh.matrixWorld);
        const geo = mesh.geometry.clone().applyMatrix4(rel);
        geo.morphAttributes = {};
        if (rel.determinant() < 0) flipWinding(geo);
        return geo;
      });
      const merged = mergeGeometries(geos, false);
      geos.forEach((geo) => geo.dispose());
      if (!merged) continue;
      merged.userData.owned = true;
      const first = list[0];
      const mesh = new THREE.Mesh(merged, first.material);
      mesh.name = `merged__${first.name}`;
      mesh.castShadow = first.castShadow;
      mesh.receiveShadow = first.receiveShadow;
      piece.add(mesh);
      for (const old of list) {
        old.removeFromParent();
        if (old.geometry.userData.owned) old.geometry.dispose();
        const at = wallMeshes.indexOf(old);
        if (at >= 0) wallMeshes.splice(at, 1);
      }
      if (walls.has(first)) wallMeshes.push(mesh);
    }
  }
}

export function buildHouseV2(scene: THREE.Group): V2House {
  const clone = scene.clone(true);
  retargetMaterials(clone);
  patchV2Gaps(clone);
  clone.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) prepareSurface(mesh);
  });

  const modules = new Map<ModuleId, THREE.Mesh[]>();
  clone.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    let id: ModuleId | null = null;
    for (let n: THREE.Object3D | null = mesh; n; n = n.parent) {
      id = moduleOfName(n.name);
      if (id) break;
    }
    if (!id) return;
    mesh.userData.module = id;
    const list = modules.get(id);
    if (list) list.push(mesh);
    else modules.set(id, [mesh]);
  });

  const wallMats: THREE.MeshStandardMaterial[] = [];
  const wallMeshes: THREE.Mesh[] = [];
  const wallClones = new Map<string, THREE.MeshStandardMaterial>();
  clone.getObjectByName('01_Arquitetura')?.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material)) return;
    const src = asStandard(mesh.material);
    if (!src || (src.transparent && src.opacity < 0.9)) return;
    let mat = wallClones.get(src.uuid);
    if (!mat) {
      mat = src.clone();
      wallClones.set(src.uuid, mat);
      wallMats.push(mat);
    }
    mesh.material = mat;
    wallMeshes.push(mesh);
  });

  const warmLeds: THREE.MeshStandardMaterial[] = [];
  clone.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = asStandard(mesh.material);
    if (!mat?.emissive) return;
    const glow = mat.emissive.r + mat.emissive.g + mat.emissive.b;
    if (glow < 0.2) return;
    mat.toneMapped = false;
    mat.emissiveIntensity = 1.4;
    if (!warmLeds.includes(mat)) warmLeds.push(mat);
  });

  const yellow = new THREE.MeshStandardMaterial({
    color: '#ffe1a8',
    emissive: new THREE.Color('#ffb21a'),
    emissiveIntensity: 0.4,
    roughness: 0.28,
    toneMapped: false,
  });
  clone.traverse((o) => {
    if (o.name.includes('Yellow_LED_Lens') || o.name.includes('Yellow_LED_Chip')) {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) mesh.material = yellow;
    }
  });

  const rgb = new THREE.MeshStandardMaterial({
    color: '#f4f4f4',
    emissive: new THREE.Color('#000000'),
    emissiveIntensity: 2,
    roughness: 0.32,
    toneMapped: false,
  });
  const rgbMesh = clone.getObjectByName('RGB6812__RGB6812_LED_Emit') as THREE.Mesh | undefined;
  if (rgbMesh?.isMesh) rgbMesh.material = rgb;

  const bladeMesh = clone.getObjectByName('VENTOINHA__Fan_Rotor_Blades') as THREE.Mesh | undefined;
  const bladeSrc = bladeMesh && asStandard(bladeMesh.material);
  const blade = bladeSrc ? bladeSrc.clone() : null;
  if (blade && bladeMesh) {
    blade.transparent = true;
    blade.opacity = 1;
    blade.side = THREE.DoubleSide;
    blade.depthWrite = true;
    bladeMesh.material = blade;
  }

  const door = clone.getObjectByName('PIVO_PORTA_ENTRADA');
  const fan = clone.getObjectByName('PIVO_ROTOR');
  if (fan) fan.userData.baseQuat = fan.quaternion.clone();
  const windowHorn = hornPivot('SERVO_JANELA__Servo_Window_Horn', 'SERVO_JANELA__Servo_Window_Gear', clone);
  const doorHorn = hornPivot('SERVO_PORTA__Servo_Right_Horn', 'SERVO_PORTA__Servo_Right_Gear', clone);
  const tiltWindow = clone.getObjectByName('PIVO_JANELA_SUITE') ?? null;
  const btnL = buttonCap('BOTAO_01', 'Left', clone);
  const btnR = buttonCap('BOTAO_02', 'Right', clone);

  const esp = replaceEsp32(clone);
  esp?.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const list = modules.get('esp32') ?? [];
    list.push(mesh);
    modules.set('esp32', list);
  });

  clone.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(clone);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  clone.position.set(-center.x, -bounds.min.y, -center.z);

  const house = clone.getObjectByName('CASA_PREMIUM_V02') ?? clone;
  house.updateMatrixWorld(true);
  const houseCenter = new THREE.Box3().setFromObject(house).getCenter(new THREE.Vector3());
  house.worldToLocal(houseCenter);
  const pieces: ExplodePiece[] = house.children.map((obj) => {
    const local = new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3());
    house.worldToLocal(local);
    const dir = local.sub(houseCenter);
    dir.y *= 1.45;
    if (obj.name.startsWith('00_')) dir.set(0, -0.06, 0);
    if (obj.name.startsWith('01_')) dir.multiplyScalar(0.2);
    if (obj.name.startsWith('03_')) dir.y += 0.1;
    if (obj.name.startsWith('06_')) dir.y -= 0.04;
    return { obj, base: obj.position.clone(), dir: dir.multiplyScalar(0.62) };
  });
  mergeStatic(pieces.map((p) => p.obj), [door ?? null, fan ?? null, windowHorn, doorHorn, tiltWindow, btnL, btnR, esp ?? null], wallMeshes);

  const root = new THREE.Group();
  root.name = 'house-v2';
  root.add(clone);
  root.scale.setScalar(HOUSE_HEIGHT / Math.max(size.y, 0.001));

  return {
    root,
    door: door ?? null,
    fan: fan ?? null,
    windowHorn,
    doorHorn,
    tiltWindow,
    modules,
    wallMats,
    wallMeshes,
    pieces,
    warmLeds,
    yellow,
    rgb: rgbMesh?.isMesh ? rgb : null,
    blade: blade ?? null,
    lcd: (clone.getObjectByName('LCD1602__LCD1602_Front_LCDText') as THREE.Mesh | undefined) ?? null,
    pir: clone.getObjectByName('PIR') ?? null,
    buzzer: clone.getObjectByName('BUZZER') ?? null,
    gas: clone.getObjectByName('MQ2') ?? null,
    ledAnchor: clone.getObjectByName('LED_AMARELO') ?? null,
    rgbAnchor: clone.getObjectByName('RGB6812') ?? null,
    btnL,
    btnR,
  };
}

function pivotRotors(group: THREE.Group) {
  const rotors = group.children.filter((child) => child.name.includes('Rotor'));
  if (rotors.length < 2) return null;
  const box = new THREE.Box3();
  rotors.forEach((rotor) => box.expandByObject(rotor));
  const pivot = new THREE.Group();
  pivot.name = 'rotor-spin';
  const center = box.getCenter(new THREE.Vector3());
  group.worldToLocal(center);
  pivot.position.copy(center);
  group.add(pivot);
  group.updateMatrixWorld(true);
  rotors.forEach((rotor) => pivot.attach(rotor));
  return pivot;
}

export function buildShowParts(scene: THREE.Group): ShowPart[] {
  const clone = scene.clone(true);
  retargetMaterials(clone);
  replaceEsp32(clone);
  const buckets = new Map<string, THREE.Mesh[]>();
  clone.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible || !mesh.name.includes('__') || mesh.name.includes('Devkit')) return;
    prepareSurface(mesh);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const key = mesh.name.split('__')[0];
    const list = buckets.get(key);
    if (list) list.push(mesh);
    else buckets.set(key, [mesh]);
  });

  return SHOW_PARTS.flatMap((part) => {
    const devkit = part.prefix === 'ESP32' ? clone.getObjectByName('ESP32__Devkit') : null;
    const meshes = buckets.get(part.prefix);
    if (!devkit && !meshes?.length) return [];
    const group = new THREE.Group();
    group.name = part.prefix;
    if (devkit) {
      devkit.quaternion.identity();
      devkit.rotateX(Math.PI / 2);
      group.add(devkit);
    } else meshes!.forEach((mesh) => group.add(mesh));
    group.updateMatrixWorld(true);
    const spin = part.prefix === 'VENTOINHA' ? pivotRotors(group) : null;
    const box = new THREE.Box3().setFromObject(group);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    group.children.forEach((child) => child.position.sub(center));
    group.scale.setScalar(1.25 / Math.max(size.x, size.y, size.z, 1e-4));

    const glow: THREE.MeshStandardMaterial[] = [];
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const lens = mesh.name.includes('Yellow_LED_Lens') || mesh.name.includes('Yellow_LED_Chip') || mesh.name.includes('LED_Emit');
      const mat = asStandard(mesh.material);
      if (!mat) return;
      if (lens) {
        const lit = mat.clone();
        lit.emissive = new THREE.Color(mesh.name.includes('LED_Emit') ? '#8b5cf6' : '#ffb21a');
        lit.emissiveIntensity = 1.6;
        lit.toneMapped = false;
        mesh.material = lit;
        glow.push(lit);
      } else if (mat.emissive && mat.emissive.r + mat.emissive.g + mat.emissive.b > 0.2) {
        mat.toneMapped = false;
        glow.push(mat);
      }
    });
    return [{ ...part, object: group, spin, glow }];
  });
}

export function disposeMaterials(root: THREE.Object3D) {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    // Geometrias criadas aqui (fechamentos e malhas juntadas); as do GLB ficam no cache do useGLTF.
    if (mesh.geometry.userData.owned) mesh.geometry.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((mat) => mat?.dispose());
  });
}
