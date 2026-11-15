import { describe, expect, it } from 'vitest';
import { SASH_OPEN_RAD, TILT_OPEN_RAD, advanceRotor, dampAngle, hornAngle, sashAngle, servoFraction, shortestAngle, tiltAngle } from './motion';

describe('servoFraction', () => {
  it('converte graus do servo em fração limitada', () => {
    expect(servoFraction(0)).toBe(0);
    expect(servoFraction(90)).toBe(0.5);
    expect(servoFraction(180)).toBe(1);
    expect(servoFraction(-20)).toBe(0);
    expect(servoFraction(400)).toBe(1);
    expect(servoFraction(Number.NaN)).toBe(0);
  });
});

describe('ângulos das janelas', () => {
  it('fechada em 0° e aberta no limite em 180°', () => {
    expect(sashAngle(0)).toBe(0);
    expect(sashAngle(180)).toBeCloseTo(SASH_OPEN_RAD);
    expect(tiltAngle(0)).toBeCloseTo(0);
    expect(tiltAngle(180)).toBeCloseTo(-TILT_OPEN_RAD);
  });

  it('o braço do servo acompanha o eixo de 0 a 180°', () => {
    expect(hornAngle(90)).toBeCloseTo(Math.PI / 2);
    expect(hornAngle(180)).toBeCloseTo(Math.PI);
  });
});

describe('dampAngle', () => {
  it('gira pelo caminho mais curto ao cruzar ±π', () => {
    // Do rumo de chegada (−2,0 rad) para a porta (π): o giro curto tem ~1,14 rad.
    expect(shortestAngle(-2.004, Math.PI)).toBeCloseTo(-(2 * Math.PI - Math.PI - 2.004), 3);
    const next = dampAngle(-2.004, Math.PI, 6, 0.016);
    expect(next).toBeLessThan(-2.004);
  });

  it('converge para o alvo e independe da taxa de quadros', () => {
    let a60 = 0;
    for (let i = 0; i < 60; i += 1) a60 = dampAngle(a60, 1, 6, 1 / 60);
    let a144 = 0;
    for (let i = 0; i < 144; i += 1) a144 = dampAngle(a144, 1, 6, 1 / 144);
    expect(a144).toBeCloseTo(a60, 6);
    expect(a60).toBeGreaterThan(0.99);
  });
});

describe('advanceRotor', () => {
  it('fica parado com rotação zero (ventilador desligado)', () => {
    expect(advanceRotor(1.2, 0, 0.016, 0.05)).toBeCloseTo(1.2);
  });

  it('gira o mesmo ângulo em 60 Hz e em 144 Hz', () => {
    let at60 = 0;
    for (let i = 0; i < 60; i += 1) at60 = advanceRotor(at60, 600, 1 / 60, 0.05);
    let at144 = 0;
    for (let i = 0; i < 144; i += 1) at144 = advanceRotor(at144, 600, 1 / 144, 0.05);
    expect(at144).toBeCloseTo(at60, 6);
  });

  it('mantém o ângulo em [0, 2π) mesmo com rotação reversa', () => {
    const forward = advanceRotor(6.2, 6200, 1, 1);
    const reverse = advanceRotor(0.1, -6200, 1, 1);
    for (const angle of [forward, reverse]) {
      expect(angle).toBeGreaterThanOrEqual(0);
      expect(angle).toBeLessThan(Math.PI * 2);
    }
  });
});
