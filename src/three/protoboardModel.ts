import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ESP32_BOTTOM_PINS, ESP32_TOP_PINS, makeEsp32Board } from './esp32board';

/**
 * Bancada da página Protoboard, montada em escala real (1 unidade = 1 cm): uma
 * protoboard de 830 pontos, o ESP32 DevKit encaixado sobre a canaleta e os módulos
 * reais do kit (o mesmo GLB de componentes da casa v2) em volta, ligados por jumpers
 * com conectores Dupont.
 *
 * Contrato com `Breadboard.tsx`: cada fio é uma malha `Wire_<rede>`, cada módulo um
 * grupo `Mod_<id>` e cada conector Dupont uma malha `Dupont_<rede>`.
 */

export const PARTS_URL = '/models/componentes_casa_premium_v02.glb';

/** Metros do GLB → centímetros da bancada. */
const M = 100;
const PITCH = 0.254;
const COLS = 63;
/** Linhas a–e e f–j: a canaleta central tem 7,62 mm entre e/f. */
const ROW0 = 0.381;
const ROW_A = ROW0 + 4 * PITCH;
const RAIL_IN = 2.159;
const RAIL_OUT = 2.413;
const BOARD_L = (COLS - 1) * PITCH + 0.9;
const BOARD_W = 5.45;
const BOARD_H = 0.85;
/** Fileiras de pinos do DevKit nas linhas b e i (22,86 mm), deixando a e j livres para os jumpers. */
const ESP_COL0 = 25;
const ESP_W = 0.0254;
const MODULE_GAP = 0.6;

const colX = (col: number) => (col - 32) * PITCH;
/** `side` −1 = metade de cima (a–e), +1 = metade de baixo (f–j). */
const rowZ = (row: number, side: number) => side * (ROW0 + row * PITCH);
/** Furos do barramento: 50 por linha, em grupos de 5. */
const RAIL_COLS = Array.from({ length: 50 }, (_, i) => 3 + i + Math.floor(i / 5));

type Side = -1 | 1;
type Rail = 'red' | 'blue';
const railZ = (rail: Rail, side: Side) => side * (rail === 'red' ? RAIL_OUT : RAIL_IN);

export interface ProtoAnchors {
  esp32: THREE.Vector3;
  battery: THREE.Vector3;
  dht: THREE.Vector3;
  railRed: THREE.Vector3[];
  railBlue: THREE.Vector3[];
  bounds: THREE.Box3;
}

/** Peças que se mexem com o simulador (o mesmo estado que anima a casa). */
export interface ProtoLive {
  doorHorn: THREE.Object3D | null;
  windowHorn: THREE.Object3D | null;
  /** Hélice do ventilador; gira em torno de `userData.axis` (eixo local). */
  fan: THREE.Object3D | null;
  led: THREE.MeshStandardMaterial | null;
}

export interface Protoboard {
  root: THREE.Group;
  anchors: ProtoAnchors;
  live: ProtoLive;
}

/* ------------------------------------------------------------------ placa */

