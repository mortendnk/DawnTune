/**
 * Biquad math.
 *
 * - {@link scaledCoefficients}/{@link designCoefficientBytes}: the bytes that go to the device. Exact port of
 *   Contour `WalkPlay.scaledCoefficients`/`computeIir` (= devicePEQ `computeIIRFilter`), RBJ at 96 kHz,
 *   shelves in the slope form (S = Q), LP/HP as plain RBJ passes.
 * - {@link biquad}/{@link responseDb}: display and optimizer, same formulas, selectable sample rate.
 *   Contour measured that the Dawn Pro 2 plays the registers at the stream rate (a 48 kHz measurement fits,
 *   96 kHz misses the LP by 10.8 dB), hence the 48 kHz default for display.
 */
import { jsRound, toInt32 } from './num';
import type { Band, FilterTypeName } from './types';
import { FilterType } from './types';

export const DESIGN_FS = 96_000;
export const DISPLAY_FS = 48_000;
const Q30 = 1073741824.0;
const TWO_PI = 6.283185307179586;

export class EncodeError extends Error {}

/** 2^30 × [b0, b1, b2, −a1, −a2] / a0 (not yet rounded). */
export function scaledCoefficients(freq: number, gainDb: number, q: number, type: FilterTypeName, rateHz = DESIGN_FS): number[] {
  const code = FilterType[type];
  const a = Math.sqrt(Math.pow(10, gainDb / 20));
  const w0 = (freq * TWO_PI) / rateHz;
  const s = Math.sin(w0);
  const c = Math.cos(w0);
  const alpha = s / (2 * q);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (code === FilterType.LS || code === FilterType.HS) {
    const sa = (s / 2) * Math.sqrt((a + 1 / a) * (1 / q - 1) + 2);
    const k = 2 * Math.sqrt(a) * sa;
    if (code === FilterType.LS) {
      b0 = a * (a + 1 - (a - 1) * c + k); b1 = 2 * a * (a - 1 - (a + 1) * c);
      b2 = a * (a + 1 - (a - 1) * c - k); a0 = a + 1 + (a - 1) * c + k;
      a1 = -2 * (a - 1 + (a + 1) * c); a2 = a + 1 + (a - 1) * c - k;
    } else {
      b0 = a * (a + 1 + (a - 1) * c + k); b1 = -2 * a * (a - 1 + (a + 1) * c);
      b2 = a * (a + 1 + (a - 1) * c - k); a0 = a + 1 - (a - 1) * c + k;
      a1 = 2 * (a - 1 - (a + 1) * c); a2 = a + 1 - (a - 1) * c - k;
    }
  } else if (code === FilterType.LP || code === FilterType.HP) {
    if (code === FilterType.LP) {
      b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2;
    } else {
      b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2;
    }
    a0 = 1 + alpha; a1 = -2 * c; a2 = 1 - alpha;
  } else {
    b0 = 1 + alpha * a; b1 = -2 * c; b2 = 1 - alpha * a;
    a0 = 1 + alpha / a; a1 = -2 * c; a2 = 1 - alpha / a;
  }
  return [(b0 / a0) * Q30, (b1 / a0) * Q30, (b2 / a0) * Q30, (-a1 / a0) * Q30, (-a2 / a0) * Q30];
}

const COEFF_NAMES = ['b0', 'b1', 'b2', '-a1', '-a2'];

/** Rounding like devicePEQ: b0..b2 with floor(x+0.5), −a1/−a2 with −floor(−x+0.5). */
function roundCoeff(i: number, v: number): number {
  return i < 3 ? jsRound(v) : -jsRound(-v);
}

/** Reason why these values cannot be encoded as signed Q30, otherwise null. */
export function q30Violation(freq: number, gainDb: number, q: number, type: FilterTypeName, rateHz = DESIGN_FS): string | null {
  const values = scaledCoefficients(freq, gainDb, q, type, rateHz);
  for (let i = 0; i < values.length; i++) {
    const v = values[i] as number;
    if (!Number.isFinite(v)) return 'Biquad has no finite/real solution';
    const k = roundCoeff(i, v);
    if (!(k >= -2147483648 && k <= 2147483647)) return `Coefficient ${COEFF_NAMES[i]}=${k} does not fit in signed Q30`;
  }
  return null;
}

