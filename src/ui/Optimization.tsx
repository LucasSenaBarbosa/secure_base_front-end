import { echarts, type ECharts } from './echarts';
import { Calculator, Hand, Info, Move, Play, Plus, RotateCcw, Save, Sparkles, Trash2, Undo2, Wand2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DockToggle, useDockMin } from './DockToggle';
import {
  CRITERIA,
  bestWithinCost,
  brl,
  costSteps,
  fieldDomId,
  filterSolutions,
  missingFields,
  money,
  pct,
  reachability,
  signed,
  solutionSummary,
  sortSolutions,
  type Criterion,
} from '../optimization/pareto';
import { useOptimization, type AutoStep, type Tool } from '../optimization/store';
import type { HomeLayout, Metrics, Solution } from '../optimization/types';
import { OptimizationScene, typeColor } from '../three/OptimizationScene';

type Tab = 'casa' | 'sensores' | 'resultado';

const TABS: [Tab, string][] = [['casa', '1 · Casa'], ['sensores', '2 · Sensores e preços'], ['resultado', '3 · Resultado']];

const AUTO_LABEL: Record<AutoStep, string> = {
  saving: 'Salvando o layout…',
  running: 'Calculando a melhor posição…',
  placing: 'Posicionando os sensores…',
};

/** Explicações curtas dos termos técnicos, exibidas na dica (ícone ⓘ). */
const HINT = {
  coverage: 'Parte dos pontos importantes (portas, janelas) com chance de detecção acima do limiar.',
  cost: 'Preço dos sensores mais a instalação.',
  risk: 'Chance média de uma invasão passar despercebida, pesando mais os pontos importantes. Quanto menor, melhor.',
  threshold: 'Chance mínima de detecção para um ponto contar como vigiado. 0,8 = 80%.',
  pareto: 'As melhores combinações encontradas: nenhuma é mais barata e mais segura ao mesmo tempo que outra.',
  reliability: 'Fração de vezes que o sensor percebe uma invasão (0 a 1). Meça em bancada: detecções ÷ tentativas.',
  range: 'Distância máxima de detecção, nas unidades da maquete 3D.',
  fov: 'Ângulo de visão do sensor. 360° enxerga em volta toda.',
  stock: 'Quantos sensores deste tipo você tem ou aceita comprar.',
  budget: 'O máximo que você quer gastar com sensores e instalação.',
  install: 'Custo de instalar cada sensor (mão de obra, fios). Use 0 se você mesmo instala.',
  population: 'Quantas combinações o algoritmo avalia a cada rodada.',
  generations: 'Quantas rodadas de evolução o algoritmo faz.',
  seed: 'Número que fixa os sorteios. A mesma semente repete o resultado; vazio = aleatória.',
  critical: 'Lugares que precisam de vigilância, como portas e janelas. A importância (1 a 5) pesa no risco.',
  candidate: 'Lugares onde um sensor pode ser instalado (◆ na maquete).',
};

const TOOLS: { id: Tool; icon: typeof Plus; label: string; tip: string }[] = [
  { id: 'place', icon: Plus, label: 'Posicionar', tip: 'Coloca o sensor escolhido em um ponto ◆' },
  { id: 'move', icon: Move, label: 'Mover', tip: 'Clique em um sensor e depois no ponto de destino' },
  { id: 'remove', icon: Trash2, label: 'Remover', tip: 'Clique em um sensor para tirá-lo' },
];

const slug = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'item';

function uniqueId(base: string, taken: string[]): string {
  let id = slug(base);
  for (let n = 2; taken.includes(id); n += 1) id = `${slug(base)}-${n}`;
  return id;
}

/** Rótulo com dica: o texto aparece ao passar o mouse ou focar com o teclado. */
function Term({ label, hint }: { label: string; hint: string }) {
  return (
    <span className="opt-term">
      {label}
      <span className="opt-info" tabIndex={0} role="note" aria-label={hint} data-tip={hint}><Info size={11} aria-hidden /></span>
    </span>
  );
}

function NumberField({ label, value, onChange, step = 0.01, min, max, nullable = false, hint, id, missing = false }: {
  label: string; value: number | null; onChange: (v: number | null) => void; step?: number; min?: number; max?: number;
  nullable?: boolean; hint?: string; id?: string; missing?: boolean;
}) {
  return (
    <label className={missing ? 'opt-field missing' : 'opt-field'}>
      <span>{hint ? <Term label={label} hint={hint} /> : label}</span>
      <input
        id={id}
        type="number"
        step={step}
        min={min}
        max={max}
        value={value ?? ''}
        placeholder={nullable ? 'informe' : undefined}
        aria-invalid={missing || undefined}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === '') onChange(nullable ? null : 0);
          else if (Number.isFinite(Number(raw))) onChange(Number(raw));
        }}
      />
    </label>
  );
}

