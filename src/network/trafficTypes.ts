/** Contratos da API do analisador de pacotes (`/api/v1/homes/{home_id}/traffic-simulations`). */

export type TrafficScenario = 'port_scan' | 'brute_force' | 'fake_command' | 'syn_flood' | 'arp_spoof';
export type RequestedScenario = 'mystery' | TrafficScenario;
export type PacketProtocol = 'ARP' | 'DNS' | 'NTP' | 'TCP' | 'HTTP' | 'TLS';
export type RuleAction = 'allow' | 'block' | 'limit';
export type RuleProtocol = 'any' | 'tcp' | 'udp';
export type Policy = 'allow' | 'block';

export const SPOOFED = 'spoofed';

export interface TrafficScenarioInfo {
  id: TrafficScenario;
  label: string;
  description: string;
  hint: string;
  revealing_filter: string;
  defense: string;
}

export interface TrafficCatalog {
  model_version: string;
  notice: string;
  scenarios: TrafficScenarioInfo[];
}

export interface FirewallRule {
  action: RuleAction;
  protocol: RuleProtocol;
  source: string | null;
  destination: string | null;
  port: number | null;
  rate_per_s: number | null;
}

export interface TrafficSimulationRequest {
  scenario: RequestedScenario;
  intensity: number;
  seed: number | null;
  rules: FirewallRule[];
  default_policy: Policy;
  static_arp: boolean;
}

export interface CapturedPacket {
  no: number;
  t_ms: number;
  src: string;
  dst: string;
  protocol: PacketProtocol;
  length: number;
  info: string;
  eth: { src: string; dst: string };
  ip: { src: string; dst: string; ttl: number } | null;
  tcp: { src_port: number; dst_port: number; syn: boolean; ack: boolean; rst: boolean; fin: boolean } | null;
  udp: { src_port: number; dst_port: number } | null;
  http: { method: string | null; uri: string | null; status: number | null } | null;
  arp: { opcode: 'request' | 'reply'; sender_mac: string; sender_ip: string; target_mac: string; target_ip: string } | null;
  dns: { query: string; answer: string | null } | null;
  blocked: boolean;
}

export interface TrafficMetrics {
  attack_packets: number;
  attack_blocked: number;
  attack_blocked_rate: number;
  legit_packets: number;
  legit_blocked: number;
  false_positive_rate: number;
  heartbeat_ok: boolean;
  commands_ok: boolean;
  intercepted: boolean;
  overloaded_seconds: number;
}

export interface TrafficSimulationSummary {
  id: string;
  home_id: string;
  created_at: string;
  scenario: RequestedScenario;
  intensity: number;
  seed: number;
  rules: FirewallRule[];
  default_policy: Policy;
  static_arp: boolean;
  model_version: string;
  packet_count: number;
}

export interface TrafficSimulationDetail extends TrafficSimulationSummary {
  packets: CapturedPacket[];
  truncated: boolean;
  hosts: { ip: string; label: string }[];
  metrics: TrafficMetrics;
  without_rules: TrafficMetrics;
  notice: string;
}

export interface TrafficAnswer {
  correct: boolean;
  correct_attack: boolean;
  correct_attacker: boolean;
  attack: TrafficScenario;
  attack_label: string;
  attacker_ip: string;
  explanation: string;
  revealing_filter: string;
  defense: string;
}
