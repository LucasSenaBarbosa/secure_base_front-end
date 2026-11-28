import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Cada lição de firmware gravada na placa simulada, exercitada como o "Experimente"
// da tela pede. O simulador roda num setInterval próprio; com relógio falso o teste
// é rápido e determinístico.
type Store = typeof import('./store');
type Notices = typeof import('./notifications');
let store: Store;
let notices: Notices;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  store = await import('./store');
  notices = await import('./notifications');
  await vi.advanceTimersByTimeAsync(2000);
});

afterAll(() => {
  vi.useRealTimers();
});

const sim = () => store.useSim.getState();
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function until(check: () => boolean, timeout = 20000) {
  for (let t = 0; t < timeout; t += 50) {
    if (check()) return true;
    await wait(50);
  }
  return check();
}

async function flash(id: string) {
  sim().flash(id);
  expect(await until(() => sim().firmwareId === id && sim().board === 'running', 20000)).toBe(true);
  await wait(300);
}

async function click(btn: 'L' | 'R', ms = 140) {
  sim().pressButton(btn, true);
  await wait(ms);
  sim().pressButton(btn, false);
  await wait(400);
}

const printed = (text: string) => sim().serial.some((line) => line.text.includes(text));
const lcd0 = () => sim().act.lcd[0].trim();