function MetricsRow({ metrics, compact = false }: { metrics: Metrics; compact?: boolean }) {
  return (
    <div className={compact ? 'opt-metrics compact' : 'opt-metrics'}>
      <div><small><Term label="Vigiados" hint={HINT.coverage} /></small><b>{pct(metrics.coverage)}</b></div>
      <div><small><Term label="Custo" hint={HINT.cost} /></small><b>{brl(metrics.cost)}</b></div>
      <div><small><Term label="Risco" hint={HINT.risk} /></small><b>{pct(metrics.vulnerability)}</b></div>
      {!compact && <div><small>Sensores</small><b>{metrics.sensor_count}</b></div>}
    </div>
  );
}

function ParetoChart({ solutions, manual, selected, onSelect }: {
  solutions: Solution[]; manual: Metrics | null; selected: string | null; onSelect: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const select = useRef(onSelect);
  select.current = onSelect;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const inst = echarts.init(el, undefined, { renderer: 'canvas' });
    chart.current = inst;
    inst.on('click', (p) => {
      const id = (p.data as { id?: string } | undefined)?.id;
      if (id) select.current(id);
    });
    const ro = new ResizeObserver(() => inst.resize());
    ro.observe(el);
    return () => { ro.disconnect(); inst.dispose(); chart.current = null; };
  }, []);

  useEffect(() => {
    const vulns = solutions.map((s) => s.metrics.vulnerability);
    chart.current?.setOption({
      grid: { left: 46, right: 14, top: 18, bottom: 54 },
      tooltip: {
        trigger: 'item',
        formatter: (p: { data: { label: string; value: number[] } }) => `${p.data.label}<br/>Custo ${brl(p.data.value[0])}<br/>Vigiados ${p.data.value[1].toFixed(1)}%<br/>Risco ${(p.data.value[2] * 100).toFixed(1)}%`,
      },
      xAxis: { name: 'Custo (R$)', nameLocation: 'middle', nameGap: 26, type: 'value', scale: true, axisLabel: { color: '#8ea0bb' }, splitLine: { lineStyle: { color: '#1c2838' } } },
      yAxis: { name: 'Vigiados %', type: 'value', min: 0, max: 100, axisLabel: { color: '#8ea0bb' }, splitLine: { lineStyle: { color: '#1c2838' } } },
      visualMap: {
        type: 'continuous', dimension: 2, seriesIndex: 0, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 120, itemWidth: 10,
        min: Math.min(0, ...vulns), max: Math.max(1e-6, ...vulns), text: ['risco alto', 'baixo'], textStyle: { color: '#8ea0bb', fontSize: 10 },
        inRange: { color: ['#38f5a8', '#f4e06d', '#ff5d73'] },
      },
      series: [
        {
          name: 'Calculadas (NSGA-II)', type: 'scatter',
          data: solutions.map((s) => ({
            id: s.id, label: `Opção #${s.index + 1}`,
            value: [s.metrics.cost, s.metrics.coverage * 100, s.metrics.vulnerability],
            symbolSize: s.id === selected ? 18 : 11,
            itemStyle: s.id === selected ? { borderColor: '#fff', borderWidth: 2 } : undefined,
          })),
        },
        {
          name: 'Manual', type: 'scatter', symbol: 'diamond', symbolSize: 16, itemStyle: { color: '#c38bff', borderColor: '#fff', borderWidth: 1 },
          data: manual ? [{ label: 'Configuração manual', value: [manual.cost, manual.coverage * 100, manual.vulnerability] }] : [],
        },
      ],
    }, true);
  }, [solutions, manual, selected]);

  return <div ref={ref} className="opt-chart" role="img" aria-label="Fronteira de Pareto: custo × pontos vigiados, cor = risco" />;
}

