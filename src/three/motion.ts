/**
 * Regras puras das animações das casas (sem three.js), para que v1 e v2 usem os
 * mesmos ângulos e possam ser testadas. Posições de servo vêm do simulador em graus
 * (0 = fechado, 180 = aberto).
 */

const TAU = Math.PI * 2;
const deg = (d: number) => (d * Math.PI) / 180;

/** Abertura máxima da folha lateral da casa v1 (dobradiça vertical). */
export const SASH_OPEN_RAD = deg(75);
/** Abertura máxima da janela basculante da casa v2 (dobradiça no topo). */
export const TILT_OPEN_RAD = deg(35);

/** Fração de abertura do servo, limitada a [0, 1]. */
export function servoFraction(positionDeg: number): number {
  if (!Number.isFinite(positionDeg)) return 0;
  return Math.min(1, Math.max(0, positionDeg / 180));
}

/** Ângulo do braço (horn) do servo: acompanha o eixo do servo, 0 a 180°. */
export function hornAngle(positionDeg: number): number {
  return servoFraction(positionDeg) * Math.PI;
}

/** Folha lateral da v1: gira em Y para fora da parede (+x). */
export function sashAngle(positionDeg: number): number {
  return servoFraction(positionDeg) * SASH_OPEN_RAD;
}

/** Basculante da v2: gira em X; ângulo negativo projeta a parte de baixo para fora (+z). */
export function tiltAngle(positionDeg: number): number {
  return -servoFraction(positionDeg) * TILT_OPEN_RAD;
}

/** Diferença `to - from` normalizada para [-π, π): o menor giro entre dois ângulos. */
export function shortestAngle(from: number, to: number): number {
  const delta = (((to - from) % TAU) + TAU) % TAU;
  return delta >= Math.PI ? delta - TAU : delta;
}

/**
 * Amortecimento exponencial de um ângulo pelo caminho mais curto, independente da
 * taxa de quadros. `MathUtils.damp` interpola o número cru e, ao cruzar ±π, dava
 * quase uma volta inteira (ex.: o visitante girava ao parar na porta).
 */
export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  return current + shortestAngle(current, target) * (1 - Math.exp(-lambda * Math.max(0, dt)));
}

/**
 * Avança o ângulo do rotor do ventilador pelo tempo real (`dt` em segundos), de modo
 * que a velocidade não dependa da taxa de quadros. O resultado fica em [0, 2π): o
 * acumulador sem limite perdia precisão depois de muito tempo de simulação.
 * `visualScale` reduz a rotação real (milhares de rpm) a algo legível na tela.
 */
export function advanceRotor(angle: number, rpm: number, dt: number, visualScale: number): number {
  const next = angle + (rpm / 60) * TAU * visualScale * Math.max(0, dt);
  return ((next % TAU) + TAU) % TAU;
}
