import type { CandidatePoint, CriticalPoint, HomeLayout, Metrics, Room, SensorPlacement, SensorType, Solution } from './types';

const EPS = 1e-9;

/** `a` domina `b`: não é pior em nenhum objetivo e é estritamente melhor em ao menos um. */
export function dominates(a: Metrics, b: Metrics): boolean {
  const notWorse = a.coverage >= b.coverage - EPS && a.cost <= b.cost + EPS && a.vulnerability <= b.vulnerability + EPS;
  const better = a.coverage > b.coverage + EPS || a.cost < b.cost - EPS || a.vulnerability < b.vulnerability - EPS;
  return notWorse && better;
}

/**
 * Critérios para ordenar a fronteira. "Equilibrada" é o padrão do botão "Aplicar melhor opção":
 * primeiro as soluções que atingem o limiar de cobertura do layout, depois menor custo e menor
 * vulnerabilidade; sem nenhuma no limiar, vence a de maior cobertura.
 */
export type Criterion = 'balanced' | 'cost' | 'coverage' | 'vulnerability';

export const CRITERIA: { id: Criterion; label: string }[] = [
  { id: 'balanced', label: 'Equilibrada (limiar + menor custo)' },
  { id: 'cost', label: 'Menor custo' },
  { id: 'coverage', label: 'Maior cobertura' },
  { id: 'vulnerability', label: 'Menor vulnerabilidade' },
];

export interface SolutionFilter {
  minCoverage: number;
  maxCost: number | null;
}

export function filterSolutions(solutions: Solution[], filter: SolutionFilter): Solution[] {
  return solutions.filter((s) => (
    s.metrics.coverage >= filter.minCoverage - EPS
    && (filter.maxCost === null || s.metrics.cost <= filter.maxCost + EPS)
  ));
}

export function sortSolutions(solutions: Solution[], criterion: Criterion, coverageThreshold = 0): Solution[] {
  const key = (m: Metrics): number[] => {
    if (criterion === 'balanced') {
      const meets = m.coverage >= coverageThreshold - EPS;
      return meets ? [0, m.cost, m.vulnerability, -m.coverage] : [1, -m.coverage, m.cost, m.vulnerability];
    }
    if (criterion === 'cost') return [m.cost, -m.coverage, m.vulnerability];
    if (criterion === 'coverage') return [-m.coverage, m.vulnerability, m.cost];
    return [m.vulnerability, m.cost, -m.coverage];
  };
  return [...solutions].sort((a, b) => {
    const ka = key(a.metrics);
    const kb = key(b.metrics);
    for (let i = 0; i < ka.length; i += 1) {
      if (Math.abs(ka[i] - kb[i]) > EPS) return ka[i] - kb[i];
    }
    return a.index - b.index;
  });
}

/** A primeira solução pelo critério, respeitando os filtros; `null` se nenhuma passa. */
export function bestSolution(solutions: Solution[], criterion: Criterion, filter: SolutionFilter, coverageThreshold: number): Solution | null {
  return sortSolutions(filterSolutions(solutions, filter), criterion, coverageThreshold)[0] ?? null;
}

/** Valida localmente uma colocação antes de enviá-la — a API valida de novo. */
export function placementError(layout: HomeLayout, sensors: SensorPlacement[], next: SensorPlacement): string | null {
  const candidate = layout.candidate_points.find((c) => c.id === next.candidate_id);
  if (!candidate) return 'Ponto candidato inexistente.';
  if (!candidate.allowed_sensor_type_ids.includes(next.sensor_type_id)) {
    const type = layout.sensor_types.find((t) => t.id === next.sensor_type_id);
    return `${type?.name ?? next.sensor_type_id} não pode ser instalado em ${candidate.name}.`;
  }
  if (sensors.some((s) => s.candidate_id === next.candidate_id)) return `${candidate.name} já tem um sensor.`;
  return null;
}

export type EditTool = 'place' | 'move' | 'remove';

/**
 * Se um clique no candidato faz algo com a ferramenta atual — a cena esmaece os demais.
 * Posicionar: o tipo escolhido é permitido ali. Remover: há sensor. Mover: primeiro um
 * ponto com sensor; depois, um destino livre que aceite o tipo do sensor em movimento.
 */
export function isCandidateActionable(
  layout: HomeLayout,
  sensors: SensorPlacement[],
  candidateId: string,
  tool: EditTool,
  activeType: string | null,
  moving: string | null,
): boolean {
  const candidate = layout.candidate_points.find((c) => c.id === candidateId);
  if (!candidate) return false;
  const occupied = sensors.some((s) => s.candidate_id === candidateId);
  if (tool === 'remove') return occupied;
  if (tool === 'move') {
    if (!moving) return occupied;
    if (candidateId === moving) return true;
    const source = sensors.find((s) => s.candidate_id === moving);
    return !occupied && !!source && candidate.allowed_sensor_type_ids.includes(source.sensor_type_id);
  }
  return !!activeType && candidate.allowed_sensor_type_ids.includes(activeType);
}

export function placeSensor(sensors: SensorPlacement[], next: SensorPlacement): SensorPlacement[] {
  return [...sensors.filter((s) => s.candidate_id !== next.candidate_id), next];
}

export function moveSensor(sensors: SensorPlacement[], from: string, to: string): SensorPlacement[] {
  return sensors.map((s) => (s.candidate_id === from ? { ...s, candidate_id: to } : s));
}

export function removeSensor(sensors: SensorPlacement[], candidateId: string): SensorPlacement[] {
  return sensors.filter((s) => s.candidate_id !== candidateId);
}

/** Campo vazio que a API exige; `key` identifica o campo na tela para o atalho "ir até ele". */
export interface MissingField {
  key: string;
  label: string;
}

