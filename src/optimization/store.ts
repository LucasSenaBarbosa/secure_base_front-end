import { create } from 'zustand';
import { ApiError, secureBaseApi, type HomeProfile } from '../auth/api';
import { bestSolution, missingInputs, moveSensor, placementError, placeSensor, removeSensor, type EditTool } from './pareto';
import type {
  Comparison,
  Evaluation,
  HomeLayout,
  LayoutDocument,
  ManualConfiguration,
  OptimizationRunRequest,
  RunDetail,
  RunSummary,
  SensorPlacement,
  SolutionDetail,
} from './types';

export type Tool = EditTool;

/** Etapa do botão "Calcular e posicionar sensores". */
export type AutoStep = 'saving' | 'running' | 'placing';

const UNDO_LIMIT = 30;
const CONFLICT_MESSAGE = 'O layout foi alterado em outra sessão (versão diferente). Clique em "Descartar" para carregar a versão atual e refaça suas alterações.';

interface OptimizationState {
  homes: HomeProfile[];
  homeId: string;
  doc: LayoutDocument | null;
  draft: HomeLayout | null;
  dirty: boolean;
  manual: SensorPlacement[];
  manualEval: Evaluation | null;
  manualEvalError: string | null;
  tool: Tool;
  sensorType: string | null;
  moving: string | null;
  params: OptimizationRunRequest;
  runs: RunSummary[];
  run: RunDetail | null;
  /** `null` = configuração manual em exibição; caso contrário, solução calculada. */
  solutionId: string | null;
  solution: SolutionDetail | null;
  comparison: Comparison | null;
  configs: ManualConfiguration[];
  busy: string | null;
  error: string | null;
  notice: string | null;
  /** Etapa em andamento do cálculo automático; `null` quando parado. */
  autoStep: AutoStep | null;
  /** Solução aplicada pelo cálculo automático (para o resumo em linguagem simples). */
  autoSolutionId: string | null;
  /** Configurações manuais anteriores, para "Desfazer". */
  undoStack: SensorPlacement[][];

