import { CARDS, MORSE_PASSWORD } from './hardware';
import { useSim } from './store';
import type { Env, ModuleId, Settings } from './types';

/**
 * Roteiro que dispara, em sequência, cada automação do firmware 00 · Smart Home
 * na casa aberta (v1 ou v2): presença, RFID, senha Morse, campainha, chuva, calor,
 * gás e app. Cada passo age só pelo simulador (ambiente, cartões, botões e comandos
 * Wi-Fi), como uma pessoa faria no Laboratório.
 */

export interface DemoStep {
  id: string;
  title: string;
  /** O que observar na casa durante o passo. */
  hint: string;
  focus: ModuleId | 'home';
  /** Na maquete v2 o módulo fica dentro da casa: o passo liga o Raio-X para ele aparecer. */
  insideV2?: boolean;
  run(ctx: DemoCtx): Promise<void>;
}

export interface DemoCtx {
  sleep(ms: number): Promise<void>;
  /** Espera a condição ficar verdadeira (ou o tempo acabar); devolve se ela aconteceu. */
  until(check: () => boolean, timeoutMs: number): Promise<boolean>;
}

export class DemoAborted extends Error {
  constructor() {
    super('Demonstração interrompida');
  }
}

const sim = () => useSim.getState();

const AUTHORIZED_CARD = CARDS.find((c) => c.authorized)!.uid;
const UNKNOWN_CARD = CARDS.find((c) => !c.authorized)!.uid;

/** Toque curto vira ponto e longo vira traço (limite de 320 ms no firmware). */
const SHORT_MS = 140;
const LONG_MS = 520;

async function press(ctx: DemoCtx, btn: 'L' | 'R', ms: number) {
  sim().pressButton(btn, true);
  await ctx.sleep(ms);
  sim().pressButton(btn, false);
  await ctx.sleep(260);
}

const doorClosed = () => sim().act.doorPos < 4;

export const DEMO_STEPS: DemoStep[] = [
  {
    id: 'presence',
    title: 'Presença acende a luz',
    hint: 'O visitante entra no cone do PIR e o LED amarelo acende por 5 s.',
    focus: 'pir',
    async run(ctx) {
      sim().setUi({ sensorViz: true });
      sim().walkVisitor();
      await ctx.until(() => sim().sensors.pir, 9000);
      await ctx.until(() => sim().act.led > 0, 2000);
      await ctx.sleep(2500);
      sim().setUi({ sensorViz: false });
    },
  },
  {
    id: 'rfid-ok',
    title: 'Cartão autorizado abre a porta',
    hint: 'O cartão branco encosta no leitor RFID e a porta abre por 4 s.',
    focus: 'rfid',
    async run(ctx) {
      await ctx.until(doorClosed, 4000);
      sim().tapCard(AUTHORIZED_CARD);
      await ctx.until(() => sim().act.doorPos > 170, 4000);
      await ctx.until(doorClosed, 8000);
    },
  },
  {
    id: 'rfid-denied',
    title: 'Cartão desconhecido é negado',
    hint: 'O leitor lê o UID, o buzzer dá o bipe de erro e a porta fica fechada.',
    focus: 'rfid',
    async run(ctx) {
      sim().tapCard(UNKNOWN_CARD);
      await ctx.sleep(3200);
    },
  },
  {
    id: 'morse',
    title: `Senha Morse ${MORSE_PASSWORD} abre a porta`,
    hint: 'Botão esquerdo: curto é ponto, longo é traço. O direito confirma.',
    focus: 'btnL',
    async run(ctx) {
      await ctx.until(doorClosed, 4000);
      for (const symbol of MORSE_PASSWORD) await press(ctx, 'L', symbol === '.' ? SHORT_MS : LONG_MS);
      await ctx.sleep(400);
      await press(ctx, 'R', SHORT_MS);
      await ctx.until(() => sim().act.doorPos > 170, 4000);
      await ctx.until(doorClosed, 8000);
    },
  },
  {
    id: 'doorbell',
    title: 'Campainha',
    hint: 'Sem senha digitada, o botão direito toca a campainha no buzzer.',
    focus: 'buzzer',
    async run(ctx) {
      await press(ctx, 'R', SHORT_MS);
      await ctx.sleep(2200);
    },
  },
  {
    id: 'rain',
    title: 'Chuva fecha a janela',
    hint: 'O sensor de vapor molha, o firmware detecta chuva e o servo fecha a janela.',
    focus: 'steam',
    async run(ctx) {
      // Sensor seco antes de começar: o firmware só fecha a janela quando a chuva *começa*.
      useSim.setState((s) => ({ sensors: { ...s.sensors, steamWater: 0 } }));
      sim().sendCommand({ type: 'window', open: true });
      await ctx.until(() => sim().act.windowPos > 170, 3000);
      sim().setEnv({ rain: 0.85 });
      await ctx.until(() => sim().sensors.steamAdc > 1600, 9000);
      await ctx.until(() => sim().act.windowPos < 5, 4000);
      await ctx.sleep(1500);
      sim().setEnv({ rain: 0 });
    },
  },
  {
    id: 'heat',
    title: 'Calor liga o ventilador',
    hint: 'O aquecedor esquenta a casa; o DHT11 passa do limite e o ventilador gira.',
    focus: 'fan',
    async run(ctx) {
      const limit = sim().settings.fanTemp;
      sim().setEnv({ heater: true, speed: 20 });
      await ctx.until(() => sim().sensors.dhtT >= limit && Math.abs(sim().act.fanRpm) > 800, 15000);
      await ctx.sleep(2500);
      sim().setEnv({ heater: false });
      // A casa esfria e o automático desliga sozinho; assim o passo do gás começa sem ventilação.
      await ctx.until(() => sim().sensors.dhtT <= limit - 1 && Math.abs(sim().act.fanRpm) < 300, 12000);
    },
  },
  {
    id: 'gas',
    title: 'Vazamento de gás dispara o alarme',
    hint: 'O MQ-2 passa do limiar: sirene, LEDs em vermelho, janela aberta e ventilação no máximo.',
    focus: 'gas',
    insideV2: true,
    async run(ctx) {
      sim().setEnv({ gasLeak: 0.8 });
      await ctx.until(() => sim().sensors.gasDetected, 12000);
      await ctx.sleep(4000);
      sim().setEnv({ gasLeak: 0 });
      await ctx.until(() => !sim().sensors.gasDetected, 12000);
      await ctx.sleep(800);
    },
  },
  {
    id: 'app',
    title: 'Comandos do app pelo Wi-Fi',
    hint: 'O app liga a luz, muda a cor ambiente e escreve no LCD.',
    focus: 'home',
    async run(ctx) {
      sim().sendCommand({ type: 'fan', speed: 0 });
      sim().sendCommand({ type: 'led', on: true });
      sim().sendCommand({ type: 'rgb', mode: 'chase', color: '#2fb8ff' });
      sim().sendCommand({ type: 'lcd', text: 'Automacoes OK   Demo concluida' });
      await ctx.sleep(3500);
      sim().sendCommand({ type: 'led', on: false });
    },
  },
];

