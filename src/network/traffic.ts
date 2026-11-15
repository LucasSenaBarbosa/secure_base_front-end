/**
 * Lógica pura do analisador de pacotes: filtro de exibição, estatísticas,
 * camadas do pacote e visão hexadecimal. Sem React e sem `eval`.
 *
 * Filtro de exibição — subconjunto da sintaxe dos analisadores de pacotes:
 * - protocolos: arp, dns, ntp, tcp, udp, http, tls, mqtt, ip
 * - campos: ip.src, ip.dst, ip.addr, tcp.port, tcp.srcport, tcp.dstport, udp.port,
 *   tcp.flags.syn, tcp.flags.ack, tcp.flags.rst, tcp.flags.fin, http.request.method,
 *   http.request.uri, http.response.code, frame.len, eth.src, eth.dst, eth.addr,
 *   arp.opcode (1 = pedido, 2 = resposta), arp.src.hw_mac, arp.src.proto_ipv4, dns.qry.name
 * - operadores: == != > < >= <= && || ! (também and, or, not) e parênteses
 * - valores: números, "texto", IPs (e redes CIDR com == / !=), MACs, true/false
 * Campos com dois valores (ip.addr, tcp.port…): `==` vale se algum bate; `!=` se nenhum bate.
 * Um campo ausente no pacote torna a comparação falsa.
 */

import type { CapturedPacket } from './trafficTypes';

type Value = string | number | boolean;

const PROTOCOLS: Record<string, (p: CapturedPacket) => boolean> = {
  arp: (p) => p.arp !== null,
  dns: (p) => p.dns !== null,
  ntp: (p) => p.protocol === 'NTP',
  tcp: (p) => p.tcp !== null,
  udp: (p) => p.udp !== null,
  http: (p) => p.http !== null,
  tls: (p) => p.protocol === 'TLS',
  mqtt: () => false,
  ip: (p) => p.ip !== null,
};

const opcode = (p: CapturedPacket) => (p.arp ? (p.arp.opcode === 'request' ? 1 : 2) : null);
const list = (...values: (Value | null | undefined)[]) => values.filter((v): v is Value => v !== null && v !== undefined);

const FIELDS: Record<string, (p: CapturedPacket) => Value[]> = {
  'ip.src': (p) => list(p.ip?.src),
  'ip.dst': (p) => list(p.ip?.dst),
  'ip.addr': (p) => list(p.ip?.src, p.ip?.dst),
  'tcp.port': (p) => list(p.tcp?.src_port, p.tcp?.dst_port),
  'tcp.srcport': (p) => list(p.tcp?.src_port),
  'tcp.dstport': (p) => list(p.tcp?.dst_port),
  'udp.port': (p) => list(p.udp?.src_port, p.udp?.dst_port),
  'tcp.flags.syn': (p) => list(p.tcp ? Number(p.tcp.syn) : null),
  'tcp.flags.ack': (p) => list(p.tcp ? Number(p.tcp.ack) : null),
  'tcp.flags.rst': (p) => list(p.tcp ? Number(p.tcp.rst) : null),
  'tcp.flags.fin': (p) => list(p.tcp ? Number(p.tcp.fin) : null),
  'http.request.method': (p) => list(p.http?.method),
  'http.request.uri': (p) => list(p.http?.uri),
  'http.response.code': (p) => list(p.http?.status),
  'frame.len': (p) => [p.length],
  'eth.src': (p) => [p.eth.src],
  'eth.dst': (p) => [p.eth.dst],
  'eth.addr': (p) => [p.eth.src, p.eth.dst],
  'arp.opcode': (p) => list(opcode(p)),
  'arp.src.hw_mac': (p) => list(p.arp?.sender_mac),
  'arp.src.proto_ipv4': (p) => list(p.arp?.sender_ip),
  'dns.qry.name': (p) => list(p.dns?.query),
};

export const FILTER_FIELDS = Object.keys(FIELDS);
export const FILTER_PROTOCOLS = Object.keys(PROTOCOLS);

type Token = { kind: 'op' | 'word' | 'string' | 'paren'; text: string; at: number };
type Op = '==' | '!=' | '>' | '<' | '>=' | '<=';

export type FilterResult =
  | { ok: true; test: (packet: CapturedPacket) => boolean }
  | { ok: false; error: string };