function boardTexture() {
  const px = 64; // pixels por unidade (cm)
  const c = document.createElement('canvas');
  c.width = Math.round(BOARD_L * px);
  c.height = Math.round(BOARD_W * px);
  const g = c.getContext('2d')!;
  const X = (x: number) => (x + BOARD_L / 2) * px;
  const Z = (z: number) => (z + BOARD_W / 2) * px;
  g.fillStyle = '#f1f0eb';
  g.fillRect(0, 0, c.width, c.height);
  // Canaleta central e frisos entre o barramento e a área de terminais.
  g.fillStyle = '#d9d8d1';
  g.fillRect(0, Z(-0.11), c.width, 0.22 * px);
  g.fillStyle = '#e4e3dc';
  for (const side of [-1, 1]) g.fillRect(0, Z(side * 1.78) - 0.06 * px, c.width, 0.12 * px);
  // Linhas vermelha (+) e azul (−) dos barramentos.
  for (const side of [-1, 1] as Side[]) {
    for (const rail of ['red', 'blue'] as Rail[]) {
      const z = railZ(rail, side) + side * (rail === 'red' ? 0.2 : -0.2);
      g.fillStyle = rail === 'red' ? '#d23a3a' : '#2c5fc8';
      g.fillRect(X(colX(2)), Z(z) - 0.025 * px, X(colX(62)) - X(colX(2)), 0.05 * px);
      g.font = `700 ${0.3 * px}px sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const x of [colX(1) - 0.05, colX(63) + 0.05]) g.fillText(rail === 'red' ? '+' : '−', X(x), Z(railZ(rail, side)));
    }
  }
  const hole = (x: number, z: number) => {
    const s = 0.11 * px;
    g.fillStyle = '#bdbcb5';
    g.fillRect(X(x) - s / 2 - 1.5, Z(z) - s / 2 - 1.5, s + 3, s + 3);
    g.fillStyle = '#2a2b2e';
    g.fillRect(X(x) - s / 2, Z(z) - s / 2, s, s);
  };
  for (let col = 1; col <= COLS; col++) {
    for (const side of [-1, 1]) for (let row = 0; row < 5; row++) hole(colX(col), rowZ(row, side));
  }
  for (const col of RAIL_COLS) for (const side of [-1, 1] as Side[]) for (const rail of ['red', 'blue'] as Rail[]) hole(colX(col), railZ(rail, side));
  // Numeração das colunas e letras das linhas, como na serigrafia real.
  g.fillStyle = '#77766f';
  g.font = `600 ${0.15 * px}px sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let col = 1; col <= COLS; col++) {
    if (col !== 1 && col % 5) continue;
    g.fillText(String(col), X(colX(col)), Z(-ROW_A - 0.27));
    g.fillText(String(col), X(colX(col)), Z(ROW_A + 0.27));
  }
  const letters = 'abcdefghij';
  for (let i = 0; i < 10; i++) {
    const side = i < 5 ? -1 : 1;
    const row = i < 5 ? 4 - i : i - 5;
    for (const x of [colX(0) - 0.05, colX(64) + 0.05]) g.fillText(letters[i], X(x), Z(rowZ(row, side)));
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function buildBoard() {
  const group = new THREE.Group();
  group.name = 'BB_Board';
  const plastic = new THREE.MeshStandardMaterial({ color: '#ecebe5', roughness: 0.62, metalness: 0 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(BOARD_L, BOARD_H, BOARD_W), plastic);
  body.name = 'BB_Body';
  body.position.y = -BOARD_H / 2;
  body.receiveShadow = true;
  body.castShadow = true;
  const top = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_L, BOARD_W), new THREE.MeshStandardMaterial({ map: boardTexture(), roughness: 0.58 }));
  top.name = 'BB_Top';
  top.rotation.x = -Math.PI / 2;
  top.position.y = 0.002;
  top.receiveShadow = true;
  group.add(body, top);
  return group;
}

/* -------------------------------------------------------------- módulos */

const PART_PREFIX: Record<string, string> = {
  door: 'SERVO_PORTA',
  window: 'SERVO_JANELA',
  led: 'LED_AMARELO',
  pir: 'PIR',
  btnL: 'BOTAO_01',
  btnR: 'BOTAO_02',
  rgb: 'RGB6812',
  buzzer: 'BUZZER',
  steam: 'SENSOR_AGUA',
  dht: 'DHT11',
  fan: 'VENTOINHA',
  lcd: 'LCD1602',
  rfid: 'RFID',
  gas: 'MQ2',
  battery: 'BATERIA',
};

interface Part {
  group: THREE.Group;
  /** Conector (ou corpo, quando o cabo sai direto dele), já posicionado na bancada. */
  plug: THREE.Object3D | null;
  /** `false` para servo, motor e pilhas: o cabo sai da lateral do corpo, não de um conector. */
  connector: boolean;
  size: THREE.Vector3;
}

const v3 = () => new THREE.Vector3();
const centerOf = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o).getCenter(v3());

function thinAxis(box: THREE.Box3) {
  const s = box.getSize(v3());
  if (s.x <= s.y && s.x <= s.z) return new THREE.Vector3(1, 0, 0);
  if (s.y <= s.z) return new THREE.Vector3(0, 1, 0);
  return new THREE.Vector3(0, 0, 1);
}

/**
 * Copia as malhas de um módulo do GLB e o deita na bancada: placa na horizontal com
 * os componentes para cima (servo e motor em pé, com o eixo para cima) e o conector
 * virado para a protoboard (`toward`).
 */
function buildPart(meshes: THREE.Mesh[], prefix: string, toward: THREE.Vector3): Part {
  const holder = new THREE.Group();
  meshes.forEach((mesh) => {
    const copy = mesh.clone();
    copy.applyMatrix4(mesh.matrixWorld.clone().multiply(mesh.matrix.clone().invert()));
    copy.castShadow = true;
    copy.receiveShadow = true;
    // Geometria e material são os do GLB em cache: não descartar ao desmontar.
    copy.userData.shared = true;
    holder.add(copy);
  });
  holder.updateMatrixWorld(true);
  const find = (re: RegExp) => holder.children.find((o) => re.test(o.name)) ?? null;
  const all = new THREE.Box3().setFromObject(holder);
  const mid = all.getCenter(v3());

  let up = new THREE.Vector3(0, 1, 0);
  const servoHorn = find(/_Horn$/);
  const unit = find(/_Unit$/);
  const rotor = find(/Rotor_Blades/);
  const housing = find(/Motor_Housing/);
  const base = find(/PCB|ControlBoard|6AA_Back/);
  if (servoHorn && unit) up = centerOf(servoHorn).sub(centerOf(unit));
  else if (rotor && housing) up = centerOf(rotor).sub(centerOf(housing));
  else if (base) {
    const bb = new THREE.Box3().setFromObject(base);
    const n = thinAxis(bb);
    const others = new THREE.Box3();
    holder.children.forEach((o) => { if (o !== base) others.expandByObject(o); });
    const lean = others.isEmpty() ? 1 : Math.sign(others.getCenter(v3()).sub(bb.getCenter(v3())).dot(n)) || 1;
    up = n.multiplyScalar(lean);
  }
  // Componente que só tem a peça base, sem nada em cima (ex.: placa vazia): mantém.
  if (up.lengthSq() < 1e-10) up.set(0, 1, 0);
  up.normalize();

  const pivot = new THREE.Group();
  pivot.name = `Part_${prefix}`;
  holder.position.sub(mid);
  pivot.add(holder);
  pivot.quaternion.setFromUnitVectors(up, new THREE.Vector3(0, 1, 0));
  pivot.updateMatrixWorld(true);

  const connectorMesh = find(/_JST$|_Front_Pin$|_Pins$/);
  const plug = connectorMesh ?? unit ?? housing ?? base;
  if (plug) {
    const dir = centerOf(plug).setY(0);
    if (dir.lengthSq() > 1e-12) {
      const yaw = Math.atan2(toward.x, toward.z) - Math.atan2(dir.x, dir.z);
      pivot.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
    }
  }

  const group = new THREE.Group();
  group.add(pivot);
  group.scale.setScalar(M);
  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  // Apoia o módulo na mesa (y = −BOARD_H, a base da protoboard).
  pivot.position.y -= box.min.y / M;
  group.updateMatrixWorld(true);
  return { group, plug, connector: !!connectorMesh, size: new THREE.Box3().setFromObject(group).getSize(v3()) };
}

function servoLabel() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d')!;
  g.fillStyle = '#f3f3f0';
  g.fillRect(0, 0, 512, 256);
  g.fillStyle = '#1b1b1d';
  g.font = '700 58px sans-serif';
  g.textAlign = 'center';
  g.fillText('TowerPro', 256, 96);
  g.font = '800 84px sans-serif';
  g.fillText('SG90', 256, 190);
  g.font = '600 30px sans-serif';
  g.fillText('MICRO SERVO 9g', 256, 236);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Micro servo SG90 em escala real (cm), em pé: corpo azul translúcido, abas de
 * fixação, torre da engrenagem e braço branco num pivô (`horn`) que gira em y.
 */
function buildSg90(name: string): Part & { horn: THREE.Object3D } {
  const blue = new THREE.MeshPhysicalMaterial({ color: '#2f6fd8', roughness: 0.28, metalness: 0, transparent: true, opacity: 0.88, clearcoat: 0.6 });
  const white = new THREE.MeshStandardMaterial({ color: '#f2f2ee', roughness: 0.45 });
  const label = new THREE.MeshStandardMaterial({ map: servoLabel(), roughness: 0.5 });
  const L = 2.25;
  const H = 2.27;
  const D = 1.22;
  const pivot = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    pivot.add(mesh);
    return mesh;
  };
  const body = add(new THREE.BoxGeometry(L, H, D), blue, 0, H / 2, 0);
  body.name = `${name}_Unit`;
  add(new THREE.BoxGeometry(3.22, 0.25, D), blue, 0, 1.59, 0);
  for (const x of [-1.42, 1.42]) add(new THREE.CylinderGeometry(0.1, 0.1, 0.27, 12), new THREE.MeshStandardMaterial({ color: '#0c1a33' }), x, 1.59, 0);
  const gearX = L / 2 - 0.6;
  add(new THREE.CylinderGeometry(0.6, 0.6, 0.42, 32), blue, gearX, H + 0.21, 0);
  add(new THREE.CylinderGeometry(0.32, 0.32, 0.3, 24), blue, gearX - 0.75, H + 0.15, 0);
  add(new THREE.CylinderGeometry(0.24, 0.24, 0.32, 16), white, gearX, H + 0.58, 0);
  for (const z of [D / 2 + 0.002, -D / 2 - 0.002]) {
    const sticker = add(new THREE.PlaneGeometry(1.9, 0.95), label, 0, 0.85, z);
    if (z < 0) sticker.rotation.y = Math.PI;
  }
  const horn = new THREE.Group();
  horn.name = `${name}_Horn`;
  horn.position.set(gearX, H + 0.74, 0);
  const arm = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.16, 0.42), white);
  arm.position.x = 0.62;
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.2, 24), white);
  const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.16, 20), white);
  tip.position.x = 1.38;
  [arm, hub, tip].forEach((m) => { m.castShadow = true; horn.add(m); });
  pivot.add(horn);
  // Cabo marrom/vermelho/laranja saindo da base, do lado oposto à engrenagem.
  const cable = ['#5b3a1e', '#d0312d', '#f08a24'];
  cable.forEach((color, i) => {
    const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.7, 8), new THREE.MeshStandardMaterial({ color, roughness: 0.5 }));
    wire.rotation.z = Math.PI / 2;
    wire.position.set(-L / 2 - 0.35, 0.3, (i - 1) * 0.095);
    pivot.add(wire);
  });
  const group = new THREE.Group();
  group.add(pivot);
  group.updateMatrixWorld(true);
  return { group, plug: body, connector: false, size: new THREE.Box3().setFromObject(group).getSize(v3()), horn };
}