/** The 20 coefficient bytes (5 × int32 LE, Q30). Throws {@link EncodeError} on overflow or without a real solution. */
export function designCoefficientBytes(freq: number, gainDb: number, q: number, type: FilterTypeName, rateHz = DESIGN_FS): Uint8Array {
  const violation = q30Violation(freq, gainDb, q, type, rateHz);
  if (violation) throw new EncodeError(violation);
  const values = scaledCoefficients(freq, gainDb, q, type, rateHz);
  const out = new Uint8Array(20);
  values.forEach((v, i) => {
    const n = toInt32(roundCoeff(i, v));
    out[i * 4] = n & 0xff;
    out[i * 4 + 1] = (n >> 8) & 0xff;
    out[i * 4 + 2] = (n >> 16) & 0xff;
    out[i * 4 + 3] = (n >> 24) & 0xff;
  });
  return out;
}

// ---- Display / optimizer ----------------------------------------------------------------------------------------

export interface Biquad { b0: number; b1: number; b2: number; a1: number; a2: number }

/** Normalized biquad (a0 = 1) of a band; null if it has no finite response. */
export function biquad(band: Band, fs = DISPLAY_FS): Biquad | null {
  const v = scaledCoefficients(band.freq, band.gain, band.q, band.type, fs).map((x) => x / Q30);
  if (!v.every(Number.isFinite)) return null;
  const [b0, b1, b2, na1, na2] = v as [number, number, number, number, number];
  return { b0, b1, b2, a1: -na1, a2: -na2 };
}

export function logFreqs(n: number, fMin = 20, fMax = 20000): Float64Array {
  const out = new Float64Array(n);
  const span = Math.log(fMax / fMin);
  for (let i = 0; i < n; i++) out[i] = fMin * Math.exp((span * i) / (n - 1));
  return out;
}

/** Log grid with precomputed cos(w), cos(2w). */
export class FreqGrid {
  readonly cosW: Float64Array;
  readonly cos2W: Float64Array;
  constructor(readonly freqs: Float64Array, readonly fs = DISPLAY_FS) {
    this.cosW = freqs.map((f) => Math.cos((TWO_PI * f) / fs));
    this.cos2W = freqs.map((f) => Math.cos((2 * TWO_PI * f) / fs));
  }
  get size(): number { return this.freqs.length; }
}

/** Adds the magnitude response of a band (dB) onto `out`. Returns false if the band cannot be computed. */
export function addBandDb(band: Band, grid: FreqGrid, out: Float64Array): boolean {
  const q = biquad(band, grid.fs);
  if (!q) return false;
  const nk = q.b0 * q.b0 + q.b1 * q.b1 + q.b2 * q.b2;
  const n1 = 2 * (q.b0 * q.b1 + q.b1 * q.b2);
  const n2 = 2 * q.b0 * q.b2;
  const dk = 1 + q.a1 * q.a1 + q.a2 * q.a2;
  const d1 = 2 * (q.a1 + q.a1 * q.a2);
  const d2 = 2 * q.a2;
  for (let i = 0; i < out.length; i++) {
    const cw = grid.cosW[i] as number;
    const c2w = grid.cos2W[i] as number;
    out[i] = (out[i] as number) + 10 * Math.log10((nk + n1 * cw + n2 * c2w) / (dk + d1 * cw + d2 * c2w));
  }
  return true;
}

export function responseDb(bands: readonly Band[], grid: FreqGrid): Float64Array {
  const out = new Float64Array(grid.size);
  for (const b of bands) if (b.enabled !== false) addBandDb(b, grid, out);
  return out;
}

/** Auto preamp: −max(positive sum curve), rounded down to 0.1 dB (quieter, never louder). */
export function autoPreampDb(bands: readonly Band[], grid = new FreqGrid(logFreqs(1024))): number {
  const r = responseDb(bands, grid);
  let max = 0;
  for (const v of r) if (v > max) max = v;
  if (max <= 0) return 0;
  return Math.floor(-max * 10 + 1e-6) / 10;
}