/** Automações que o roteiro precisa ligadas; os valores do usuário voltam no fim. */
const DEMO_SETTINGS: Partial<Settings> = {
  autoLight: true, autoFan: true, autoWindow: true, gasAlarm: true, rfidAccess: true, morseAccess: true,
};

export function makeCtx(signal: AbortSignal): DemoCtx {
  const sleep = (ms: number) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new DemoAborted());
    const id = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(id);
      reject(new DemoAborted());
    };
    signal.addEventListener('abort', stop, { once: true });
  });
  const until = async (check: () => boolean, timeoutMs: number) => {
    const end = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() >= end) return false;
      await sleep(100);
    }
    return true;
  };
  return { sleep, until };
}

export interface DemoHandlers {
  onStep(index: number): void;
  signal: AbortSignal;
  steps?: DemoStep[];
}

/**
 * Executa o roteiro. Grava o firmware 00 se outro estiver na placa, liga as
 * automações e, ao terminar ou ser interrompido, devolve ambiente e ajustes.
 */
export async function runAutomations({ onStep, signal, steps = DEMO_STEPS }: DemoHandlers): Promise<'done' | 'stopped'> {
  const ctx = makeCtx(signal);
  const before = sim();
  const savedSettings = { ...before.settings };
  const savedEnv: Partial<Env> = { speed: before.env.speed, heater: before.env.heater, rain: before.env.rain, gasLeak: before.env.gasLeak };
  const windowWasOpen = before.act.window > 90;
  const savedXray = before.ui.xray;
  try {
    if (before.firmwareId !== 'smart-home') before.flash('smart-home');
    await ctx.until(() => sim().board === 'running' && sim().firmwareId === 'smart-home', 15000);
    await ctx.sleep(400);
    sim().setSettings(DEMO_SETTINGS);
    sim().setEnv({ rain: 0, gasLeak: 0, heater: false });
    for (let i = 0; i < steps.length; i++) {
      onStep(i);
      const step = steps[i];
      sim().setUi({ xray: savedXray || (!!step.insideV2 && sim().ui.model === 'v2') });
      sim().focus(step.focus, true);
      await ctx.sleep(900);
      await step.run(ctx);
      await ctx.sleep(600);
    }
    return 'done';
  } catch (error) {
    if (error instanceof DemoAborted) return 'stopped';
    throw error;
  } finally {
    const s = sim();
    s.pressButton('L', false);
    s.pressButton('R', false);
    s.setEnv(savedEnv);
    s.setSettings(savedSettings);
    if (s.board === 'running' && s.firmwareId === 'smart-home') s.sendCommand({ type: 'window', open: windowWasOpen });
    s.setUi({ sensorViz: false, xray: savedXray });
    s.focus('home');
  }
}