/** Põe a hélice do ventilador num pivô no centro do rotor, girando no eixo vertical. */
function spinRotor(part: Part) {
  const rotors: THREE.Object3D[] = [];
  part.group.traverse((o) => { if (/Rotor/.test(o.name) && (o as THREE.Mesh).isMesh) rotors.push(o); });
  if (!rotors.length) return null;
  const holder = rotors[0].parent!;
  part.group.updateMatrixWorld(true);
  const box = new THREE.Box3();
  rotors.forEach((r) => box.expandByObject(r));
  const center = holder.worldToLocal(box.getCenter(v3()));
  const spin = new THREE.Group();
  spin.name = 'Fan_Spin';
  spin.position.copy(center);
  holder.add(spin);
  holder.updateMatrixWorld(true);
  rotors.forEach((r) => spin.attach(r));
  const inv = holder.getWorldQuaternion(new THREE.Quaternion()).invert();
  spin.userData.axis = new THREE.Vector3(0, 1, 0).applyQuaternion(inv).normalize();
  spin.userData.base = spin.quaternion.clone();
  return spin;
}

/* --------------------------------------------------------------- fios */

const UP = new THREE.Vector3(0, 1, 0);

class Wiring {
  wires = new Map<string, THREE.BufferGeometry[]>();
  plugs = new Map<string, THREE.BufferGeometry[]>();
  used = new Set<string>();

