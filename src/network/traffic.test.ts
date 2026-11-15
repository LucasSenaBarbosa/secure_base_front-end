import { describe, expect, it } from 'vitest';
import { applyFilter, compileFilter, conversations, hexDump, packetLayers, protocolStats, sourceAddresses } from './traffic';
import type { CapturedPacket } from './trafficTypes';

const base = { blocked: false, ip: null, tcp: null, udp: null, http: null, arp: null, dns: null };
const tcp = (no: number, src: string, dst: string, sport: number, dport: number, flags: Partial<NonNullable<CapturedPacket['tcp']>> = {}, extra: Partial<CapturedPacket> = {}): CapturedPacket => ({
  ...base, no, t_ms: no * 10, src, dst, protocol: 'TCP', length: 60, info: '', eth: { src: '02:00:00:00:00:01', dst: '02:00:00:00:00:02' },
  ip: { src, dst, ttl: 64 }, tcp: { src_port: sport, dst_port: dport, syn: false, ack: false, rst: false, fin: false, ...flags }, ...extra,
});

const packets: CapturedPacket[] = [
  tcp(1, '192.168.0.44', '192.168.0.10', 50000, 22, { syn: true }),
  tcp(2, '192.168.0.10', '192.168.0.44', 22, 50000, { rst: true, ack: true }),
  tcp(3, '192.168.0.20', '192.168.0.10', 51000, 80, { ack: true }, { protocol: 'HTTP', length: 200, http: { method: 'GET', uri: '/cmd?door=open', status: null } }),
  tcp(4, '192.168.0.44', '192.168.0.10', 52000, 80, { ack: true }, { protocol: 'HTTP', length: 210, http: { method: 'POST', uri: '/login', status: null } }),
  tcp(5, '192.168.0.10', '192.168.0.44', 80, 52000, { ack: true }, { protocol: 'HTTP', http: { method: null, uri: null, status: 401 } }),
  {
    ...base, no: 6, t_ms: 60, src: '24:0a:c4:00:00:10', dst: 'ff:ff:ff:ff:ff:ff', protocol: 'ARP', length: 42, info: '',
    eth: { src: 'de:ad:be:ef:00:2c', dst: '24:0a:c4:00:00:10' },
    arp: { opcode: 'reply', sender_mac: 'de:ad:be:ef:00:2c', sender_ip: '192.168.0.1', target_mac: '24:0a:c4:00:00:10', target_ip: '192.168.0.10' },
  },
  {
    ...base, no: 7, t_ms: 70, src: '192.168.0.10', dst: '192.168.0.1', protocol: 'DNS', length: 82, info: '',
    eth: { src: '24:0a:c4:00:00:10', dst: '02:00:5e:00:00:01' }, ip: { src: '192.168.0.10', dst: '192.168.0.1', ttl: 64 },
    udp: { src_port: 53000, dst_port: 53 }, dns: { query: 'api.securebase.example', answer: null },
  },
];

const nos = (filter: string) => applyFilter(packets, filter).packets.map((p) => p.no);

