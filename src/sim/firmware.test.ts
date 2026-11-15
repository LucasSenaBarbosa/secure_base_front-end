import { describe, expect, it } from 'vitest';
import { autoFanStep, type AutoFanState } from './firmware';

const idle: AutoFanState = { on: false, armed: true };

describe('autoFanStep', () => {
  it('liga quando a casa esquenta e o automático está armado', () => {
    expect(autoFanStep(idle, true, false, true)).toEqual({ on: true, armed: false, changed: 'on' });
  });

  it('respeita o "desligar" manual enquanto a casa continua quente', () => {
    // O app desliga: o firmware zera `on` e mantém `armed = false`.
    let state: AutoFanState = { on: false, armed: false };
    for (let i = 0; i < 50; i += 1) {
      const next = autoFanStep(state, true, false, true);
      expect(next.on).toBe(false);
      state = next;
    }
  });

  it('rearma ao esfriar e volta a ligar no próximo aquecimento', () => {
    const cooled = autoFanStep({ on: false, armed: false }, false, true, true);
    expect(cooled).toEqual({ on: false, armed: true, changed: null });
    expect(autoFanStep(cooled, true, false, true).on).toBe(true);
  });

  it('desliga ao esfriar e avisa a mudança', () => {
    expect(autoFanStep({ on: true, armed: false }, false, true, true)).toEqual({ on: false, armed: true, changed: 'off' });
  });

  it('não liga na faixa de histerese (entre o limite e 1 °C abaixo)', () => {
    expect(autoFanStep(idle, false, false, true)).toEqual({ ...idle, changed: null });
  });

  it('com o automático desativado fica desligado e rearma para quando for reativado', () => {
    expect(autoFanStep({ on: true, armed: false }, true, false, false)).toEqual({ on: false, armed: true, changed: 'off' });
    expect(autoFanStep({ on: false, armed: true }, true, false, true).on).toBe(true);
  });
});