  private push(map: Map<string, THREE.BufferGeometry[]>, id: string, geo: THREE.BufferGeometry) {
    const list = map.get(id) ?? [];
    list.push(geo);
    map.set(id, list);
  }

  /** Conector Dupont em pé, com a ponta no ponto `tip`. */
  dupont(id: string, tip: THREE.Vector3, along = UP) {
    const housing = new THREE.BoxGeometry(0.25, 1.4, 0.25);
    housing.translate(0, 0.7, 0);
    housing.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, along.clone().normalize()));
    housing.translate(tip.x, tip.y, tip.z);
    this.push(this.plugs, id, housing);
    return tip.clone().addScaledVector(along.clone().normalize(), 1.4);
  }

  /** Jumper macho–fêmea: sai do conector `a`, faz um arco e desce no furo `b`. */
  jumper(id: string, a: THREE.Vector3, aDir: THREE.Vector3, b: THREE.Vector3, lift?: number) {
    const start = this.dupont(id, a, aDir);
    const end = this.dupont(id, b, UP);
    const dist = start.distanceTo(end);
    const h = Math.max(start.y, end.y) + (lift ?? Math.min(3.2, 0.6 + dist * 0.22));
    const c1 = start.clone().addScaledVector(aDir.clone().normalize(), Math.min(1.6, dist * 0.3));
    c1.y = Math.max(c1.y, h);
    const c2 = end.clone();
    c2.y = h;
    const curve = new THREE.CubicBezierCurve3(start, c1, c2, end);
    this.push(this.wires, id, new THREE.TubeGeometry(curve, 40, 0.06, 8, false));
  }

  /** Furo livre mais próximo de `x` numa linha do barramento. */
  railHole(rail: Rail, side: Side, x: number) {
    const cols = [...RAIL_COLS].sort((p, q) => Math.abs(colX(p) - x) - Math.abs(colX(q) - x));
    for (const col of cols) {
      const key = `${rail}${side}:${col}`;
      if (this.used.has(key)) continue;
      this.used.add(key);
      return new THREE.Vector3(colX(col), 0, railZ(rail, side));
    }
    return new THREE.Vector3(x, 0, railZ(rail, side));
  }

  hole(col: number, row: number, side: Side) {
    this.used.add(`t${side}:${col}:${row}`);
    return new THREE.Vector3(colX(col), 0, rowZ(row, side));
  }

  meshes(): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    const plugMat = new THREE.MeshStandardMaterial({ color: '#151619', roughness: 0.55 });
    for (const [id, geos] of this.wires) {
      const mesh = new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshStandardMaterial());
      mesh.name = `Wire_${id}`;
      mesh.castShadow = true;
      out.push(mesh);
    }
    for (const [id, geos] of this.plugs) {
      const mesh = new THREE.Mesh(mergeGeometries(geos, false), plugMat);
      mesh.name = `Dupont_${id}`;
      mesh.castShadow = true;
      out.push(mesh);
    }
    return out;
  }
}