describe('compileFilter', () => {
  it('filtro vazio mostra tudo', () => {
    expect(nos('')).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('filtra por protocolo', () => {
    expect(nos('arp')).toEqual([6]);
    expect(nos('http')).toEqual([3, 4, 5]);
    expect(nos('udp')).toEqual([7]);
    expect(nos('mqtt')).toEqual([]);
  });

  it('compara campos de IP, portas e flags', () => {
    expect(nos('tcp.flags.syn == 1 && tcp.flags.ack == 0')).toEqual([1]);
    expect(nos('ip.src == 192.168.0.44')).toEqual([1, 4]);
    expect(nos('ip.addr == 192.168.0.20')).toEqual([3]);
    expect(nos('tcp.port == 22')).toEqual([1, 2]);
    expect(nos('http.response.code == 401')).toEqual([5]);
    expect(nos('http.request.method == "POST"')).toEqual([4]);
    expect(nos('frame.len > 100')).toEqual([3, 4]);
    expect(nos('arp.src.proto_ipv4 == 192.168.0.1 && arp.opcode == 2')).toEqual([6]);
    expect(nos('dns.qry.name == "api.securebase.example"')).toEqual([7]);
  });

  it('aceita redes CIDR e trata != como "nenhum bate"', () => {
    expect(nos('ip.dst == 192.168.0.0/30')).toEqual([7]);
    expect(nos('http && ip.src != 192.168.0.20')).toEqual([4, 5]);
    expect(nos('ip.addr != 192.168.0.10')).toEqual([]);
  });

  it('respeita a precedência: ! antes de &&, && antes de ||', () => {
    expect(nos('arp || tcp.port == 22 && tcp.flags.syn == 1')).toEqual([1, 6]);
    expect(nos('(arp || tcp.port == 22) && tcp.flags.syn == 1')).toEqual([1]);
    expect(nos('!tcp && !arp')).toEqual([7]);
    expect(nos('not tcp and not arp')).toEqual([7]);
  });

  it('campo sozinho testa presença e valor verdadeiro', () => {
    expect(nos('tcp.flags.rst')).toEqual([2]);
  });

  it('explica expressões inválidas sem quebrar a lista', () => {
    for (const [filter, message] of [
      ['ip.foo == 1', /Campo desconhecido/],
      ['tcp.port ==', /Falta o valor/],
      ['(arp', /parêntese/],
      ['arp tcp', /sobrando/],
      ['http.request.method > "GET"', /só compara números/],
      ['ip.src == 300.1.1.1/40', /Rede inválida/],
      ['"aberto', /Aspas/],
      ['banana', /desconhecido/],
    ] as const) {
      const result = compileFilter(filter);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(message);
    }
    expect(applyFilter(packets, '(arp').packets).toHaveLength(packets.length);
  });
});

describe('estatísticas', () => {
  it('conta pacotes por protocolo', () => {
    expect(protocolStats(packets)).toEqual([
      { protocol: 'HTTP', count: 3 }, { protocol: 'TCP', count: 2 }, { protocol: 'ARP', count: 1 }, { protocol: 'DNS', count: 1 },
    ]);
  });

  it('agrupa conversas sem direção, da maior para a menor', () => {
    const top = conversations(packets);
    expect(top[0]).toEqual({ a: '192.168.0.10', b: '192.168.0.44', packets: 4, bytes: 60 + 60 + 210 + 60 });
    expect(conversations(packets, 1)).toHaveLength(1);
  });

  it('lista as origens vistas, em ordem numérica', () => {
    expect(sourceAddresses(packets)).toEqual(['192.168.0.1', '192.168.0.10', '192.168.0.20', '192.168.0.44']);
  });
});

describe('detalhes do pacote', () => {
  it('monta as camadas', () => {
    const titles = packetLayers(packets[3]).map((l) => l.title);
    expect(titles).toEqual(['Quadro 4: 210 bytes', 'Ethernet II, 02:00:00:00:00:01 → 02:00:00:00:00:02', 'IPv4, 192.168.0.44 → 192.168.0.10', 'TCP, 52000 → 80', 'HTTP']);
    expect(packetLayers(packets[5]).some((l) => l.title === 'ARP (resposta)')).toBe(true);
  });

  it('gera bytes determinísticos com o conteúdo legível', () => {
    const dump = hexDump(packets[3]);
    expect(dump).toEqual(hexDump(packets[3]));
    expect(dump[0].startsWith('0000  02 00 00 00 00 02 02 00 00 00 00 01 08 00')).toBe(true);
    // A coluna ASCII começa depois de "0000  " + 47 caracteres de hex + 2 espaços.
    expect(dump.map((line) => line.slice(55)).join('')).toContain('POST /login');
    expect(dump).toHaveLength(Math.ceil(210 / 16));
  });
});