  loadHomes: () => Promise<void>;
  selectHome: (homeId: string) => Promise<void>;
  editDraft: (change: (layout: HomeLayout) => HomeLayout) => void;
  discardDraft: () => void;
  /** Devolve `true` quando o layout foi salvo. */
  saveLayout: () => Promise<boolean>;
  setTool: (tool: Tool) => void;
  setSensorType: (id: string) => void;
  clickCandidate: (candidateId: string) => void;
  clearManual: () => void;
  /** Volta a configuração manual ao estado anterior à última edição. */
  undoManual: () => void;
  /** Cancela a seleção em andamento (ex.: sensor escolhido para mover). */
  cancelAction: () => void;
  evaluateManual: () => Promise<void>;
  setParams: (params: Partial<OptimizationRunRequest>) => void;
  /** Devolve `true` quando a execução terminou e está aberta em `run`. */
  runOptimization: () => Promise<boolean>;
  /** Um clique: valida, salva se preciso, executa o NSGA-II e aplica a opção "Equilibrada". */
  autoPlace: () => Promise<boolean>;
  openRun: (runId: string) => Promise<void>;
  /** Exclui a execução e suas soluções; se for a aberta, fecha o resultado e a fronteira. */
  deleteRun: (runId: string) => Promise<void>;
  showSolution: (solutionId: string) => Promise<void>;
  showManual: () => void;
  compare: () => Promise<void>;
  copySolutionToManual: () => void;
  /** Carrega uma solução da execução aberta como configuração manual (botão "Aplicar melhor opção"). */
  applySolution: (solutionId: string, reason: string) => void;
  saveConfig: (name: string) => Promise<void>;
  loadConfig: (config: ManualConfiguration) => void;
  deleteConfig: (id: string) => Promise<void>;
  dismiss: () => void;
}

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export const useOptimization = create<OptimizationState>((set, get) => {
  async function task<T>(label: string, fallback: string, fn: () => Promise<T>, onConflict?: string): Promise<T | undefined> {
    set({ busy: label, error: null, notice: null });
    try {
      return await fn();
    } catch (error) {
      const conflict = onConflict && error instanceof ApiError && error.status === 409;
      set({ error: conflict ? onConflict : message(error, fallback) });
      return undefined;
    } finally {
      set({ busy: null });
    }
  }

  const changeManual = (manual: SensorPlacement[], undoable = false) => {
    const undoStack = undoable ? [...get().undoStack, get().manual].slice(-UNDO_LIMIT) : get().undoStack;
    set({ manual, manualEval: null, comparison: null, solutionId: null, solution: null, undoStack });
    void get().evaluateManual();
    void get().compare();
  };

  return {
    homes: [],
    homeId: '',
    doc: null,
    draft: null,
    dirty: false,
    manual: [],
    manualEval: null,
    manualEvalError: null,
    tool: 'place',
    sensorType: null,
    moving: null,
    params: { population_size: 60, generations: 100, seed: null },
    runs: [],
    run: null,
    solutionId: null,
    solution: null,
    comparison: null,
    configs: [],
    busy: null,
    error: null,
    notice: null,
    autoStep: null,
    autoSolutionId: null,
    undoStack: [],

    loadHomes: async () => {
      const homes = await task('homes', 'Não foi possível carregar as residências.', () => secureBaseApi.listHomes());
      if (!homes) return;
      set({ homes });
      const current = get().homeId;
      const next = homes.some((h) => h.id === current) ? current : homes[0]?.id;
      if (next) await get().selectHome(next);
    },

    selectHome: async (homeId) => {
      set({
        homeId, doc: null, draft: null, dirty: false, manual: [], manualEval: null, manualEvalError: null,
        runs: [], run: null, solutionId: null, solution: null, comparison: null, configs: [], moving: null,
        autoSolutionId: null, undoStack: [],
      });
      await task('load', 'Não foi possível carregar o laboratório.', async () => {
        const [doc, runs, configs] = await Promise.all([
          secureBaseApi.getLayout(homeId),
          secureBaseApi.listOptimizationRuns(homeId),
          secureBaseApi.listManualConfigurations(homeId),
        ]);
        if (get().homeId !== homeId) return;
        set({ doc, draft: doc.layout, runs, configs, sensorType: doc.layout.sensor_types[0]?.id ?? null });
      });
    },

    editDraft: (change) => {
      const draft = get().draft;
      if (draft) set({ draft: change(draft), dirty: true, manualEval: null });
    },

    discardDraft: () => {
      const doc = get().doc;
      if (doc) set({ draft: doc.layout, dirty: false });
      void get().evaluateManual();
    },

    saveLayout: async () => {
      const { homeId, doc, draft } = get();
      if (!doc || !draft) return false;
      const saved = await task('save', 'Não foi possível salvar o layout.', () => secureBaseApi.saveLayout(homeId, doc.version, draft), CONFLICT_MESSAGE);
      if (!saved) return false;
      const valid = new Set(saved.layout.candidate_points.map((c) => c.id));
      set({
        doc: saved,
        draft: saved.layout,
        dirty: false,
        manual: get().manual.filter((s) => valid.has(s.candidate_id)),
        notice: `Layout salvo (versão ${saved.version}).`,
      });
      void get().evaluateManual();
      return true;
    },

    setTool: (tool) => set({ tool, moving: null }),
    setSensorType: (sensorType) => set({ sensorType, tool: 'place', moving: null }),

    clickCandidate: (candidateId) => {
      const { tool, sensorType, manual, draft, moving, solutionId } = get();
      if (!draft) return;
      if (solutionId) {
        set({ error: 'Você está vendo uma solução calculada. Volte para a configuração manual para editar.' });
        return;
      }
      const occupied = manual.find((s) => s.candidate_id === candidateId);
      if (tool === 'remove') {
        if (occupied) changeManual(removeSensor(manual, candidateId), true);
        return;
      }
      if (tool === 'move') {
        if (!moving) {
          if (occupied) set({ moving: candidateId, error: null });
          return;
        }
        const source = manual.find((s) => s.candidate_id === moving);
        set({ moving: null });
        if (!source || candidateId === moving) return;
        const error = placementError(draft, removeSensor(manual, moving), { ...source, candidate_id: candidateId });
        if (error) set({ error });
        else changeManual(moveSensor(manual, moving, candidateId), true);
        return;
      }
      if (!sensorType) return;
      const next = { candidate_id: candidateId, sensor_type_id: sensorType };
      const error = placementError(draft, removeSensor(manual, candidateId), next);
      if (error) set({ error });
      else changeManual(placeSensor(manual, next), true);
    },

    clearManual: () => changeManual([], true),

    undoManual: () => {
      const stack = get().undoStack;
      if (!stack.length) return;
      set({ undoStack: stack.slice(0, -1), moving: null });
      changeManual(stack[stack.length - 1]);
    },

    cancelAction: () => set({ moving: null }),

    evaluateManual: async () => {
      const { homeId, doc, dirty, manual } = get();
      if (!doc || doc.source !== 'saved' || dirty) {
        set({ manualEval: null, manualEvalError: 'Salve o layout para calcular as métricas.' });
        return;
      }
      try {
        const result = await secureBaseApi.evaluateConfiguration(homeId, manual);
        if (get().manual === manual) set({ manualEval: result, manualEvalError: null });
      } catch (error) {
        if (get().manual === manual) set({ manualEval: null, manualEvalError: message(error, 'Não foi possível avaliar.') });
      }
    },

    setParams: (params) => set({ params: { ...get().params, ...params } }),

    runOptimization: async () => {
      const { homeId, params } = get();
      const run = await task('run', 'Não foi possível executar a otimização.', () => secureBaseApi.runOptimization(homeId, params));
      if (!run) return false;
      const { id, home_id, created_at, created_by, layout_version, algorithm, library, population_size,
        generations, seed, evaluations, duration_ms, status, solution_count } = run;
      set({
        run,
        runs: [{ id, home_id, created_at, created_by, layout_version, algorithm, library, population_size,
          generations, seed, evaluations, duration_ms, status, solution_count }, ...get().runs],
        solutionId: null,
        solution: null,
        comparison: null,
        notice: `${solution_count} alternativa(s) não dominada(s) em ${(duration_ms / 1000).toFixed(1)} s.`,
      });
      void get().compare();
      return true;
    },

    autoPlace: async () => {
      const { draft, doc, autoStep } = get();
      if (!draft || !doc || autoStep) return false;
      const missing = missingInputs(draft);
      if (missing.length) {
        set({ error: `Preencha antes de calcular: ${missing.join(', ')}.` });
        return false;
      }
      try {
        if (get().dirty || doc.source !== 'saved') {
          set({ autoStep: 'saving' });
          if (!(await get().saveLayout())) return false;
        }
        set({ autoStep: 'running' });
        if (!(await get().runOptimization())) return false;
        set({ autoStep: 'placing' });
        const run = get().run;
        const best = run ? bestSolution(run.solutions, 'balanced', { minCoverage: 0, maxCost: null }, run.layout.coverage_threshold) : null;
        if (!run || !best) {
          set({ error: 'Nenhuma combinação cabe no orçamento e no estoque. Aumente o orçamento ou o estoque e tente de novo.' });
          return false;
        }
        get().applySolution(best.id, 'equilibrada');
        set({ autoSolutionId: best.id });
        return true;
      } finally {
        set({ autoStep: null });
      }
    },

    openRun: async (runId) => {
      const run = await task('open', 'Não foi possível abrir a otimização.', () => secureBaseApi.getOptimizationRun(get().homeId, runId));
      if (!run) return;
      set({ run, solutionId: null, solution: null, comparison: null });
      void get().compare();
    },

    deleteRun: async (runId) => {
      const { homeId } = get();
      const ok = await task('delete-run', 'Não foi possível excluir a otimização.', async () => {
        await secureBaseApi.deleteOptimizationRun(homeId, runId);
        return true;
      });
      if (!ok || get().homeId !== homeId) return;
      const closing = get().run?.id === runId;
      set({
        runs: get().runs.filter((r) => r.id !== runId),
        notice: 'Otimização excluída do histórico.',
        ...(closing ? { run: null, solutionId: null, solution: null, comparison: null, autoSolutionId: null } : {}),
      });
    },

    showSolution: async (solutionId) => {
      const { run, homeId } = get();
      if (!run) return;
      set({ solutionId, solution: null, moving: null });
      const solution = await task('solution', 'Não foi possível carregar a solução.', () => secureBaseApi.getSolution(homeId, run.id, solutionId));
      if (solution && get().solutionId === solutionId) set({ solution });
    },

    showManual: () => set({ solutionId: null, solution: null }),

    compare: async () => {
      const { run, homeId, manual } = get();
      if (!run) return;
      try {
        const comparison = await secureBaseApi.compareWithRun(homeId, run.id, manual);
        if (get().run?.id === run.id && get().manual === manual) set({ comparison });
      } catch (error) {
        set({ comparison: null, error: message(error, 'Não foi possível comparar.') });
      }
    },

    copySolutionToManual: () => {
      const { solution, run, doc } = get();
      if (!solution || !run) return;
      if (doc && run.layout_version !== doc.version) {
        set({ error: 'A solução foi calculada com outra versão do layout; copie apenas após uma nova otimização.' });
        return;
      }
      set({ notice: `Solução #${solution.index + 1} copiada como configuração manual editável.` });
      changeManual(solution.sensors.map((s) => ({ ...s })), true);
    },

    applySolution: (solutionId, reason) => {
      const { run, doc } = get();
      const chosen = run?.solutions.find((x) => x.id === solutionId);
      if (!run || !chosen) return;
      if (doc && run.layout_version !== doc.version) {
        set({ error: 'Esta execução usou outra versão do layout; execute a otimização de novo antes de aplicar.' });
        return;
      }
      set({ notice: `Solução #${chosen.index + 1} aplicada · critério ${reason}. Salve-a em Resultado para guardar.`, autoSolutionId: null });
      changeManual(chosen.sensors.map((s) => ({ ...s })), true);
    },

    saveConfig: async (name) => {
      const { homeId, manual } = get();
      const config = await task('config', 'Não foi possível salvar a configuração.', () => secureBaseApi.saveManualConfiguration(homeId, name, manual));
      if (config) set({ configs: [config, ...get().configs], notice: `Configuração “${config.name}” salva.` });
    },

    loadConfig: (config) => {
      set({ notice: `Configuração “${config.name}” carregada.` });
      changeManual(config.sensors.map((s) => ({ ...s })), true);
    },

    deleteConfig: async (id) => {
      const ok = await task('config', 'Não foi possível remover a configuração.', async () => {
        await secureBaseApi.deleteManualConfiguration(get().homeId, id);
        return true;
      });
      if (ok) set({ configs: get().configs.filter((c) => c.id !== id) });
    },

    dismiss: () => set({ error: null, notice: null }),
  };
});