/* ------------------------------------------------------------ montagem */

/** Sinal de um módulo: rede, pino do ESP32 (lado e índice 0–14). */
type Signal = [net: string, side: Side, pin: number];

interface ModuleSpec {
  id: string;
  supply: 'v5' | 'v3';
  signals: Signal[];
}

const pinIndex = (side: Side, label: string) => (side < 0 ? ESP32_TOP_PINS : ESP32_BOTTOM_PINS).indexOf(label);

/** Metade de cima: pinos D13…D34. Metade de baixo: RX2…D23. Ordem segue os pinos para não cruzar fios. */
const TOP: ModuleSpec[] = [
  { id: 'door', supply: 'v5', signals: [['door', -1, pinIndex(-1, 'D13')]] },
  { id: 'led', supply: 'v5', signals: [['led', -1, pinIndex(-1, 'D12')]] },
  { id: 'pir', supply: 'v5', signals: [['pir', -1, pinIndex(-1, 'D14')]] },
  { id: 'btnR', supply: 'v5', signals: [['btnR', -1, pinIndex(-1, 'D27')]] },
  { id: 'rgb', supply: 'v5', signals: [['rgb', -1, pinIndex(-1, 'D26')]] },
  { id: 'buzzer', supply: 'v5', signals: [['buzzer', -1, pinIndex(-1, 'D25')]] },
  { id: 'steam', supply: 'v5', signals: [['steam', -1, pinIndex(-1, 'D34')]] },
  // LCD na fileira de cima: conector virado para a placa e o texto fica em pé para quem olha.
  { id: 'lcd', supply: 'v5', signals: [['sda', -1, -1], ['scl', -1, -1]] },
];
const BOTTOM: ModuleSpec[] = [
  { id: 'btnL', supply: 'v5', signals: [['btnL', 1, pinIndex(1, 'RX2')]] },
  { id: 'dht', supply: 'v3', signals: [['dht', 1, pinIndex(1, 'TX2')]] },
  { id: 'window', supply: 'v5', signals: [['window', 1, pinIndex(1, 'D5')]] },
  { id: 'fan', supply: 'v5', signals: [['fanB', 1, pinIndex(1, 'D18')], ['fanA', 1, pinIndex(1, 'D19')]] },
  { id: 'rfid', supply: 'v5', signals: [['sda', 1, -1], ['scl', 1, -1]] },
  { id: 'gas', supply: 'v5', signals: [['gas', 1, pinIndex(1, 'D23')]] },
];