describe('lições de firmware na placa simulada', () => {
  it('01 · LED piscante alterna o LED e escreve no serial', async () => {
    await flash('blink');
    const seen = new Set<number>();
    for (let i = 0; i < 60; i++) { seen.add(sim().act.led); await wait(50); }
    expect(seen).toEqual(new Set([0, 255]));
    expect(printed('LED ON') && printed('LED OFF')).toBe(true);
  });

  it('02 · LED respiração varia o brilho por PWM', async () => {
    await flash('breathing');
    const seen = new Set<number>();
    for (let i = 0; i < 60; i++) { seen.add(sim().act.led); await wait(50); }
    expect(seen.size).toBeGreaterThan(10);
    expect(Math.max(...seen)).toBeLessThanOrEqual(255);
  });

  it('03 · botão esquerdo liga e desliga a luminária; o direito só informa', async () => {
    await flash('lamp');
    expect(sim().act.led).toBe(0);
    await click('L');
    expect(sim().act.led).toBe(255);
    await click('L');
    expect(sim().act.led).toBe(0);
    await click('R');
    expect(printed('Botao direito')).toBe(true);
  });

  it('04 · PIR acende a luz enquanto o visitante passa', async () => {
    await flash('pir');
    sim().walkVisitor();
    expect(await until(() => sim().sensors.pir && sim().act.led === 255)).toBe(true);
    expect(await until(() => sim().env.personT === null && !sim().sensors.pir && sim().act.led === 0, 30000)).toBe(true);
  });

  it('05 · buzzer toca uma música em cada botão', async () => {
    await flash('music');
    await click('L');
    expect(printed('Parabens')).toBe(true);
    expect(await until(() => sim().act.buzzer > 0, 2000)).toBe(true);
    // Durante a música o firmware ignora novos toques (toneBusy); espera ela acabar.
    await wait(15000);
    await click('R');
    expect(printed('Ode a alegria')).toBe(true);
  });

  it('06 · botões abrem e fecham porta e janela', async () => {
    await flash('servo');
    const door = sim().act.door;
    await click('L');
    expect(sim().act.door).not.toBe(door);
    expect(await until(() => Math.abs(sim().act.doorPos - sim().act.door) < 2, 5000)).toBe(true);
    const win = sim().act.window;
    await click('R');
    expect(sim().act.window).not.toBe(win);
  });

  it('07 · ventilador troca a velocidade e o sentido', async () => {
    await flash('fan');
    await click('L');
    expect(sim().act.fanPwm).toBe(110);
    await click('L');
    expect(sim().act.fanPwm).toBe(180);
    await click('R');
    expect(sim().act.fanPwm).toBe(-180);
    expect(await until(() => sim().act.fanRpm < -100, 8000)).toBe(true);
  });

  it('08 · LCD mostra o tempo desde o boot e o botão direito apaga a luz de fundo', async () => {
    await flash('lcd');
    expect(lcd0()).toBe('hello');
    const before = sim().act.lcd[1];
    await wait(2500);
    expect(sim().act.lcd[1]).not.toBe(before);
    expect(sim().act.backlight).toBe(true);
    await click('R');
    expect(sim().act.backlight).toBe(false);
  });

  it('09 · DHT11 mostra o clima no LCD e liga o ventilador a partir de 28 °C', async () => {
    await flash('dht');
    expect(lcd0()).toMatch(/^Temp: \d+ C$/);
    sim().setEnv({ heater: true, outdoorTemp: 40, speed: 20 });
    expect(await until(() => sim().sensors.dhtT >= 28 && sim().act.fanPwm === 200, 60000)).toBe(true);
    sim().setEnv({ heater: false, outdoorTemp: 24 });
    expect(await until(() => sim().sensors.dhtT < 28 && sim().act.fanPwm === 0, 120000)).toBe(true);
    sim().setEnv({ speed: 5 });
  });

  it('10 · luz RGB troca de efeito e apaga', async () => {
    await flash('rgb');
    await click('L');
    expect(new Set(sim().act.rgb).size).toBe(1);
    expect(sim().act.rgb[0].toLowerCase()).not.toBe('#000000');
    await click('R');
    expect(sim().act.rgb.every((c) => c.toLowerCase() === '#000000')).toBe(true);
  });

  it('11 · chuva fecha a janela e ela reabre quando o sensor seca', async () => {
    await flash('steam');
    expect(lcd0()).toBe('Tempo seco');
    sim().setEnv({ rain: 1 });
    expect(await until(() => lcd0() === 'Chovendo!' && sim().act.window === 0, 20000)).toBe(true);
    sim().setEnv({ rain: 0 });
    store.useSim.setState((s) => ({ sensors: { ...s.sensors, steamWater: 0 } }));
    expect(await until(() => lcd0() === 'Tempo seco' && sim().act.window === 180, 60000)).toBe(true);
  });

  it('12 · alarme de gás dispara sirene, ventilação e notificação', async () => {
    await flash('gas');
    notices.useNotices.getState().clear();
    sim().setEnv({ gasLeak: 0.8 });
    expect(await until(() => sim().sensors.gasDetected, 30000)).toBe(true);
    await wait(300);
    expect(lcd0()).toBe('Perigo! Gas');
    expect(sim().act.fanPwm).toBe(255);
    expect(sim().act.buzzer).toBeGreaterThan(0);
    expect(notices.useNotices.getState().items[0]).toMatchObject({ level: 'alert', title: 'Vazamento de gás' });
    sim().setEnv({ gasLeak: 0 });
    expect(await until(() => !sim().sensors.gasDetected && lcd0() === 'Ar seguro', 60000)).toBe(true);
    expect(notices.useNotices.getState().items[0]).toMatchObject({ level: 'ok', title: 'Gás dissipado' });
  });

  it('13 · acesso por cartão RFID e por senha Morse', async () => {
    await flash('access');
    sim().tapCard('DE AD 42 00');
    expect(await until(() => lcd0() === 'Acesso negado', 3000)).toBe(true);
    expect(sim().act.door).toBe(0);
    await wait(3500);
    sim().tapCard('4A 91 2F 7C');
    expect(await until(() => lcd0() === 'Acesso liberado' && sim().act.door === 180, 3000)).toBe(true);
    await wait(3500);
    // Senha .--. : curto, longo, longo, curto e confirma no direito.
    for (const ms of [140, 520, 520, 140]) await click('L', ms);
    await click('R');
    expect(lcd0()).toBe('Senha correta');
    expect(sim().act.door).toBe(180);
  });

  it('o terminal serial aceita "reset" e UIDs de cartão', async () => {
    await flash('access');
    sim().serialSend('B3 05 E8 16');
    expect(await until(() => lcd0() === 'Acesso liberado', 3000)).toBe(true);
    sim().serialSend('qualquer coisa');
    expect(sim().serial[sim().serial.length - 1]?.kind).toBe('warn');
    sim().serialSend('reset');
    expect(sim().board).toBe('booting');
    expect(await until(() => sim().board === 'running', 15000)).toBe(true);
  });
});
