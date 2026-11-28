import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// O simulador anda num setInterval próprio; com relógio falso o roteiro inteiro
// (≈ 70 s de casa) roda em milissegundos e de forma determinística.
type Demo = typeof import('./autodemo');
type Store = typeof import('./store');
let demo: Demo;
let store: Store;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  store = await import('./store');
  demo = await import('./autodemo');
  await vi.advanceTimersByTimeAsync(2000);
});

afterAll(() => {
  vi.useRealTimers();
});

const sim = () => store.useSim.getState();

async function runAll(steps = demo.DEMO_STEPS) {
  const seen: number[] = [];
  const ctrl = new AbortController();
  const result = demo.runAutomations({ signal: ctrl.signal, onStep: (i) => seen.push(i), steps });
  return { seen, ctrl, result };
}

describe('roteiro de automações', () => {
  it('tem um passo para cada automação do firmware 00', () => {
    expect(demo.DEMO_STEPS.map((s) => s.id)).toEqual(['presence', 'rfid-ok', 'rfid-denied', 'morse', 'doorbell', 'rain', 'heat', 'gas', 'app']);
  });

  it('cada passo provoca a reação esperada na casa', async () => {
    const log: Record<string, boolean> = {};
    const watch = store.useSim.subscribe((s, p) => {
      if (s.act.led > 0 && s.sensors.pir) log.presence = true;
      if (s.sensors.rfid === '4A 91 2F 7C' && s.act.door > 90) log.rfid = true;
      if (s.act.lcd[0].startsWith('Acesso negado')) log.denied = true;
      if (s.act.lcd[0].startsWith('Senha correta')) log.morse = true;
      if (s.act.lcd[0].startsWith('Ding-dong')) log.bell = true;
      if (s.act.lcd[0].startsWith('Chovendo') && s.act.window < 90) log.rain = true;
      if (s.sensors.dhtT >= s.settings.fanTemp && s.act.fanPwm >= 200 && !s.sensors.gasDetected) log.heat = true;
      if (s.sensors.gasDetected && s.act.buzzer > 0 && p.act.window >= 0) log.gas = true;
      if (s.act.lcd[0].startsWith('Automacoes OK')) log.app = true;
    });
    const before = { ...sim().settings, autoFan: false };
    sim().setSettings({ autoFan: false });
    const { seen, result } = await runAll();
    await vi.advanceTimersByTimeAsync(200_000);
    await expect(result).resolves.toBe('done');
    watch();
    expect(seen).toEqual(demo.DEMO_STEPS.map((_, i) => i));
    expect(log).toEqual({ presence: true, rfid: true, denied: true, morse: true, bell: true, rain: true, heat: true, gas: true, app: true });
    // Ajustes e ambiente do usuário voltam ao fim.
    expect(sim().settings).toEqual(before);
    expect(sim().env).toMatchObject({ heater: false, rain: 0, gasLeak: 0 });
  });

  it('parar interrompe o roteiro e restaura o ambiente', async () => {
    const speed = sim().env.speed;
    const { ctrl, result } = await runAll();
    await vi.advanceTimersByTimeAsync(60_000);
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(100);
    await expect(result).resolves.toBe('stopped');
    expect(sim().env).toMatchObject({ speed, heater: false, rain: 0, gasLeak: 0 });
    expect(sim().sensors.btnL || sim().sensors.btnR).toBe(false);
  });

  it('grava o firmware 00 antes de começar quando outro está na placa', async () => {
    sim().flash('blink');
    await vi.advanceTimersByTimeAsync(6000);
    expect(sim().firmwareId).toBe('blink');
    const { seen, result } = await runAll(demo.DEMO_STEPS.slice(-1));
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(result).resolves.toBe('done');
    expect(sim().firmwareId).toBe('smart-home');
    expect(seen).toEqual([0]);
  });
});