/**
 * I²C: D21/D22 vão a duas colunas livres à direita do ESP32. Uma ponte liga as duas
 * metades da coluna; o RC522 entra na metade de baixo e o LCD na de cima.
 */
const I2C_COL = { sda: 45, scl: 48 } as const;

export function buildProtoboard(parts: THREE.Group): Protoboard {
  const root = new THREE.Group();
  root.name = 'Protoboard';
  root.add(buildBoard());

  // ESP32 DevKit sobre a canaleta, pinos nas linhas b e i.
  const pitchM = PITCH / M;
  const esp = makeEsp32Board({ pitch: pitchM, width: ESP_W });
  esp.name = 'Mod_esp32';
  esp.scale.setScalar(M);
  esp.position.set(colX(ESP_COL0 + 7), 0, 0);
  esp.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  root.add(esp);
  const espCol = (i: number) => ESP_COL0 + i;

  parts.updateMatrixWorld(true);
  const buckets = new Map<string, THREE.Mesh[]>();
  parts.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.name.includes('__')) return;
    const key = mesh.name.split('__')[0];
    buckets.set(key, [...(buckets.get(key) ?? []), mesh]);
  });

  const wiring = new Wiring();
  const placed = new Map<string, Part>();

  const horns: Record<string, THREE.Object3D> = {};
  const place = (specs: ModuleSpec[], side: Side) => {
    const built = specs.map((spec) => {
      if (spec.id === 'door' || spec.id === 'window') {
        // O servo do GLB é só um bloco; o SG90 é modelado aqui com as medidas reais.
        const servo = buildSg90(spec.id);
        horns[spec.id] = servo.horn;
        return servo;
      }
      return buildPart(buckets.get(PART_PREFIX[spec.id]) ?? [], PART_PREFIX[spec.id], new THREE.Vector3(0, 0, -side));
    });
    const total = built.reduce((sum, p) => sum + p.size.x, 0) + MODULE_GAP * (built.length - 1);
    let x = -total / 2;
    built.forEach((part, i) => {
      const spec = specs[i];
      part.group.name = `Mod_${spec.id}`;
      part.group.position.set(x + part.size.x / 2, -BOARD_H, side * (BOARD_W / 2 + 0.9 + part.size.z / 2));
      x += part.size.x + MODULE_GAP;
      root.add(part.group);
      placed.set(spec.id, part);
    });
  };
  place(TOP, -1);
  place(BOTTOM, 1);

  const battery = buildPart(buckets.get(PART_PREFIX.battery) ?? [], PART_PREFIX.battery, new THREE.Vector3(1, 0, 0));
  battery.group.name = 'Mod_battery';
  battery.group.position.set(-BOARD_L / 2 - 1.2 - battery.size.x / 2, -BOARD_H, 0);
  root.add(battery.group);
  root.updateMatrixWorld(true);

  /** Pontos de ligação no conector do módulo: G, V, S… ao longo do conector. */
  const pinsOf = (part: Part, count: number, side: Side) => {
    const box = new THREE.Box3().setFromObject(part.plug ?? part.group);
    const c = box.getCenter(v3());
    const size = box.getSize(v3());
    const alongX = size.x >= size.z;
    const span = Math.max(0.25, (alongX ? size.x : size.z) * 0.7);
    // Mantém a ordem da esquerda para a direita de quem olha a protoboard.
    return Array.from({ length: count }, (_, i) => {
      const t = count === 1 ? 0 : (i / (count - 1) - 0.5) * span;
      const p = c.clone();
      if (alongX) p.x += t;
      else p.z += t * side;
      // Conector: pinos no topo da borda voltada para a protoboard. Corpo (servo, motor):
      // o cabo sai da lateral, a meia altura.
      p.y = part.connector ? box.max.y : box.min.y + (box.max.y - box.min.y) * 0.45;
      if (alongX || !part.connector) p.z = side < 0 ? box.max.z : box.min.z;
      return p;
    });
  };

  const outward = (side: Side) => new THREE.Vector3(0, 0.55, -side * 0.85);

  for (const [specs, side] of [[TOP, -1], [BOTTOM, 1]] as const) {
    for (const spec of specs) {
      const part = placed.get(spec.id)!;
      const pins = pinsOf(part, 2 + spec.signals.length, side);
      const dir = outward(side);
      const [g, v, ...sig] = pins;
      wiring.jumper('gnd', g, dir, wiring.railHole('blue', side, g.x));
      if (spec.supply === 'v5') wiring.jumper('v5', v, dir, wiring.railHole('red', side, v.x));
      else wiring.jumper('v3', v, dir, wiring.hole(espCol(pinIndex(1, '3V3')), 4, 1));
      spec.signals.forEach(([net, s, pin], i) => {
        const target = pin >= 0
          ? wiring.hole(espCol(pin), 4, s)
          : wiring.hole(I2C_COL[net as 'sda' | 'scl'], 2, s);
        wiring.jumper(net, sig[i], dir, target);
      });
    }
  }

  // I²C: do pino do ESP32 (linha j) até as colunas compartilhadas e a ponte entre as metades.
  for (const [net, lift] of [['sda', 0.7], ['scl', 0.9]] as const) {
    const pin = pinIndex(1, net === 'sda' ? 'D21' : 'D22');
    wiring.jumper(net, wiring.hole(espCol(pin), 4, 1), UP, wiring.hole(I2C_COL[net], 0, 1), lift);
    wiring.jumper(net, wiring.hole(I2C_COL[net], 1, 1), UP, wiring.hole(I2C_COL[net], 0, -1), 0.45);
  }

  // Alimentação: VIN → +, GND → − nas duas metades; pontes entre metades; pilhas.
  wiring.jumper('v5', wiring.hole(espCol(pinIndex(-1, 'VIN')), 4, -1), UP, wiring.railHole('red', -1, colX(espCol(0))), 0.6);
  wiring.jumper('gnd', wiring.hole(espCol(pinIndex(-1, 'GND')), 4, -1), UP, wiring.railHole('blue', -1, colX(espCol(1))), 0.5);
  wiring.jumper('gnd', wiring.hole(espCol(pinIndex(1, 'GND')), 4, 1), UP, wiring.railHole('blue', 1, colX(espCol(1))), 0.5);
  wiring.jumper('v5', wiring.railHole('red', -1, colX(3)), UP, wiring.railHole('red', 1, colX(3)), 1.6);
  wiring.jumper('gnd', wiring.railHole('blue', -1, colX(61)), UP, wiring.railHole('blue', 1, colX(61)), 1.4);
  const bat = new THREE.Box3().setFromObject(battery.group);
  const batOut = new THREE.Vector3(1, 0.4, 0);
  const batY = (bat.min.y + bat.max.y) / 2;
  wiring.jumper('v5', new THREE.Vector3(bat.max.x, batY, -0.5), batOut, wiring.railHole('red', 1, colX(4)), 1.1);
  wiring.jumper('gnd', new THREE.Vector3(bat.max.x, batY, 0.5), batOut, wiring.railHole('blue', 1, colX(4)), 0.9);

  wiring.meshes().forEach((mesh) => root.add(mesh));

  const fanPart = placed.get('fan');
  const fan = fanPart ? spinRotor(fanPart) : null;
  let led: THREE.MeshStandardMaterial | null = null;
  placed.get('led')?.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !/Yellow_LED_(Lens|Chip)/.test(mesh.name)) return;
    // Material próprio: o do GLB fica no cache e é compartilhado.
    led ??= new THREE.MeshStandardMaterial({ color: '#ffe1a8', emissive: new THREE.Color('#ffb21a'), emissiveIntensity: 0, roughness: 0.25, toneMapped: false });
    mesh.material = led;
  });

  // Mesa sob a bancada: a protoboard fica apoiada nela.
  root.position.y = BOARD_H;
  root.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(root);
  const world = (p: THREE.Vector3) => p.clone().add(root.position);
  return {
    root,
    anchors: {
      esp32: world(new THREE.Vector3(esp.position.x, 0.9, 0)),
      battery: world(new THREE.Vector3(battery.group.position.x, 1.9, 0)),
      dht: placed.get('dht') ? new THREE.Box3().setFromObject(placed.get('dht')!.group).getCenter(v3()).setY(2) : v3(),
      railRed: [world(new THREE.Vector3(colX(1) - 0.6, 0.4, railZ('red', -1))), world(new THREE.Vector3(colX(1) - 0.6, 0.4, railZ('red', 1)))],
      railBlue: [world(new THREE.Vector3(colX(63) + 0.6, 0.4, railZ('blue', -1))), world(new THREE.Vector3(colX(63) + 0.6, 0.4, railZ('blue', 1)))],
      bounds,
    },
    live: { doorHorn: horns.door ?? null, windowHorn: horns.window ?? null, fan, led },
  };
}