class FilterError extends Error {}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (/\s/.test(c)) { i += 1; continue; }
    if (c === '(' || c === ')') { tokens.push({ kind: 'paren', text: c, at: i }); i += 1; continue; }
    const two = source.slice(i, i + 2);
    if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) { tokens.push({ kind: 'op', text: two, at: i }); i += 2; continue; }
    if (c === '>' || c === '<' || c === '!') { tokens.push({ kind: 'op', text: c, at: i }); i += 1; continue; }
    if (c === '"') {
      const end = source.indexOf('"', i + 1);
      if (end < 0) throw new FilterError(`Aspas sem fechamento na posição ${i + 1}.`);
      tokens.push({ kind: 'string', text: source.slice(i + 1, end), at: i });
      i = end + 1;
      continue;
    }
    const match = /^[A-Za-z0-9_.:/-]+/.exec(source.slice(i));
    if (!match) throw new FilterError(`Caractere inesperado "${c}" na posição ${i + 1}.`);
    const word = match[0];
    const lower = word.toLowerCase();
    if (lower === 'and') tokens.push({ kind: 'op', text: '&&', at: i });
    else if (lower === 'or') tokens.push({ kind: 'op', text: '||', at: i });
    else if (lower === 'not') tokens.push({ kind: 'op', text: '!', at: i });
    else tokens.push({ kind: 'word', text: word, at: i });
    i += word.length;
  }
  return tokens;
}

function ipToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    n = n * 256 + Number(part);
  }
  return n;
}

function parseValue(token: Token): Value | { cidr: [number, number] } {
  if (token.kind === 'string') return token.text;
  const text = token.text;
  if (text === 'true') return 1;
  if (text === 'false') return 0;
  if (/^\d+$/.test(text)) return Number(text);
  const cidr = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(text);
  if (cidr) {
    const base = ipToInt(cidr[1]);
    const bits = Number(cidr[2]);
    if (base === null || bits > 32) throw new FilterError(`Rede inválida: ${text}.`);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return { cidr: [(base & mask) >>> 0, mask] };
  }
  return text;
}

function equals(actual: Value, expected: Value | { cidr: [number, number] }): boolean {
  if (typeof expected === 'object') {
    const n = typeof actual === 'string' ? ipToInt(actual) : null;
    return n !== null && ((n & expected.cidr[1]) >>> 0) === expected.cidr[0];
  }
  if (typeof actual === 'number' && typeof expected === 'number') return actual === expected;
  return String(actual).toLowerCase() === String(expected).toLowerCase();
}

function compare(op: Op, values: Value[], expected: Value | { cidr: [number, number] }): boolean {
  if (!values.length) return false;
  if (op === '==') return values.some((v) => equals(v, expected));
  if (op === '!=') return !values.some((v) => equals(v, expected));
  if (typeof expected !== 'number') throw new FilterError(`O operador ${op} só compara números.`);
  return values.some((v) => typeof v === 'number' && (
    op === '>' ? v > expected : op === '<' ? v < expected : op === '>=' ? v >= expected : v <= expected
  ));
}

type Node = (p: CapturedPacket) => boolean;

function parse(tokens: Token[]): Node {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const orExpr = (): Node => {
    let left = andExpr();
    while (peek()?.kind === 'op' && peek().text === '||') {
      next();
      const right = andExpr();
      const l = left;
      left = (p) => l(p) || right(p);
    }
    return left;
  };
  const andExpr = (): Node => {
    let left = notExpr();
    while (peek()?.kind === 'op' && peek().text === '&&') {
      next();
      const right = notExpr();
      const l = left;
      left = (p) => l(p) && right(p);
    }
    return left;
  };
  const notExpr = (): Node => {
    if (peek()?.kind === 'op' && peek().text === '!') {
      next();
      const inner = notExpr();
      return (p) => !inner(p);
    }
    return primary();
  };
  const primary = (): Node => {
    const token = next();
    if (!token) throw new FilterError('O filtro terminou antes do esperado.');
    if (token.kind === 'paren' && token.text === '(') {
      const inner = orExpr();
      const close = next();
      if (!close || close.text !== ')') throw new FilterError('Falta fechar um parêntese.');
      return inner;
    }
    if (token.kind !== 'word') throw new FilterError(`"${token.text}" inesperado na posição ${token.at + 1}.`);
    const name = token.text.toLowerCase();
    const op = peek();
    if (op?.kind === 'op' && ['==', '!=', '>', '<', '>=', '<='].includes(op.text)) {
      const field = FIELDS[name];
      if (!field) throw new FilterError(`Campo desconhecido: ${token.text}.`);
      next();
      const valueToken = next();
      if (!valueToken || (valueToken.kind !== 'word' && valueToken.kind !== 'string')) {
        throw new FilterError(`Falta o valor depois de ${op.text}.`);
      }
      const expected = parseValue(valueToken);
      const operator = op.text as Op;
      if (operator !== '==' && operator !== '!=' && typeof expected !== 'number') {
        throw new FilterError(`O operador ${operator} só compara números.`);
      }
      return (p) => compare(operator, field(p), expected);
    }
    if (PROTOCOLS[name]) return PROTOCOLS[name];
    if (FIELDS[name]) {
      const field = FIELDS[name];
      return (p) => field(p).some((v) => v !== 0 && v !== '');
    }
    throw new FilterError(`Protocolo ou campo desconhecido: ${token.text}.`);
  };

  const node = orExpr();
  if (pos < tokens.length) throw new FilterError(`"${tokens[pos].text}" sobrando na posição ${tokens[pos].at + 1}.`);
  return node;
}