function LayoutEditor({ layout }: { layout: HomeLayout }) {
  const editDraft = useOptimization((s) => s.editDraft);
  const [roomId, setRoomId] = useState(layout.rooms[0]?.id ?? '');
  const room = layout.rooms.find((r) => r.id === roomId) ?? layout.rooms[0];
  if (!room) return null;
  const points = layout.critical_points.filter((p) => p.room_id === room.id);
  const candidates = layout.candidate_points.filter((c) => c.room_id === room.id);
  const center: [number, number, number] = [(room.min_xz[0] + room.max_xz[0]) / 2, room.floor_y + room.height / 2, (room.min_xz[1] + room.max_xz[1]) / 2];

  const editRoom = (patch: Partial<typeof room>) => editDraft((l) => ({ ...l, rooms: l.rooms.map((r) => (r.id === room.id ? { ...r, ...patch } : r)) }));

  return (
    <fieldset className="opt-editor">
      <label className="opt-field wide">
        <span>Ambiente</span>
        <select value={room.id} onChange={(e) => setRoomId(e.target.value)}>
          {layout.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      <label className="opt-field wide"><span>Nome</span><input value={room.name} maxLength={80} onChange={(e) => editRoom({ name: e.target.value })} /></label>
      <div className="opt-sub">Sensores deste ambiente também enxergam:</div>
      <div className="chips">
        {layout.rooms.filter((r) => r.id !== room.id).map((r) => {
          const on = room.visible_room_ids.includes(r.id);
          return (
            <button key={r.id} type="button" className={on ? 'chip on' : 'chip'} aria-pressed={on} onClick={() => editRoom({ visible_room_ids: on ? room.visible_room_ids.filter((v) => v !== r.id) : [...room.visible_room_ids, r.id] })}>
              {r.name}
            </button>
          );
        })}
      </div>

      <div className="opt-sub row-between">
        <Term label={`Pontos a vigiar (${points.length})`} hint={HINT.critical} />
        <button type="button" className="opt-mini" onClick={() => editDraft((l) => ({
          ...l,
          critical_points: [...l.critical_points, { id: uniqueId(`ponto-${room.id}`, l.critical_points.map((p) => p.id)), name: 'Novo ponto crítico', room_id: room.id, position: center, importance: 3 }],
        }))}><Plus size={12} /> Ponto</button>
      </div>
      {points.map((p) => (
        <div key={p.id} className="opt-item">
          <input value={p.name} maxLength={80} aria-label="Nome do ponto" onChange={(e) => editDraft((l) => ({ ...l, critical_points: l.critical_points.map((x) => (x.id === p.id ? { ...x, name: e.target.value } : x)) }))} />
          <div className="opt-grid4">
            {[0, 1, 2].map((axis) => (
              <NumberField key={axis} label={'xyz'[axis]} value={p.position[axis]} onChange={(v) => editDraft((l) => ({
                ...l, critical_points: l.critical_points.map((x) => (x.id === p.id ? { ...x, position: x.position.map((c, i) => (i === axis ? v ?? 0 : c)) as [number, number, number] } : x)),
              }))} />
            ))}
            <label className="opt-field"><span>Importância</span>
              <select value={p.importance} onChange={(e) => editDraft((l) => ({ ...l, critical_points: l.critical_points.map((x) => (x.id === p.id ? { ...x, importance: Number(e.target.value) } : x)) }))}>
                {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          </div>
          <button type="button" className="opt-mini danger" onClick={() => editDraft((l) => ({ ...l, critical_points: l.critical_points.filter((x) => x.id !== p.id) }))}><Trash2 size={12} /> Remover</button>
        </div>
      ))}

      <div className="opt-sub row-between">
        <Term label={`Pontos de instalação ◆ (${candidates.length})`} hint={HINT.candidate} />
        <button type="button" className="opt-mini" onClick={() => editDraft((l) => ({
          ...l,
          candidate_points: [...l.candidate_points, { id: uniqueId(`cand-${room.id}`, l.candidate_points.map((c) => c.id)), name: 'Novo ponto candidato', room_id: room.id, position: center, allowed_sensor_type_ids: [l.sensor_types[0].id], extra_installation_cost: 0, direction: null }],
        }))}><Plus size={12} /> Candidato</button>
      </div>
      {candidates.map((c) => (
        <div key={c.id} className="opt-item">
          <input value={c.name} maxLength={80} aria-label="Nome do candidato" onChange={(e) => editDraft((l) => ({ ...l, candidate_points: l.candidate_points.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)) }))} />
          <div className="opt-grid4">
            {[0, 1, 2].map((axis) => (
              <NumberField key={axis} label={'xyz'[axis]} value={c.position[axis]} onChange={(v) => editDraft((l) => ({
                ...l, candidate_points: l.candidate_points.map((x) => (x.id === c.id ? { ...x, position: x.position.map((q, i) => (i === axis ? v ?? 0 : q)) as [number, number, number] } : x)),
              }))} />
            ))}
            <NumberField label="Custo extra" value={c.extra_installation_cost} min={0} onChange={(v) => editDraft((l) => ({ ...l, candidate_points: l.candidate_points.map((x) => (x.id === c.id ? { ...x, extra_installation_cost: Math.max(0, v ?? 0) } : x)) }))} />
          </div>
          <div className="chips" aria-label="Tipos de sensor aceitos">
            {layout.sensor_types.map((t) => {
              const on = c.allowed_sensor_type_ids.includes(t.id);
              return (
                <button key={t.id} type="button" className={on ? 'chip on' : 'chip'} aria-pressed={on} onClick={() => editDraft((l) => ({
                  ...l,
                  candidate_points: l.candidate_points.map((x) => {
                    if (x.id !== c.id) return x;
                    const next = on ? x.allowed_sensor_type_ids.filter((id) => id !== t.id) : [...x.allowed_sensor_type_ids, t.id];
                    return next.length ? { ...x, allowed_sensor_type_ids: next } : x;
                  }),
                }))}>{t.name}</button>
              );
            })}
          </div>
          <button type="button" className="opt-mini danger" onClick={() => editDraft((l) => ({ ...l, candidate_points: l.candidate_points.filter((x) => x.id !== c.id) }))}><Trash2 size={12} /> Remover</button>
        </div>
      ))}
    </fieldset>
  );
}

