import { ArrowDown, ArrowUp, Ban, ChevronLeft, ChevronRight, Lightbulb, Play, Plus, RotateCcw, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { applyFilter, compileFilter, conversations, hexDump, packetLayers, protocolStats, sourceAddresses } from '../network/traffic';
import { MAX_RULES, useTraffic } from '../network/trafficStore';
import { SPOOFED, type CapturedPacket, type FirewallRule, type RequestedScenario, type TrafficMetrics, type TrafficScenario } from '../network/trafficTypes';

const PAGE_SIZE = 100;

const QUICK_FILTERS = ['arp', 'http', 'tcp.flags.syn == 1 && tcp.flags.ack == 0', 'http.response.code == 401', 'ip.src != 192.168.0.20 && tcp.port == 80'];

const MYSTERY_TIPS = [
  'Comece pelas Estatísticas: qual conversa tem muito mais pacotes que as outras?',
  'Os aparelhos da casa estão rotulados; um IP sem rótulo falando muito merece atenção.',
  'Compare protocolos: ARP, SYN sem ACK e respostas HTTP 401 contam histórias diferentes.',
];

const GLOSSARY: [string, string][] = [
  ['Pacote', 'Pedacinho de uma mensagem que viaja pela rede, com origem, destino e conteúdo.'],
  ['IP', 'Endereço de um aparelho na rede (ex.: 192.168.0.10).'],
  ['MAC', 'Endereço físico da placa de rede; é o que o Wi-Fi usa para entregar dentro da casa.'],
  ['Porta', 'Número que separa os serviços de um aparelho (80 = painel web, 443 = HTTPS).'],
  ['SYN', 'Primeiro passo para abrir uma conexão TCP: "posso conversar?".'],
  ['ACK', 'Confirmação: "recebi". SYN + ACK é a resposta "pode, sim".'],
  ['RST', 'Recusa: "não há nada nesta porta" ou "encerre agora".'],
  ['ARP', 'Protocolo que descobre qual MAC tem um IP. Não confere quem responde, por isso pode ser enganado.'],
  ['CIDR', 'Jeito de escrever uma faixa de IPs: 192.168.0.0/24 = de 192.168.0.0 a 192.168.0.255.'],
  ['Regra de firewall', 'Permite, bloqueia ou limita pacotes que combinam com origem, destino, protocolo e porta. Vale a primeira que combinar.'],
  ['Falso positivo', 'Tráfego legítimo bloqueado por engano por uma regra.'],
  ['Filtro de exibição', 'Mostra só os pacotes que interessam; não altera a captura.'],
];

const ACTION_LABEL: Record<FirewallRule['action'], string> = { allow: 'Permitir', block: 'Bloquear', limit: 'Limitar taxa' };

const pct = (v: number) => `${Math.round(v * 100)}%`;
const yesNo = (ok: boolean) => (ok ? 'sim' : 'não');

function hostLabel(ip: string, hosts: { ip: string; label: string }[]): string {
  return hosts.find((h) => h.ip === ip)?.label ?? '';
}

function MetricsCompare({ before, after }: { before: TrafficMetrics; after: TrafficMetrics }) {
  const rows: [string, string, string, boolean][] = [
    ['Ataque bloqueado', pct(before.attack_blocked_rate), pct(after.attack_blocked_rate), after.attack_blocked_rate > before.attack_blocked_rate],
    ['Legítimo bloqueado (falso positivo)', pct(before.false_positive_rate), pct(after.false_positive_rate), after.false_positive_rate === 0],
    ['Heartbeat chegou à API', yesNo(before.heartbeat_ok), yesNo(after.heartbeat_ok), after.heartbeat_ok],
    ['Comandos do app funcionaram', yesNo(before.commands_ok), yesNo(after.commands_ok), after.commands_ok],
    ['Tráfego desviado ao atacante', yesNo(before.intercepted), yesNo(after.intercepted), !after.intercepted],
    ['Segundos com o ESP32 sem responder', String(before.overloaded_seconds), String(after.overloaded_seconds), after.overloaded_seconds === 0],
  ];
  return (
    <table className="pk-compare">
      <thead><tr><th>Medida</th><th>Antes (sem regras)</th><th>Depois (com regras)</th></tr></thead>
      <tbody>
        {rows.map(([label, a, b, good]) => (
          <tr key={label}><td>{label}</td><td>{a}</td><td className={good ? 'good' : 'bad'}>{b}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

function RuleRow({ rule, index, total }: { rule: FirewallRule; index: number; total: number }) {
  const { updateRule, removeRule, moveRule } = useTraffic();
  return (
    <div className="pk-rule" role="group" aria-label={`Regra ${index + 1}`}>
      <span className="pk-rule-no">{index + 1}</span>
      <select aria-label="Ação" value={rule.action} onChange={(e) => updateRule(index, { action: e.target.value as FirewallRule['action'] })}>
        {(Object.keys(ACTION_LABEL) as FirewallRule['action'][]).map((a) => <option key={a} value={a}>{ACTION_LABEL[a]}</option>)}
      </select>
      <select aria-label="Protocolo" value={rule.protocol} onChange={(e) => updateRule(index, { protocol: e.target.value as FirewallRule['protocol'] })}>
        <option value="any">qualquer</option><option value="tcp">TCP</option><option value="udp">UDP</option>
      </select>
      <input aria-label="Origem (IP ou CIDR)" placeholder="origem: qualquer" value={rule.source ?? ''} onChange={(e) => updateRule(index, { source: e.target.value.trim() || null })} />
      <input aria-label="Destino (IP ou CIDR)" placeholder="destino: qualquer" value={rule.destination ?? ''} onChange={(e) => updateRule(index, { destination: e.target.value.trim() || null })} />
      <input aria-label="Porta de destino" type="number" min={1} max={65535} placeholder={rule.protocol === 'any' ? 'porta (use TCP/UDP)' : 'porta'} disabled={rule.protocol === 'any'} value={rule.port ?? ''} onChange={(e) => updateRule(index, { port: e.target.value ? Number(e.target.value) : null })} />
      {rule.action === 'limit'
        ? <input aria-label="Pacotes por segundo" type="number" min={1} max={10000} value={rule.rate_per_s ?? 20} onChange={(e) => updateRule(index, { rate_per_s: e.target.value ? Number(e.target.value) : 1 })} title="Pacotes por segundo aceitos" />
        : <span />}
      <span className="pk-rule-actions">
        <button type="button" className="opt-mini" aria-label="Subir regra" disabled={index === 0} onClick={() => moveRule(index, -1)}><ArrowUp size={12} /></button>
        <button type="button" className="opt-mini" aria-label="Descer regra" disabled={index === total - 1} onClick={() => moveRule(index, 1)}><ArrowDown size={12} /></button>
        <button type="button" className="opt-mini danger" aria-label="Remover regra" onClick={() => removeRule(index)}><Trash2 size={12} /></button>
      </span>
    </div>
  );
}

export function TrafficPage() {
  const state = useTraffic();
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [hintMode, setHintMode] = useState(false);
  const [guessAttack, setGuessAttack] = useState<TrafficScenario | ''>('');
  const [guessIp, setGuessIp] = useState('');

  useEffect(() => { void useTraffic.getState().load(); }, []);

  const result = state.result;
  const packets = result?.packets ?? [];
  const filtered = useMemo(() => applyFilter(packets, filter), [packets, filter]);
  const filterState = filter.trim() ? (filtered.error ? 'invalid' : 'valid') : 'empty';
  const pages = Math.max(1, Math.ceil(filtered.packets.length / PAGE_SIZE));
  const visible = filtered.packets.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const packet: CapturedPacket | null = packets.find((p) => p.no === selected) ?? null;
  const studyScenario = result && result.scenario !== 'mystery' ? state.catalog?.scenarios.find((s) => s.id === result.scenario) : undefined;

  // Pacotes suspeitos: só depois da resposta, ou no modo dica quando o cenário é conhecido.
  const highlight = useMemo(() => {
    const source = state.answer?.revealing_filter ?? (hintMode ? studyScenario?.revealing_filter : undefined);
    const compiled = source ? compileFilter(source) : null;
    return compiled?.ok ? compiled.test : null;
  }, [state.answer, hintMode, studyScenario]);

  useEffect(() => { setPage(0); }, [filter, result?.id]);
  useEffect(() => { setSelected(null); setGuessAttack(''); setGuessIp(''); }, [result?.seed, result?.scenario]);

  const stats = useMemo(() => protocolStats(packets), [packets]);
  const talks = useMemo(() => conversations(packets), [packets]);
  const sources = useMemo(() => sourceAddresses(packets), [packets]);
  const maxStat = Math.max(1, ...stats.map((s) => s.count));
  const busy = state.busy !== null;
  const rulesChanged = !!result && JSON.stringify([result.rules, result.default_policy, result.static_arp]) !== JSON.stringify([state.rules, state.defaultPolicy, state.staticArp]);
  const arpNote = !!result && result.metrics.intercepted && (result.rules.length > 0 || result.default_policy === 'block') && !result.static_arp;

  return (
    <div className="page net-page pk-page">
      <div className="page-head">
        <span className="eyebrow">Segurança de redes</span>
        <h1>Analisador de pacotes</h1>
        <p>Capture o tráfego simulado da casa, encontre o ataque escondido com filtros e teste regras de firewall.</p>
        <p className="pk-notice"><ShieldCheck size={14} /> {state.catalog?.notice ?? 'Laboratório didático: nenhum pacote real é capturado ou enviado.'}</p>
      </div>

      {state.error && (
        <div className="opt-warn-box net-error" role="alert">
          <span>{state.error}</span>
          <button onClick={state.dismiss} aria-label="Fechar"><X size={14} /></button>
        </div>
      )}

      {state.homes.length === 0 && !busy && !state.error && <p className="net-empty">Crie uma residência na página Usuários para usar o laboratório.</p>}

      {state.homes.length > 0 && (
        <div className="net-layout">
          <aside className="net-controls">
            <label className="opt-field">
              <span>Residência</span>
              <select value={state.homeId} onChange={(e) => void state.selectHome(e.target.value)}>
                {state.homes.map((home) => <option key={home.id} value={home.id}>{home.name}</option>)}
              </select>
            </label>

            <div className="net-group">
              <h3>1 · Capturar</h3>
              <label className="opt-field">
                <span>Cenário</span>
                <select value={state.scenario} onChange={(e) => state.setScenario(e.target.value as RequestedScenario)}>
                  <option value="mystery">Surpresa (desafio)</option>
                  {state.catalog?.scenarios.map((item) => <option key={item.id} value={item.id}>Estudo: {item.label}</option>)}
                </select>
              </label>
              <label className="net-range">
                <span>Intensidade do ataque <b>{Math.round(state.intensity * 100)}%</b></span>
                <input type="range" min={0} max={1} step={0.05} value={state.intensity} onChange={(e) => state.setIntensity(Number(e.target.value))} />
              </label>
              <label className="opt-field">
                <span title="A mesma semente repete exatamente a mesma captura">Semente (vazio = sorteada)</span>
                <input type="number" min={0} value={state.seed ?? ''} placeholder="sorteada" onChange={(e) => state.setSeed(e.target.value === '' ? null : Math.max(0, Math.round(Number(e.target.value))))} />
              </label>
              <button className="opt-run" disabled={!state.catalog || busy} onClick={() => void state.capture()}>
                <Play size={15} /> {state.busy ?? 'Nova captura'}
              </button>
            </div>

            {result && (
              <div className="net-group">
                <h3>2 · Investigar</h3>
                {state.answer ? (
                  <div className={state.answer.correct ? 'opt-ok-box' : 'opt-warn-box'} role="status">
                    <b>{state.answer.correct ? 'Acertou!' : 'Ainda não.'} Era: {state.answer.attack_label}</b>
                    <small>Tipo {state.answer.correct_attack ? 'correto' : 'errado'} · origem {state.answer.correct_attacker ? 'correta' : 'errada'}</small>
                    <small>{state.answer.explanation}</small>
                    <small>Filtro que revela: <code>{state.answer.revealing_filter}</code> <button type="button" className="opt-mini" onClick={() => setFilter(state.answer!.revealing_filter)}>Aplicar</button></small>
                    <small><b>Defesa:</b> {state.answer.defense}</small>
                  </div>
                ) : (
                  <form className="pk-answer" onSubmit={(e) => { e.preventDefault(); if (guessAttack && guessIp) void state.submitAnswer(guessAttack, guessIp); }}>
                    <label className="opt-field">
                      <span>Qual é o ataque?</span>
                      <select value={guessAttack} onChange={(e) => setGuessAttack(e.target.value as TrafficScenario)}>
                        <option value="">Escolha…</option>
                        {state.catalog?.scenarios.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                      </select>
                    </label>
                    <label className="opt-field">
                      <span>Qual IP é o atacante?</span>
                      <select value={guessIp} onChange={(e) => setGuessIp(e.target.value)}>
                        <option value="">Escolha…</option>
                        <option value={SPOOFED}>Várias origens falsificadas</option>
                        {sources.map((ip) => <option key={ip} value={ip}>{ip}{hostLabel(ip, result.hosts) ? ` · ${hostLabel(ip, result.hosts)}` : ''}</option>)}
                      </select>
                    </label>
                    <button type="submit" className="opt-run" disabled={!guessAttack || !guessIp || busy}><Search size={14} /> Conferir resposta</button>
                  </form>
                )}
                <button type="button" className={hintMode ? 'net-option on' : 'net-option'} aria-pressed={hintMode} onClick={() => setHintMode((v) => !v)}>
                  <b><Lightbulb size={13} /> Modo dica</b>
                  <small>{studyScenario ? 'Mostra a dica do cenário e destaca os pacotes suspeitos.' : 'Mostra pistas gerais, sem entregar a resposta.'}</small>
                </button>
                {hintMode && (studyScenario
                  ? <small className="pk-hint">{studyScenario.hint}</small>
                  : <ul className="pk-hint">{MYSTERY_TIPS.map((tip) => <li key={tip}>{tip}</li>)}</ul>)}
              </div>
            )}

            {state.history.length > 0 && (
              <div className="net-group">
                <h3>Histórico</h3>
                {state.history.map((item) => {
                  const when = new Date(item.created_at).toLocaleString('pt-BR');
                  return (
                    <div key={item.id} className="opt-config pk-history">
                      <button type="button" className={result?.id === item.id ? 'opt-run-row on' : 'opt-run-row'} onClick={() => void state.open(item.id)}>
                        <b>{when}</b>
                        <small>{item.scenario === 'mystery' ? 'Surpresa' : state.catalog?.scenarios.find((s) => s.id === item.scenario)?.label} · semente {item.seed} · {item.packet_count} pacotes · {item.rules.length} regra(s)</small>
                      </button>
                      <button
                        type="button"
                        aria-label={`Excluir a captura de ${when}`}
                        title="Excluir do histórico"
                        disabled={busy}
                        onClick={() => { if (window.confirm(`Excluir a captura de ${when} do histórico? Isso não pode ser desfeito.`)) void state.remove(item.id); }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>

          <div className="net-main">
            {!result && <section className="net-card"><p className="net-empty">Escolha o cenário e clique em <b>Nova captura</b>. No modo Surpresa, o ataque fica escondido até você responder.</p></section>}

            {result && (
              <>
                <section className="net-card">
                  <div className="net-card-head">
                    <h3>Pacotes</h3>
                    <small>{filtered.packets.length} de {packets.length}{result.truncated ? ' (captura limitada a 2.000)' : ''} · semente {result.seed}</small>
                  </div>
                  <label className={`pk-filter ${filterState}`}>
                    <Search size={14} aria-hidden />
                    <input aria-label="Filtro de exibição" aria-invalid={filterState === 'invalid'} placeholder='Filtro de exibição, ex.: ip.src == 192.168.0.10 && tcp.port == 80' value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />
                    {filter && <button type="button" aria-label="Limpar filtro" onClick={() => setFilter('')}><X size={13} /></button>}
                  </label>
                  {filtered.error && <small className="pk-filter-error" role="alert">{filtered.error}</small>}
                  <div className="chips pk-quick">
                    {QUICK_FILTERS.map((f) => <button key={f} type="button" className="chip" onClick={() => setFilter(f)}>{f}</button>)}
                  </div>

                  <div className="pk-table" role="table" aria-label="Lista de pacotes">
                    <div className="pk-row head" role="row">
                      <span role="columnheader">Nº</span><span role="columnheader">Tempo</span><span role="columnheader">Origem</span><span role="columnheader">Destino</span><span role="columnheader">Protocolo</span><span role="columnheader">Tam.</span><span role="columnheader">Info</span>
                    </div>
                    {visible.map((p) => (
                      <button
                        key={p.no}
                        type="button"
                        role="row"
                        className={`pk-row proto-${p.protocol.toLowerCase()}${p.no === selected ? ' on' : ''}${highlight?.(p) ? ' suspect' : ''}${p.blocked ? ' blocked' : ''}`}
                        onClick={() => setSelected(p.no)}
                      >
                        <span>{p.no}</span>
                        <span>{(p.t_ms / 1000).toFixed(3)}</span>
                        <span title={hostLabel(p.src, result.hosts)}>{p.src}</span>
                        <span title={hostLabel(p.dst, result.hosts)}>{p.dst}</span>
                        <span>{p.protocol}</span>
                        <span>{p.length}</span>
                        <span>{p.blocked ? '⛔ bloqueado · ' : ''}{p.info}</span>
                      </button>
                    ))}
                    {visible.length === 0 && <p className="net-empty">Nenhum pacote combina com o filtro.</p>}
                  </div>
                  {pages > 1 && (
                    <div className="pk-pager">
                      <button type="button" className="opt-mini" disabled={page === 0} onClick={() => setPage((n) => n - 1)}><ChevronLeft size={13} /> Anterior</button>
                      <small>Página {page + 1} de {pages}</small>
                      <button type="button" className="opt-mini" disabled={page >= pages - 1} onClick={() => setPage((n) => n + 1)}>Próxima <ChevronRight size={13} /></button>
                    </div>
                  )}
                </section>

                {packet && (
                  <section className="net-card pk-detail">
                    <div className="net-card-head">
                      <h3>Pacote {packet.no}</h3>
                      {packet.ip && state.rules.length < MAX_RULES && (
                        <button type="button" className="opt-mini" onClick={() => state.addRule({ action: 'block', protocol: 'any', source: packet.ip!.src, destination: null, port: null, rate_per_s: null })}>
                          <Ban size={12} /> Bloquear a origem {packet.ip.src}
                        </button>
                      )}
                    </div>
                    <div className="pk-detail-grid">
                      <div className="pk-tree">
                        {packetLayers(packet).map((layer, i) => (
                          <details key={layer.title} open={i > 1}>
                            <summary>{layer.title}</summary>
                            <dl>{layer.fields.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
                          </details>
                        ))}
                      </div>
                      <pre className="pk-hex" aria-label="Bytes do pacote (hexadecimal e ASCII)">{hexDump(packet).join('\n')}</pre>
                    </div>
                  </section>
                )}

                <section className="net-card">
                  <div className="net-card-head"><h3>Estatísticas</h3></div>
                  <div className="pk-stats">
                    <div>
                      <h4>Pacotes por protocolo</h4>
                      {stats.map((s) => (
                        <button key={s.protocol} type="button" className="pk-bar" onClick={() => setFilter(s.protocol.toLowerCase())} title={`Filtrar ${s.protocol}`}>
                          <span>{s.protocol}</span><i style={{ width: `${(s.count / maxStat) * 100}%` }} /><b>{s.count}</b>
                        </button>
                      ))}
                    </div>
                    <div>
                      <h4>Principais conversas</h4>
                      <table className="pk-compare">
                        <thead><tr><th>Endereço A</th><th>Endereço B</th><th>Pacotes</th><th>Bytes</th></tr></thead>
                        <tbody>
                          {talks.map((t) => (
                            <tr key={`${t.a}|${t.b}`} className="pk-talk" onClick={() => setFilter(t.a.includes(':') ? `eth.addr == ${t.a}` : `ip.addr == ${t.a} && ip.addr == ${t.b}`)}>
                              <td>{t.a}<small>{hostLabel(t.a, result.hosts)}</small></td><td>{t.b}<small>{hostLabel(t.b, result.hosts)}</small></td><td>{t.packets}</td><td>{t.bytes}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </section>

                <section className="net-card">
                  <div className="net-card-head">
                    <h3>3 · Defender: firewall</h3>
                    <small>{state.rules.length}/{MAX_RULES} regras · vale a primeira que combinar</small>
                  </div>
                  {state.rules.length === 0 && <p className="dock-note">Sem regras, tudo segue a política padrão. Dica: selecione um pacote suspeito e use “Bloquear a origem”.</p>}
                  {state.rules.map((rule, i) => <RuleRow key={i} rule={rule} index={i} total={state.rules.length} />)}
                  <div className="opt-actions">
                    <button type="button" className="opt-mini" disabled={state.rules.length >= MAX_RULES} onClick={() => state.addRule()}><Plus size={12} /> Regra</button>
                    <label className="opt-field pk-inline">
                      <span>Política padrão</span>
                      <select value={state.defaultPolicy} onChange={(e) => state.setDefaultPolicy(e.target.value as 'allow' | 'block')}>
                        <option value="allow">Permitir o resto</option>
                        <option value="block">Bloquear o resto</option>
                      </select>
                    </label>
                    <label className="pk-check" title="Defesa de camada 2: o ESP32 ignora respostas ARP que mudem o MAC do roteador">
                      <input type="checkbox" checked={state.staticArp} onChange={(e) => state.setStaticArp(e.target.checked)} /> ARP estático no ESP32
                    </label>
                  </div>
                  <button type="button" className="opt-run" disabled={busy} onClick={() => void state.recapture()}>
                    <RotateCcw size={14} /> {state.busy === 'Aplicando regras…' ? 'Aplicando…' : 'Aplicar e capturar de novo'}{rulesChanged ? ' · regras alteradas' : ''}
                  </button>
                </section>

                <section className="net-card">
                  <div className="net-card-head"><h3>Antes × depois</h3><small>mesma semente, sem e com as regras</small></div>
                  <MetricsCompare before={result.without_rules} after={result.metrics} />
                  {arpNote && (
                    <div className="opt-warn-box">
                      O tráfego continua desviado: regras de firewall olham IP e porta, mas o ARP spoofing acontece na camada 2 (endereços MAC), antes do IP. Ative <b>ARP estático no ESP32</b> e capture de novo.
                    </div>
                  )}
                  {result.metrics.false_positive_rate > 0 && (
                    <div className="opt-warn-box">{result.metrics.legit_blocked} pacote(s) legítimo(s) bloqueado(s). Revise a política padrão e a ordem das regras: libere antes o que a casa precisa (celular, API, DNS, NTP).</div>
                  )}
                </section>

                <details className="net-card pk-glossary">
                  <summary><h3>Glossário</h3></summary>
                  <dl>{GLOSSARY.map(([term, text]) => <div key={term}><dt>{term}</dt><dd>{text}</dd></div>)}</dl>
                </details>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
