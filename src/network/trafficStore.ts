import { create } from 'zustand';
import { secureBaseApi, type HomeProfile } from '../auth/api';
import type {
  FirewallRule,
  Policy,
  RequestedScenario,
  TrafficAnswer,
  TrafficCatalog,
  TrafficScenario,
  TrafficSimulationDetail,
  TrafficSimulationSummary,
} from './trafficTypes';

export const MAX_RULES = 50;

export const emptyRule = (): FirewallRule => ({ action: 'block', protocol: 'any', source: null, destination: null, port: null, rate_per_s: null });

interface TrafficState {
  homes: HomeProfile[];
  homeId: string;
  catalog: TrafficCatalog | null;
  scenario: RequestedScenario;
  intensity: number;
  seed: number | null;
  rules: FirewallRule[];
  defaultPolicy: Policy;
  staticArp: boolean;
  history: TrafficSimulationSummary[];
  /** Captura aberta e a primeira captura da mesma semente, sem regras (para "antes"). */
  result: TrafficSimulationDetail | null;
  answer: TrafficAnswer | null;
  busy: string | null;
  error: string | null;

  load: () => Promise<void>;
  selectHome: (homeId: string) => Promise<void>;
  setScenario: (scenario: RequestedScenario) => void;
  setIntensity: (intensity: number) => void;
  setSeed: (seed: number | null) => void;
  setDefaultPolicy: (policy: Policy) => void;
  setStaticArp: (on: boolean) => void;
  addRule: (rule?: FirewallRule) => void;
  updateRule: (index: number, patch: Partial<FirewallRule>) => void;
  removeRule: (index: number) => void;
  moveRule: (index: number, delta: -1 | 1) => void;
  /** Nova captura com o cenário, a intensidade e a semente escolhidos (semente vazia = sorteada). */
  capture: () => Promise<void>;
  /** "Aplicar e capturar de novo": mesma semente, cenário e intensidade da captura aberta, com as regras atuais. */
  recapture: () => Promise<void>;
  open: (simulationId: string) => Promise<void>;
  submitAnswer: (attack: TrafficScenario, attackerIp: string) => Promise<void>;
  /** Exclui a captura do histórico; se for a aberta, fecha a tela de resultado. */
  remove: (simulationId: string) => Promise<void>;
  dismiss: () => void;
}

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/** Mesma investigação = mesma semente, cenário pedido e intensidade (o ataque é igual). */
const sameCapture = (a: TrafficSimulationSummary | null, b: TrafficSimulationSummary) =>
  !!a && a.seed === b.seed && a.scenario === b.scenario && a.intensity === b.intensity;

export const useTraffic = create<TrafficState>((set, get) => {
  async function task(label: string, fallback: string, fn: () => Promise<void>): Promise<void> {
    set({ busy: label, error: null });
    try {
      await fn();
    } catch (error) {
      set({ error: message(error, fallback) });
    } finally {
      set({ busy: null });
    }
  }

  const show = (result: TrafficSimulationDetail) => {
    const keep = sameCapture(get().result, result);
    set((state) => ({
      result,
      answer: keep ? state.answer : null,
      history: [result, ...state.history.filter((item) => item.id !== result.id)].slice(0, 20),
    }));
  };

  async function run(params: { scenario: RequestedScenario; intensity: number; seed: number | null }) {
    const { homeId, rules, defaultPolicy, staticArp } = get();
    const result = await secureBaseApi.runTrafficSimulation(homeId, {
      ...params,
      rules,
      default_policy: defaultPolicy,
      static_arp: staticArp,
    });
    if (get().homeId === homeId) show(result);
  }

  return {
    homes: [],
    homeId: '',
    catalog: null,
    scenario: 'mystery',
    intensity: 0.7,
    seed: null,
    rules: [],
    defaultPolicy: 'allow',
    staticArp: false,
    history: [],
    result: null,
    answer: null,
    busy: null,
    error: null,

    load: () => task('Carregando…', 'Não foi possível carregar as residências.', async () => {
      const homes = await secureBaseApi.listHomes();
      set({ homes });
      const current = homes.find((home) => home.id === get().homeId) ?? homes[0];
      if (current) await get().selectHome(current.id);
    }),

    selectHome: (homeId) => task('Carregando…', 'Não foi possível abrir a residência.', async () => {
      set({ homeId, result: null, answer: null, history: [] });
      const [catalog, history] = await Promise.all([
        secureBaseApi.getTrafficCatalog(homeId),
        secureBaseApi.listTrafficSimulations(homeId),
      ]);
      if (get().homeId === homeId) set({ catalog, history });
    }),

    setScenario: (scenario) => set({ scenario }),
    setIntensity: (intensity) => set({ intensity }),
    setSeed: (seed) => set({ seed }),
    setDefaultPolicy: (defaultPolicy) => set({ defaultPolicy }),
    setStaticArp: (staticArp) => set({ staticArp }),
    addRule: (rule) => set((state) => (state.rules.length >= MAX_RULES ? state : { rules: [...state.rules, rule ?? emptyRule()] })),
    updateRule: (index, patch) => set((state) => ({
      rules: state.rules.map((rule, i) => {
        if (i !== index) return rule;
        const next = { ...rule, ...patch };
        if (next.action !== 'limit') next.rate_per_s = null;
        else if (next.rate_per_s === null) next.rate_per_s = 20;
        if (next.protocol === 'any') next.port = null;
        return next;
      }),
    })),
    removeRule: (index) => set((state) => ({ rules: state.rules.filter((_, i) => i !== index) })),
    moveRule: (index, delta) => set((state) => {
      const target = index + delta;
      if (target < 0 || target >= state.rules.length) return state;
      const rules = [...state.rules];
      [rules[index], rules[target]] = [rules[target], rules[index]];
      return { rules };
    }),

    capture: () => task('Capturando…', 'Não foi possível gerar a captura.', async () => {
      const { scenario, intensity, seed } = get();
      await run({ scenario, intensity, seed });
    }),

    recapture: () => task('Aplicando regras…', 'Não foi possível capturar de novo.', async () => {
      const { result } = get();
      if (!result) return;
      await run({ scenario: result.scenario, intensity: result.intensity, seed: result.seed });
    }),

    open: (simulationId) => task('Abrindo…', 'Não foi possível abrir a captura.', async () => {
      const { homeId } = get();
      const result = await secureBaseApi.getTrafficSimulation(homeId, simulationId);
      if (get().homeId !== homeId) return;
      show(result);
      set({ rules: result.rules, defaultPolicy: result.default_policy, staticArp: result.static_arp });
    }),

    submitAnswer: (attack, attackerIp) => task('Conferindo…', 'Não foi possível conferir a resposta.', async () => {
      const { homeId, result } = get();
      if (!result) return;
      const answer = await secureBaseApi.checkTrafficAnswer(homeId, result.id, attack, attackerIp);
      if (get().result?.id === result.id) set({ answer });
    }),

    remove: (simulationId) => task('Excluindo…', 'Não foi possível excluir a captura.', async () => {
      const { homeId } = get();
      await secureBaseApi.deleteTrafficSimulation(homeId, simulationId);
      if (get().homeId !== homeId) return;
      set((state) => ({
        history: state.history.filter((item) => item.id !== simulationId),
        ...(state.result?.id === simulationId ? { result: null, answer: null } : {}),
      }));
    }),

    dismiss: () => set({ error: null }),
  };
});