/** Compila o filtro de exibição; texto vazio mostra todos os pacotes. */
export function compileFilter(source: string): FilterResult {
  const text = source.trim();
  if (!text) return { ok: true, test: () => true };
  try {
    return { ok: true, test: parse(tokenize(text)) };
  } catch (error) {
    if (error instanceof FilterError) return { ok: false, error: error.message };
    throw error;
  }
}

export function applyFilter(packets: CapturedPacket[], source: string): { packets: CapturedPacket[]; error: string | null } {
  const filter = compileFilter(source);
  return filter.ok ? { packets: packets.filter(filter.test), error: null } : { packets, error: filter.error };
}

/** Pacotes por protocolo, do mais frequente ao menos. */
export function protocolStats(packets: CapturedPacket[]): { protocol: string; count: number }[] {
  const counts = new Map<string, number>();
  packets.forEach((p) => counts.set(p.protocol, (counts.get(p.protocol) ?? 0) + 1));
  return [...counts].map(([protocol, count]) => ({ protocol, count })).sort((a, b) => b.count - a.count || a.protocol.localeCompare(b.protocol));
}

export interface Conversation {
  a: string;
  b: string;
  packets: number;
  bytes: number;
}

/** Principais conversas (par de endereços, sem direção), da maior para a menor. */
export function conversations(packets: CapturedPacket[], limit = 8): Conversation[] {
  const map = new Map<string, Conversation>();
  for (const p of packets) {
    const [a, b] = [p.src, p.dst].sort();
    const key = `${a}|${b}`;
    const item = map.get(key) ?? { a, b, packets: 0, bytes: 0 };
    item.packets += 1;
    item.bytes += p.length;
    map.set(key, item);
  }
  return [...map.values()].sort((x, y) => y.packets - x.packets || x.a.localeCompare(y.a)).slice(0, limit);
}

/** Origens distintas vistas na captura (para o formulário de investigação). */
export function sourceAddresses(packets: CapturedPacket[]): string[] {
  const seen = new Set<string>();
  packets.forEach((p) => { if (p.ip) seen.add(p.ip.src); else if (p.arp) seen.add(p.arp.sender_ip); });
  return [...seen].sort((a, b) => (ipToInt(a) ?? 0) - (ipToInt(b) ?? 0));
}

export interface Layer {
  title: string;
  fields: [string, string][];
}