function SensorCatalog({ layout, missing }: { layout: HomeLayout; missing: Set<string> }) {
  const editDraft = useOptimization((s) => s.editDraft);
  const editType = (id: string, patch: Partial<HomeLayout['sensor_types'][number]>) => editDraft((l) => ({ ...l, sensor_types: l.sensor_types.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
  return (
    <fieldset className="opt-editor">
      <div className="opt-grid2">
        <NumberField id={fieldDomId('budget')} missing={missing.has('budget')} label="Orçamento (R$)" hint={HINT.budget} value={layout.budget} min={0} step={1} nullable onChange={(v) => editDraft((l) => ({ ...l, budget: v }))} />
        <NumberField label="Limiar (0–1)" hint={HINT.threshold} value={layout.coverage_threshold} min={0.01} max={1} onChange={(v) => editDraft((l) => ({ ...l, coverage_threshold: Math.min(1, Math.max(0.01, v ?? 0.8)) }))} />
      </div>
      {layout.sensor_types.map((t) => (
        <div key={t.id} className="opt-item">
          <div className="row-between"><b style={{ color: typeColor(layout, t.id) }}>■ {t.name}</b><small>{t.id}</small></div>
          <div className="opt-grid3">
            <NumberField id={fieldDomId(`unit_cost:${t.id}`)} missing={missing.has(`unit_cost:${t.id}`)} label="Preço (R$)" value={t.unit_cost} min={0} step={0.01} nullable onChange={(v) => editType(t.id, { unit_cost: v })} />
            <NumberField id={fieldDomId(`installation_cost:${t.id}`)} missing={missing.has(`installation_cost:${t.id}`)} label="Instalação" hint={HINT.install} value={t.installation_cost} min={0} step={0.01} nullable onChange={(v) => editType(t.id, { installation_cost: v })} />
            <NumberField label="Estoque" hint={HINT.stock} value={t.stock} min={0} step={1} onChange={(v) => editType(t.id, { stock: Math.max(0, Math.round(v ?? 0)) })} />
            <NumberField label="Alcance" hint={HINT.range} value={t.range} min={0.01} onChange={(v) => editType(t.id, { range: Math.max(0.01, v ?? 0.01) })} />
            <NumberField label="Abertura (°)" hint={HINT.fov} value={t.field_of_view_deg} min={1} max={360} step={1} onChange={(v) => editType(t.id, { field_of_view_deg: Math.min(360, Math.max(1, v ?? 360)) })} />
            <NumberField label="Confiabilidade" hint={HINT.reliability} value={t.reliability} min={0.01} max={1} onChange={(v) => editType(t.id, { reliability: Math.min(1, Math.max(0.01, v ?? 1)) })} />
          </div>
        </div>
      ))}
    </fieldset>
  );
}

/** Instrução da cena para a ferramenta ativa. */
function toolInstruction(tool: Tool, moving: string | null, typeName: string): string {
  if (tool === 'remove') return 'Clique em um sensor para removê-lo.';
  if (tool === 'move') return moving ? 'Agora clique no ◆ de destino. Esc cancela.' : 'Clique no sensor que deseja mover.';
  return `Clique em um ◆ destacado para posicionar: ${typeName}.`;
}

export function OptimizationPage() {
  const s = useOptimization();
  const [tab, setTab] = useState<Tab>('casa');
  const [criterion, setCriterion] = useState<Criterion>('balanced');
  const [minCoverage, setMinCoverage] = useState(0);
  const [maxCost, setMaxCost] = useState<number | null>(null);
  const [spend, setSpend] = useState<number | null>(null);
  const [configName, setConfigName] = useState('');

  useEffect(() => { void useOptimization.getState().loadHomes(); }, []);
  useEffect(() => {
    if (!s.error && !s.notice) return;
    const t = setTimeout(() => useOptimization.getState().dismiss(), 7000);
    return () => clearTimeout(t);
  }, [s.error, s.notice]);

  // Esc cancela a seleção; Ctrl/Cmd+Z desfaz a última edição manual (fora de campos de texto).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName);
      if (e.key === 'Escape') useOptimization.getState().cancelAction();
      else if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        useOptimization.getState().undoManual();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showing = s.solutionId && s.run ? 'calculated' : 'manual';
  const sceneLayout = showing === 'calculated' && s.run ? s.run.layout : s.draft;
  const selectedSolution = s.run?.solutions.find((x) => x.id === s.solutionId) ?? null;
  const sceneSensors = showing === 'calculated' ? selectedSolution?.sensors ?? [] : s.manual;
  const sceneCoverage = showing === 'calculated' ? s.solution?.points ?? null : s.manualEval?.points ?? null;
  const missing = s.draft ? missingFields(s.draft) : [];
  const missingKeys = new Set(missing.map((m) => m.key));
  const threshold = s.run?.layout.coverage_threshold ?? s.draft?.coverage_threshold ?? 0.8;
  const visible = useMemo(
    () => (s.run ? sortSolutions(filterSolutions(s.run.solutions, { minCoverage, maxCost }), criterion, s.run.layout.coverage_threshold) : []),
    [s.run, minCoverage, maxCost, criterion],
  );
  const best = visible[0] ?? null;
  const criterionLabel = CRITERIA.find((c) => c.id === criterion)?.label ?? criterion;
  const entryOf = (id: string) => s.comparison?.entries.find((e) => e.solution_id === id);

  // "Quanto quer gastar?": degraus de custo da fronteira e a melhor opção dentro do valor.
  const steps = useMemo(() => (s.run ? costSteps(s.run.solutions) : []), [s.run]);
  const autoSolution = s.run?.solutions.find((x) => x.id === s.autoSolutionId) ?? null;
  const spendValue = spend ?? autoSolution?.metrics.cost ?? steps[steps.length - 1] ?? null;
  const picked = s.run && spendValue !== null ? bestWithinCost(s.run.solutions, spendValue, threshold) : null;
  const pickedIsApplied = !!picked && s.manual.length === picked.sensors.length
    && picked.sensors.every((p) => s.manual.some((m) => m.candidate_id === p.candidate_id && m.sensor_type_id === p.sensor_type_id));
  const stale = !!(s.run && s.doc && s.run.layout_version !== s.doc.version);
  const spendIndex = spendValue === null ? 0 : Math.max(0, steps.findIndex((v) => v >= spendValue - 1e-9));

  useEffect(() => { setSpend(null); }, [s.run?.id]);
  useEffect(() => {
    if (spend !== null && picked) void useOptimization.getState().showSolution(picked.id);
    // Só ao mudar a opção escolhida pelo controle; evita buscar a mesma solução a cada render.
  }, [spend, picked?.id]);

  const goToField = (key: string) => {
    setTab('sensores');
    requestAnimationFrame(() => {
      const el = document.getElementById(fieldDomId(key));
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
    });
  };

  const calculate = async () => {
    if (missing.length) { goToField(missing[0].key); return; }
    if (await s.autoPlace()) setTab('resultado');
  };

  const saveCurrent = (name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    void s.saveConfig(trimmed);
    setConfigName('');
  };

  // Antes do retorno antecipado: hooks precisam rodar sempre, na mesma ordem.
  const [dockMin, toggleDock] = useDockMin('optimization');
  const reach = useMemo(() => (s.draft ? reachability(s.draft) : null), [s.draft]);

  if (!s.homes.length) {
    return (
      <div className="page">
        <span className="eyebrow">SecureBase · otimização</span>
        <h1>Laboratório de otimização</h1>
        <p>{s.busy ? 'Carregando residências…' : s.error ?? 'Crie ou entre em uma residência na página Usuários para planejar sensores.'}</p>
      </div>
    );
  }

  const activeTypeName = s.draft?.sensor_types.find((t) => t.id === s.sensorType)?.name ?? 'sensor';
  const busyAuto = s.autoStep !== null;

  return (
    <main className={dockMin ? 'lab opt dock-min' : 'lab opt'}>
      <section className="stage">
        <div className="stage-view">
          {sceneLayout && (
            <OptimizationScene
              layout={sceneLayout}
              sensors={sceneSensors}
              coverage={sceneCoverage}
              interactive={showing === 'manual'}
              moving={s.moving}
              selectedRoom={null}
              onCandidate={s.clickCandidate}
              tool={s.tool}
              activeType={s.sensorType}
            />
          )}
        </div>
        <div className="stage-top">
          <span className={showing === 'manual' ? 'opt-badge manual' : 'opt-badge calc'}>
            {showing === 'manual'
              ? <><Hand size={13} /> SUA CONFIGURAÇÃO{s.dirty ? ' · layout não salvo' : ''}</>
              : <><Calculator size={13} /> OPÇÃO CALCULADA #{(selectedSolution?.index ?? 0) + 1} · só visualização</>}
          </span>
          {showing === 'calculated' && (
            <button type="button" className="demo-toggle" onClick={s.showManual}><Hand size={13} /> Voltar à minha configuração</button>
          )}
        </div>
        {showing === 'manual' && s.draft && (
          <div className="stage-tools">
            <div className="tool-group opt-tools" role="toolbar" aria-label="Editar sensores na maquete">
              {TOOLS.map(({ id, icon: Icon, label, tip }) => (
                <button key={id} type="button" className={s.tool === id ? 'on' : ''} aria-pressed={s.tool === id} title={tip} onClick={() => s.setTool(id)}><Icon size={13} /> {label}</button>
              ))}
              {s.tool === 'place' && (
                <select value={s.sensorType ?? ''} onChange={(e) => s.setSensorType(e.target.value)} aria-label="Tipo de sensor a posicionar" title="Tipo de sensor a posicionar">
                  {s.draft.sensor_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
              <button type="button" onClick={s.undoManual} disabled={!s.undoStack.length} title="Desfazer a última alteração (Ctrl+Z)"><Undo2 size={13} /> Desfazer</button>
              <button type="button" onClick={s.clearManual} disabled={!s.manual.length} title="Remover todos os sensores"><RotateCcw size={13} /> Limpar</button>
            </div>
            <div className="opt-instruction" role="status">{toolInstruction(s.tool, s.moving, activeTypeName)}</div>
          </div>
        )}
        <div className="opt-legend">
          <span><i className="dot ok" /> vigiado</span>
          <span><i className="dot bad" /> sem vigilância</span>
          <span><i className="dot idle" /> sem cálculo</span>
          <span><i className="diamond" /> ponto de instalação</span>
          {sceneLayout?.sensor_types.map((t) => <span key={t.id}><i className="sq" style={{ background: typeColor(sceneLayout, t.id) }} /> {t.name}</span>)}
        </div>
        {(s.error || s.notice) && (
          <div className={s.error ? 'opt-toast err' : 'opt-toast'} role="status">
            <span>{s.error ?? s.notice}</span>
            <button type="button" onClick={s.dismiss} aria-label="Fechar"><X size={13} /></button>
          </div>
        )}
      </section>

      <DockToggle min={dockMin} onToggle={toggleDock} />
      <aside className="dock">
        <div className="opt-head">
          <select value={s.homeId} onChange={(e) => { void s.selectHome(e.target.value); }} aria-label="Residência">
            {s.homes.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </select>
          {s.doc && <small>{s.doc.source === 'template' ? 'Layout-base da maquete — revise os preços e calcule' : `Layout salvo · versão ${s.doc.version}`}</small>}
          {s.dirty && (
            <div className="opt-actions">
              <button type="button" className="primary" disabled={!!s.busy} onClick={() => { void s.saveLayout(); }}><Save size={13} /> Salvar layout</button>
              <button type="button" onClick={s.discardDraft}>Descartar</button>
            </div>
          )}
          <button type="button" className="primary opt-run opt-auto" disabled={busyAuto || !!s.busy || !s.draft} onClick={() => { void calculate(); }}>
            <Wand2 size={15} /> {busyAuto ? AUTO_LABEL[s.autoStep!] : 'Calcular e posicionar sensores'}
          </button>
          {busyAuto && <div className="opt-progress" role="progressbar" aria-label={AUTO_LABEL[s.autoStep!]}><i data-step={s.autoStep!} /></div>}
          {reach && missing.length === 0 && !busyAuto && (reach.unreachable.length > 0 || reach.idleTypes.length > 0) && (
            <div className="opt-warn-box opt-reach" role="status">
              {reach.unreachable.length > 0 && (
                <small><b>Nenhum sensor alcança:</b> {reach.unreachable.map((p) => p.name).join(', ')}. Esses pontos ficam sem vigilância em qualquer opção calculada.</small>
              )}
              {reach.idleTypes.length > 0 && (
                <small><b>Não alcançam nenhum ponto:</b> {reach.idleTypes.map((t) => t.name).join(', ')}. Confira o alcance e a abertura.</small>
              )}
              <button type="button" onClick={() => setTab('sensores')}>Ver sensores e alcance</button>
            </div>
          )}
          {missing.length > 0 && !busyAuto && (
            <div className="opt-missing">
              <small>Falta preencher para calcular:</small>
              <div className="chips">
                {missing.map((m) => <button key={m.key} type="button" className="chip" onClick={() => goToField(m.key)}>{m.label}</button>)}
              </div>
            </div>
          )}
        </div>

        <div className="dock-tabs opt-steps" role="tablist">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>

        <div className="dock-body">
          {s.draft && tab === 'casa' && (
            <>
              <p className="dock-note">Revise os pontos a vigiar e onde dá para instalar sensores. As posições usam as coordenadas da maquete 3D. Depois, informe os preços em <b>2 · Sensores e preços</b>.</p>
              <LayoutEditor layout={s.draft} />
            </>
          )}

          {s.draft && tab === 'sensores' && (
            <>
              <p className="dock-note">Informe o orçamento e os preços. O sistema não supõe valores: campos vazios ficam destacados. Em seguida, clique em <b>Calcular e posicionar sensores</b>.</p>
              <SensorCatalog layout={s.draft} missing={missingKeys} />
            </>
          )}

          {s.draft && tab === 'resultado' && (
            <>
              {s.run && picked ? (
                <section className="app-section opt-summary" aria-live="polite">
                  <h4><Sparkles size={13} /> {spend === null && autoSolution?.id === picked.id ? 'Melhor opção encontrada' : `Melhor opção até ${brl(spendValue ?? 0)}`}</h4>
                  <p className="opt-summary-text">{solutionSummary(picked.metrics, s.run.layout.sensor_types)}</p>
                  <MetricsRow metrics={picked.metrics} compact />
                  {steps.length > 1 && (
                    <label className="opt-field opt-spend">
                      <span>Quanto quer gastar? <b>{brl(steps[spendIndex] ?? 0)}</b></span>
                      <input
                        type="range"
                        min={0}
                        max={steps.length - 1}
                        step={1}
                        value={spendIndex}
                        aria-valuetext={brl(steps[spendIndex] ?? 0)}
                        onChange={(e) => setSpend(steps[Number(e.target.value)])}
                      />
                      <span className="row-between"><small>{brl(steps[0])}</small><small>{brl(steps[steps.length - 1])}</small></span>
                    </label>
                  )}
                  {stale ? (
                    <div className="opt-warn-box">O layout mudou depois deste cálculo. Clique em <b>Calcular e posicionar sensores</b> de novo para usar ou salvar uma opção.</div>
                  ) : (
                  <div className="opt-actions">
                    {!pickedIsApplied && (
                      <button type="button" onClick={() => { s.applySolution(picked.id, 'escolha por valor'); }}><Hand size={13} /> Usar esta opção</button>
                    )}
                    <form className="opt-actions grow" onSubmit={(e) => {
                      e.preventDefault();
                      if (!pickedIsApplied) s.applySolution(picked.id, 'escolha por valor');
                      saveCurrent(configName || `Automática · ${brl(picked.metrics.cost)}`);
                    }}>
                      <input value={configName} maxLength={120} placeholder={`Automática · ${brl(picked.metrics.cost)}`} aria-label="Nome da configuração" onChange={(e) => setConfigName(e.target.value)} />
                      <button type="submit" className="primary" disabled={!!s.busy}><Save size={13} /> Salvar</button>
                    </form>
                  </div>
                  )}
                </section>
              ) : (
                <p className="dock-note">Clique em <b>Calcular e posicionar sensores</b> para o sistema escolher sozinho a melhor posição dentro do orçamento. Você também pode posicionar à mão com as ferramentas sobre a maquete.</p>
              )}

              <section className="app-section">
                <h4>Sua configuração na maquete</h4>
                {s.manualEval ? (
                  <>
                    <MetricsRow metrics={s.manualEval.metrics} />
                    {s.manualEval.feasible
                      ? <small className="opt-ok">Respeita orçamento e estoque.</small>
                      : s.manualEval.violations.map((v) => <small key={v.detail} className="opt-warn">{v.detail}</small>)}
                  </>
                ) : <small className="opt-warn">{s.manualEvalError ?? 'Calculando…'}</small>}
                {!picked && (
                  <form className="opt-actions" onSubmit={(e) => { e.preventDefault(); saveCurrent(configName); }}>
                    <input value={configName} maxLength={120} placeholder="Nome da configuração" aria-label="Nome da configuração" onChange={(e) => setConfigName(e.target.value)} />
                    <button type="submit" disabled={!configName.trim() || !!s.busy}><Save size={13} /> Salvar</button>
                  </form>
                )}
                {s.configs.length > 0 && <h4 className="opt-sub">Configurações salvas</h4>}
                {s.configs.map((c) => (
                  <div key={c.id} className="opt-config">
                    <button type="button" onClick={() => s.loadConfig(c)}>
                      <b>{c.name}</b>
                      <small>{c.evaluation ? `${pct(c.evaluation.metrics.coverage)} vigiados · ${brl(c.evaluation.metrics.cost)}` : c.evaluation_error}</small>
                    </button>
                    <button type="button" aria-label={`Remover ${c.name}`} title={`Remover ${c.name}`} onClick={() => { void s.deleteConfig(c.id); }}><Trash2 size={12} /></button>
                  </div>
                ))}
              </section>

              <details className="opt-advanced">
                <summary>Avançado: <Term label="fronteira de Pareto" hint={HINT.pareto} />, parâmetros e histórico</summary>

                <h4 className="opt-sub">Parâmetros do algoritmo (NSGA-II)</h4>
                {s.doc?.source !== 'saved' && <div className="opt-warn-box">Salve o layout para executar com parâmetros próprios.</div>}
                <fieldset className="opt-editor">
                  <div className="opt-grid3">
                    <NumberField label="População" hint={HINT.population} value={s.params.population_size} step={10} min={10} max={200} onChange={(v) => s.setParams({ population_size: Math.round(v ?? 60) })} />
                    <NumberField label="Gerações" hint={HINT.generations} value={s.params.generations} step={10} min={1} max={300} onChange={(v) => s.setParams({ generations: Math.round(v ?? 100) })} />
                    <NumberField label="Semente" hint={HINT.seed} value={s.params.seed} step={1} min={0} nullable onChange={(v) => s.setParams({ seed: v === null ? null : Math.round(v) })} />
                  </div>
                  <button type="button" className="opt-run" disabled={!!s.busy || busyAuto || s.dirty || missing.length > 0 || s.doc?.source !== 'saved'} onClick={() => { void s.runOptimization(); }}>
                    <Play size={14} /> {s.busy === 'run' ? 'Otimizando…' : 'Executar com estes parâmetros'}
                  </button>
                </fieldset>

                <h4 className="opt-sub">Execuções anteriores</h4>
                {s.runs.length === 0 && <small className="dock-note">Nenhuma execução ainda.</small>}
                {s.runs.map((r) => {
                  const when = new Date(r.created_at).toLocaleString('pt-BR');
                  return (
                    <div key={r.id} className="opt-config">
                      <button type="button" className={s.run?.id === r.id ? 'opt-run-row on' : 'opt-run-row'} onClick={() => { void s.openRun(r.id); }}>
                        <b>{when}</b>
                        <small>{r.solution_count} opções · pop {r.population_size} · {r.generations} ger. · semente {r.seed} · layout v{r.layout_version}</small>
                      </button>
                      <button
                        type="button"
                        aria-label={`Excluir a otimização de ${when}`}
                        title="Excluir do histórico (com as opções de Pareto)"
                        disabled={!!s.busy || busyAuto}
                        onClick={() => { if (window.confirm(`Excluir a otimização de ${when} e todas as suas opções de Pareto? Isso não pode ser desfeito.`)) void s.deleteRun(r.id); }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}

                {s.run && (
                  <>
                    <h4 className="opt-sub">Todas as opções</h4>
                    <p className="dock-note">
                      {s.run.solution_count} opções sem nenhuma melhor que outra em tudo (NSGA-II, {s.run.library}, {s.run.evaluations} avaliações).
                      {s.doc && s.run.layout_version !== s.doc.version && <b> Calculadas com o layout v{s.run.layout_version}; o atual é v{s.doc.version}.</b>}
                    </p>
                    <button
                      type="button"
                      className="primary opt-run opt-best"
                      disabled={!best}
                      title={best ? `Opção #${best.index + 1} · ${criterionLabel}` : 'Nenhuma opção atende aos filtros'}
                      onClick={() => { if (best) s.applySolution(best.id, criterionLabel.toLowerCase()); }}
                    >
                      <Sparkles size={14} /> Aplicar melhor opção{best ? ` · #${best.index + 1}` : ''}
                    </button>
                    {best && <MetricsRow metrics={best.metrics} compact />}
                    <ParetoChart solutions={s.run.solutions} manual={s.comparison?.manual.metrics ?? null} selected={s.solutionId} onSelect={(id) => { void s.showSolution(id); }} />
                    <div className="opt-grid3">
                      <label className="opt-field"><span>Ordenar por</span>
                        <select value={criterion} onChange={(e) => setCriterion(e.target.value as Criterion)}>
                          {CRITERIA.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                      </label>
                      <NumberField label="Vigiados mín. %" value={Math.round(minCoverage * 100)} step={5} min={0} max={100} onChange={(v) => setMinCoverage(Math.min(1, Math.max(0, (v ?? 0) / 100)))} />
                      <NumberField label="Custo máx." value={maxCost} step={10} min={0} nullable onChange={setMaxCost} />
                    </div>
                    {s.comparison && (
                      <div className={s.comparison.manual_is_dominated ? 'opt-warn-box' : 'opt-ok-box'}>
                        <b>Sua configuração × opções calculadas</b>
                        <MetricsRow metrics={s.comparison.manual.metrics} compact />
                        {s.comparison.manual_is_dominated
                          ? <small>Há opção calculada igual ou melhor em tudo e melhor em pelo menos um ponto (marcadas “supera a sua”).</small>
                          : <small>Nenhuma opção calculada supera a sua em tudo.</small>}
                        {!s.comparison.manual.feasible && <small>Sua configuração não respeita orçamento ou estoque.</small>}
                      </div>
                    )}
                    {visible.length === 0 && <p className="dock-note">Nenhuma opção atende aos filtros.</p>}
                    {visible.map((sol) => {
                      const entry = entryOf(sol.id);
                      return (
                        <button key={sol.id} type="button" className={s.solutionId === sol.id ? 'opt-sol on' : 'opt-sol'} onClick={() => { void s.showSolution(sol.id); }}>
                          <div className="row-between"><b>Opção #{sol.index + 1}</b>{entry?.solution_dominates_manual && <span className="opt-tag">supera a sua</span>}{entry?.manual_dominates_solution && <span className="opt-tag muted">a sua é melhor</span>}</div>
                          <MetricsRow metrics={sol.metrics} compact />
                          {entry && (
                            <small className="opt-delta">vs sua: vigiados {signed(entry.delta_coverage, pct)} · custo {signed(entry.delta_cost, money)} · risco {signed(entry.delta_vulnerability, pct)}</small>
                          )}
                          <small>{solutionSummary(sol.metrics, s.run!.layout.sensor_types).split(' · ')[0]}</small>
                        </button>
                      );
                    })}
                    {s.solution && showing === 'calculated' && (
                      <button type="button" className="opt-copy" onClick={s.copySolutionToManual}>Copiar opção #{s.solution.index + 1} para a minha configuração</button>
                    )}
                  </>
                )}
              </details>
            </>
          )}
        </div>
      </aside>
    </main>
  );
}