/** Campos que a API exige antes de avaliar ou otimizar (espelha `missing_inputs`). */
export function missingFields(layout: HomeLayout): MissingField[] {
  const missing: MissingField[] = [];
  if (layout.budget === null) missing.push({ key: 'budget', label: 'Orçamento' });
  const used = new Set(layout.candidate_points.flatMap((c) => c.allowed_sensor_type_ids));
  for (const type of layout.sensor_types) {
    if (!used.has(type.id)) continue;
    if (type.unit_cost === null) missing.push({ key: `unit_cost:${type.id}`, label: `Custo unitário — ${type.name}` });
    if (type.installation_cost === null) missing.push({ key: `installation_cost:${type.id}`, label: `Custo de instalação — ${type.name}` });
  }
  return missing;
}

export function missingInputs(layout: HomeLayout): string[] {
  return missingFields(layout).map((field) => field.label);
}

/**
 * Se um sensor do tipo no candidato consegue detectar o ponto: mesma regra de
 * `detection_probability` da API (ambiente igual ou visível, distância 3D até o
 * alcance e dentro da abertura horizontal).
 */
export function canDetect(type: SensorType, candidate: CandidatePoint, point: CriticalPoint, rooms: Map<string, Room>): boolean {
  const room = rooms.get(candidate.room_id);
  if (!room) return false;
  if (point.room_id !== candidate.room_id && !room.visible_room_ids.includes(point.room_id)) return false;
  const [dx, dy, dz] = [0, 1, 2].map((i) => point.position[i] - candidate.position[i]);
  if (Math.hypot(dx, dy, dz) > type.range + EPS) return false;
  if (type.field_of_view_deg >= 360) return true;
  const heading = candidate.direction
    ? [candidate.direction[0], candidate.direction[2]]
    : [(room.min_xz[0] + room.max_xz[0]) / 2 - candidate.position[0], (room.min_xz[1] + room.max_xz[1]) / 2 - candidate.position[2]];
  const headingLen = Math.hypot(heading[0], heading[1]);
  const flat = Math.hypot(dx, dz);
  if (headingLen < EPS || flat < EPS) return true;
  const cos = (dx * heading[0] + dz * heading[1]) / (flat * headingLen);
  const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
  return angle <= type.field_of_view_deg / 2 + EPS;
}

/**
 * O que o layout impede de antemão: pontos vigiados que nenhum sensor alcança
 * (de nenhum ponto de instalação) e tipos que não alcançam ponto algum. Sem isso
 * o NSGA-II "não melhora" e a tela não diz por quê.
 */
export function reachability(layout: HomeLayout): { unreachable: CriticalPoint[]; idleTypes: SensorType[] } {
  const rooms = new Map(layout.rooms.map((r) => [r.id, r]));
  const types = new Map(layout.sensor_types.map((t) => [t.id, t]));
  const reached = new Set<string>();
  const useful = new Set<string>();
  for (const candidate of layout.candidate_points) {
    for (const typeId of candidate.allowed_sensor_type_ids) {
      const type = types.get(typeId);
      if (!type) continue;
      for (const point of layout.critical_points) {
        if (!canDetect(type, candidate, point, rooms)) continue;
        reached.add(point.id);
        useful.add(type.id);
      }
    }
  }
  const offered = new Set(layout.candidate_points.flatMap((c) => c.allowed_sensor_type_ids));
  return {
    unreachable: layout.critical_points.filter((p) => !reached.has(p.id)),
    idleTypes: layout.sensor_types.filter((t) => offered.has(t.id) && !useful.has(t.id)),
  };
}

/** `id` do elemento de um campo do formulário, a partir da chave de `missingFields`. */
export const fieldDomId = (key: string) => `opt-field-${key.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

/** Custos distintos da fronteira, em ordem crescente: os degraus do controle "Quanto quer gastar?". */
export function costSteps(solutions: Solution[]): number[] {
  const steps: number[] = [];
  for (const cost of solutions.map((s) => s.metrics.cost).sort((a, b) => a - b)) {
    if (!steps.length || cost - steps[steps.length - 1] > EPS) steps.push(cost);
  }
  return steps;
}

/** Melhor opção que cabe no valor informado, pelo critério "Equilibrada"; `null` se nenhuma cabe. */
export function bestWithinCost(solutions: Solution[], maxCost: number | null, coverageThreshold: number): Solution | null {
  return bestSolution(solutions, 'balanced', { minCoverage: 0, maxCost }, coverageThreshold);
}

export const pct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')}%`;
export const money = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const brl = (v: number) => `R$ ${money(v)}`;

/** Resumo em linguagem simples, ex.: "3× Sensor de movimento PIR · R$ 35,70 · 89% dos pontos vigiados". */
export function solutionSummary(metrics: Metrics, sensorTypes: { id: string; name: string }[]): string {
  const parts = sensorTypes
    .filter((type) => (metrics.sensors_by_type[type.id] ?? 0) > 0)
    .map((type) => `${metrics.sensors_by_type[type.id]}× ${type.name}`);
  const unknown = Object.entries(metrics.sensors_by_type)
    .filter(([id, n]) => n > 0 && !sensorTypes.some((type) => type.id === id))
    .map(([id, n]) => `${n}× ${id}`);
  const sensors = [...parts, ...unknown].join(' + ') || 'Nenhum sensor';
  return `${sensors} · ${brl(metrics.cost)} · ${Math.round(metrics.coverage * 100)}% dos pontos vigiados`;
}
export const signed = (v: number, fmt: (n: number) => string) => (Math.abs(v) < EPS ? '=' : `${v > 0 ? '+' : '−'}${fmt(Math.abs(v))}`);