/** Camadas do pacote para a árvore de detalhes. */
export function packetLayers(p: CapturedPacket): Layer[] {
  const layers: Layer[] = [
    { title: `Quadro ${p.no}: ${p.length} bytes`, fields: [['Tempo', `${(p.t_ms / 1000).toFixed(3)} s`], ['Protocolos', p.protocol]] },
    { title: `Ethernet II, ${p.eth.src} → ${p.eth.dst}`, fields: [['Origem (MAC)', p.eth.src], ['Destino (MAC)', p.eth.dst]] },
  ];
  if (p.arp) {
    layers.push({
      title: `ARP (${p.arp.opcode === 'request' ? 'pedido' : 'resposta'})`,
      fields: [
        ['Opcode', p.arp.opcode === 'request' ? '1 (pedido)' : '2 (resposta)'],
        ['MAC do remetente', p.arp.sender_mac], ['IP do remetente', p.arp.sender_ip],
        ['MAC do alvo', p.arp.target_mac], ['IP do alvo', p.arp.target_ip],
      ],
    });
  }
  if (p.ip) layers.push({ title: `IPv4, ${p.ip.src} → ${p.ip.dst}`, fields: [['Origem', p.ip.src], ['Destino', p.ip.dst], ['TTL', String(p.ip.ttl)]] });
  if (p.tcp) {
    const flags = (['syn', 'ack', 'rst', 'fin'] as const).filter((f) => p.tcp![f]).map((f) => f.toUpperCase()).join(', ') || 'nenhuma';
    layers.push({ title: `TCP, ${p.tcp.src_port} → ${p.tcp.dst_port}`, fields: [['Porta de origem', String(p.tcp.src_port)], ['Porta de destino', String(p.tcp.dst_port)], ['Flags', flags]] });
  }
  if (p.udp) layers.push({ title: `UDP, ${p.udp.src_port} → ${p.udp.dst_port}`, fields: [['Porta de origem', String(p.udp.src_port)], ['Porta de destino', String(p.udp.dst_port)]] });
  if (p.http) {
    const fields: [string, string][] = [];
    if (p.http.method) fields.push(['Método', p.http.method], ['URI', p.http.uri ?? '']);
    if (p.http.status !== null) fields.push(['Status', String(p.http.status)]);
    layers.push({ title: 'HTTP', fields });
  }
  if (p.dns) layers.push({ title: 'DNS', fields: [['Consulta', p.dns.query], ['Resposta', p.dns.answer ?? '—']] });
  if (p.protocol === 'TLS') layers.push({ title: 'TLS (conteúdo cifrado)', fields: [['Dados', p.info]] });
  return layers;
}

const macBytes = (mac: string) => mac.split(':').map((h) => parseInt(h, 16) || 0);
const ipBytes = (ip: string) => ip.split('.').map((n) => Number(n) & 255);
const port = (n: number) => [(n >> 8) & 255, n & 255];

/** Bytes simplificados e determinísticos do pacote, montados a partir dos campos. */
export function packetBytes(p: CapturedPacket): number[] {
  const bytes = [...macBytes(p.eth.dst), ...macBytes(p.eth.src), ...(p.arp ? [0x08, 0x06] : [0x08, 0x00])];
  if (p.arp) {
    bytes.push(0, 1, 8, 0, 6, 4, 0, p.arp.opcode === 'request' ? 1 : 2,
      ...macBytes(p.arp.sender_mac), ...ipBytes(p.arp.sender_ip), ...macBytes(p.arp.target_mac), ...ipBytes(p.arp.target_ip));
  } else if (p.ip) {
    const proto = p.tcp ? 6 : 17;
    bytes.push(0x45, 0, ...port(Math.min(p.length - 14, 0xffff)), 0, 0, 0x40, 0, p.ip.ttl & 255, proto, 0, 0, ...ipBytes(p.ip.src), ...ipBytes(p.ip.dst));
    if (p.tcp) {
      const flags = (p.tcp.fin ? 1 : 0) | (p.tcp.syn ? 2 : 0) | (p.tcp.rst ? 4 : 0) | (p.tcp.ack ? 16 : 0);
      bytes.push(...port(p.tcp.src_port), ...port(p.tcp.dst_port), 0, 0, 0, 1, 0, 0, 0, p.tcp.ack ? 1 : 0, 0x50, flags, 0xfa, 0xf0, 0, 0, 0, 0);
    } else if (p.udp) {
      bytes.push(...port(p.udp.src_port), ...port(p.udp.dst_port), ...port(Math.max(8, p.length - 34)), 0, 0);
    }
    const payload = p.http?.method ? `${p.http.method} ${p.http.uri} HTTP/1.1\r\n` : p.http?.status ? `HTTP/1.1 ${p.http.status}\r\n` : p.dns ? p.dns.query : '';
    for (const ch of payload) bytes.push(ch.charCodeAt(0) & 255);
  }
  const size = Math.min(p.length, 256);
  while (bytes.length < size) bytes.push(0);
  return bytes.slice(0, size);
}

/** Linhas no formato "0000  45 00 …  E..." (16 bytes por linha). */
export function hexDump(p: CapturedPacket): string[] {
  const bytes = packetBytes(p);
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.slice(i, i + 16);
    const hex = row.map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47, ' ');
    const ascii = row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${i.toString(16).padStart(4, '0')}  ${hex}  ${ascii}`);
  }
  return lines;
}
