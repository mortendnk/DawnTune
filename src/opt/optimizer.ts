/**
 * 8-filter fit for the Dawn Pro 2 (LS 105 Hz S 0.7 + HS 10 kHz S 0.7 + 6 PK), device model as in the pipeline:
 * slope shelves, response at 48 kHz, HS gain ≤ Q30 limit, every filter checked for Q30.
 *
 * Procedure as in AutoEq (simplified): target (+ bass boost, tilt) → align error to its mean over 100 Hz–10 kHz →
 * smoothing (stronger in the treble) → EQ = −error, boost limited → initial values (shelf means, PK at the largest
 * residual errors) → Levenberg-Marquardt with bounds (projected), weighting 20 Hz–10 kHz more heavily.
 */
import { autoPreampDb, FreqGrid, q30Violation } from '../core/dsp';
import type { Band } from '../core/types';

export interface FitOptions {
  /** Bass boost as a 105 Hz low shelf applied to the target (dB). */
  bassBoost?: number;
  /** Tilt of the target in dB/octave around 1 kHz. */
  tilt?: number;
  /** Maximum boost of the EQ curve (dB), AutoEq default 6. */
  maxGain?: number;
  /** Maximum boost above 8 kHz (dB); undefined = same as maxGain. */
  trebleMaxGain?: number;
}

export interface FitResult {
  bands: Band[];
  preamp: number;
  /** Weighted RMS error against the EQ curve up to 10 kHz (dB). */
  rms: number;
  /** The target EQ curve on the grid. */
  eq: number[];
  ms: number;
}

const LS_FC = 105;
const HS_FC = 10000;
const SHELF_S = 0.7;
const PK_COUNT = 6;
const PK_MIN_FC = 20, PK_MAX_FC = 10000, PK_MIN_Q = 0.1, PK_MAX_Q = 6, MAX_G = 12;

function maxFeasibleGain(type: 'HS' | 'LS' | 'PK', fc: number, q: number): number {
  let g = MAX_G;
  while (g > 0 && q30Violation(fc, g, q, type)) g = Math.round((g - 0.1) * 10) / 10;
  return g;
}
export const HS_MAX_GAIN = maxFeasibleGain('HS', HS_FC, SHELF_S);

// ---- fast band response on a fixed grid -------------------------------------------------------------------------

function bandInto(type: Band['type'], fc: number, gain: number, q: number, grid: FreqGrid, out: Float64Array, sign = 1): void {
  const fs = grid.fs;
  const a = Math.pow(10, gain / 40);
  const w0 = (2 * Math.PI * fc) / fs;
  const s = Math.sin(w0), c = Math.cos(w0);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (type === 'PK') {
    const al = s / (2 * q);
    b0 = 1 + al * a; b1 = -2 * c; b2 = 1 - al * a; a0 = 1 + al / a; a1 = -2 * c; a2 = 1 - al / a;
  } else {
    const k = 2 * Math.sqrt(a) * (s / 2) * Math.sqrt(Math.max(0, (a + 1 / a) * (1 / q - 1) + 2));
    if (type === 'LS') {
      b0 = a * (a + 1 - (a - 1) * c + k); b1 = 2 * a * (a - 1 - (a + 1) * c); b2 = a * (a + 1 - (a - 1) * c - k);
      a0 = a + 1 + (a - 1) * c + k; a1 = -2 * (a - 1 + (a + 1) * c); a2 = a + 1 + (a - 1) * c - k;
    } else {
      b0 = a * (a + 1 + (a - 1) * c + k); b1 = -2 * a * (a - 1 + (a + 1) * c); b2 = a * (a + 1 + (a - 1) * c - k);
      a0 = a + 1 - (a - 1) * c + k; a1 = 2 * (a - 1 - (a + 1) * c); a2 = a + 1 - (a - 1) * c - k;
    }
  }
  b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  const nk = b0 * b0 + b1 * b1 + b2 * b2, n1 = 2 * (b0 * b1 + b1 * b2), n2 = 2 * b0 * b2;
  const dk = 1 + a1 * a1 + a2 * a2, d1 = 2 * (a1 + a1 * a2), d2 = 2 * a2;
  for (let i = 0; i < out.length; i++) {
    const cw = grid.cosW[i] as number, c2w = grid.cos2W[i] as number;
    out[i] = (out[i] as number) + sign * 10 * Math.log10((nk + n1 * cw + n2 * c2w) / (dk + d1 * cw + d2 * c2w));
  }
}

// ---- EQ curve ---------------------------------------------------------------------------------------------------

/** Moving average in log-frequency space, window width in octaves. */
function smoothOct(f: Float64Array, y: Float64Array, octaves: number): Float64Array {
  const out = new Float64Array(y.length);
  const half = octaves / 2;
  const l2 = Array.from(f, (x) => Math.log2(x));
  for (let i = 0; i < y.length; i++) {
    let s = 0, n = 0;
    for (let j = 0; j < y.length; j++) {
      if (Math.abs((l2[j] as number) - (l2[i] as number)) <= half) { s += y[j] as number; n++; }
    }
    out[i] = s / n;
  }
  return out;
}

export function equalizationCurve(freqs: Float64Array, measurement: ArrayLike<number>, target: ArrayLike<number>, opts: FitOptions = {}): Float64Array {
  const n = freqs.length;
  const grid = new FreqGrid(freqs);
  const t = Float64Array.from(target);
  if (opts.bassBoost) bandInto('LS', LS_FC, opts.bassBoost, SHELF_S, grid, t);
  if (opts.tilt) for (let i = 0; i < n; i++) t[i] = (t[i] as number) + opts.tilt * Math.log2((freqs[i] as number) / 1000);
  const err = new Float64Array(n);
  for (let i = 0; i < n; i++) err[i] = (measurement[i] as number) - (t[i] as number);
  // Align: mean over 100 Hz–10 kHz = 0 (AutoEq min_mean_error)
  let s = 0, k = 0;
  for (let i = 0; i < n; i++) if ((freqs[i] as number) >= 100 && (freqs[i] as number) <= 10000) { s += err[i] as number; k++; }
  const mean = k ? s / k : 0;
  for (let i = 0; i < n; i++) err[i] = (err[i] as number) - mean;
  // Smoothing: 1/6 octave normally, 2 octaves in the treble, transition 6–8 kHz (sigmoid as in AutoEq)
  const normal = smoothOct(freqs, err, 1 / 6);
  const treble = smoothOct(freqs, err, 2);
  const eq = new Float64Array(n);
  const maxGain = opts.maxGain ?? 6;
  const trebleMax = opts.trebleMaxGain ?? maxGain;
  for (let i = 0; i < n; i++) {
    const f = freqs[i] as number;
    const x = (Math.log2(f) - Math.log2(7000)) / (Math.log2(8000) - Math.log2(6000)) * 8;
    const w = 1 / (1 + Math.exp(-x));
    const v = -((1 - w) * (normal[i] as number) + w * (treble[i] as number));
    const cap = f >= 8000 ? trebleMax : maxGain;
    eq[i] = Math.min(v, cap);
  }
  return eq;
}

// ---- Fit ------------------------------------------------------------------------------------------------------

interface Params { ls: number; hs: number; pk: { lf: number; lq: number; g: number }[] }

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function toVec(p: Params): Float64Array {
  const v = new Float64Array(2 + PK_COUNT * 3);
  v[0] = p.ls; v[1] = p.hs;
  p.pk.forEach((k, i) => { v[2 + i * 3] = k.lf; v[3 + i * 3] = k.lq; v[4 + i * 3] = k.g; });
  return v;
}
function project(v: Float64Array): void {
  v[0] = clamp(v[0] as number, -MAX_G, MAX_G);
  v[1] = clamp(v[1] as number, -MAX_G, HS_MAX_GAIN);
  for (let i = 0; i < PK_COUNT; i++) {
    v[2 + i * 3] = clamp(v[2 + i * 3] as number, Math.log(PK_MIN_FC), Math.log(PK_MAX_FC));
    v[3 + i * 3] = clamp(v[3 + i * 3] as number, Math.log(PK_MIN_Q), Math.log(PK_MAX_Q));
    v[4 + i * 3] = clamp(v[4 + i * 3] as number, -MAX_G, MAX_G);
  }
}
function vecToBands(v: Float64Array): Band[] {
  const bands: Band[] = [
    { type: 'LS', freq: LS_FC, gain: v[0] as number, q: SHELF_S },
    { type: 'HS', freq: HS_FC, gain: v[1] as number, q: SHELF_S },
  ];
  for (let i = 0; i < PK_COUNT; i++) {
    bands.push({ type: 'PK', freq: Math.exp(v[2 + i * 3] as number), q: Math.exp(v[3 + i * 3] as number), gain: v[4 + i * 3] as number });
  }
  return bands;
}
function respond(v: Float64Array, grid: FreqGrid, out: Float64Array): void {
  out.fill(0);
  for (const b of vecToBands(v)) bandInto(b.type, b.freq, b.gain, b.q, grid, out);
}

/** Initial values as in AutoEq: filters one after another, each on the remainder. */
function initParams(freqs: Float64Array, eq: Float64Array, grid: FreqGrid): Float64Array {
  const n = eq.length;
  const rest = Float64Array.from(eq);
  const unit = new Float64Array(n);
  const shelfGain = (type: 'LS' | 'HS', fc: number, cap: number) => {
    unit.fill(0);
    bandInto(type, fc, 1, SHELF_S, grid, unit);
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) { num += (rest[i] as number) * (unit[i] as number); den += unit[i] as number; }
    const g = clamp(num / den, -MAX_G, cap);
    bandInto(type, fc, g, SHELF_S, grid, rest, -1);
    return g;
  };
  const ls = shelfGain('LS', LS_FC, MAX_G);
  const hs = shelfGain('HS', HS_FC, HS_MAX_GAIN);
  const pk: Params['pk'] = [];
  const lmax = Math.log(PK_MAX_FC);
  for (let k = 0; k < PK_COUNT; k++) {
    let bi = 0, bv = -1;
    for (let i = 0; i < n; i++) {
      if (Math.log(freqs[i] as number) > lmax) break;
      const a = Math.abs(rest[i] as number);
      if (a > bv) { bv = a; bi = i; }
    }
    const g = rest[bi] as number;
    // half-power bandwidth → Q
    let lo = bi, hi = bi;
    while (lo > 0 && Math.abs(rest[lo] as number) > Math.abs(g) / 2 && Math.sign(rest[lo] as number) === Math.sign(g)) lo--;
    while (hi < n - 1 && Math.abs(rest[hi] as number) > Math.abs(g) / 2 && Math.sign(rest[hi] as number) === Math.sign(g)) hi++;
    const fc = freqs[bi] as number;
    const bwOct = Math.max(0.1, Math.log2((freqs[hi] as number) / (freqs[lo] as number)));
    const q = clamp(Math.sqrt(2 ** bwOct) / (2 ** bwOct - 1), PK_MIN_Q, PK_MAX_Q);
    const gg = clamp(g, -MAX_G, MAX_G);
    pk.push({ lf: Math.log(clamp(fc, PK_MIN_FC, PK_MAX_FC)), lq: Math.log(q), g: gg });
    bandInto('PK', fc, gg, q, grid, rest, -1);
  }
  const v = toVec({ ls, hs, pk });
  project(v);
  return v;
}

/** Solves (JᵀWJ + λ diag) δ = JᵀW r by Gaussian elimination. */
function solve(A: Float64Array[], b: Float64Array): Float64Array | null {
  const n = b.length;
  const M = A.map((row, i) => { const r = new Float64Array(n + 1); r.set(row); r[n] = b[i] as number; return r; });
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs((M[r] as Float64Array)[c] as number) > Math.abs((M[p] as Float64Array)[c] as number)) p = r;
    if (Math.abs((M[p] as Float64Array)[c] as number) < 1e-12) return null;
    const tmp = M[c]!; M[c] = M[p]!; M[p] = tmp;
    const rc = M[c] as Float64Array;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const rr = M[r] as Float64Array;
      const f = (rr[c] as number) / (rc[c] as number);
      if (f === 0) continue;
      for (let k = c; k <= n; k++) rr[k] = (rr[k] as number) - f * (rc[k] as number);
    }
  }
  return Float64Array.from({ length: n }, (_, i) => ((M[i] as Float64Array)[n] as number) / ((M[i] as Float64Array)[i] as number));
}

function weights(freqs: Float64Array): Float64Array {
  return freqs.map((f) => (f <= 10000 ? 1 : 0.25));
}

function cost(v: Float64Array, eq: Float64Array, w: Float64Array, grid: FreqGrid, buf: Float64Array): number {
  respond(v, grid, buf);
  let s = 0;
  for (let i = 0; i < eq.length; i++) { const d = (buf[i] as number) - (eq[i] as number); s += (w[i] as number) * d * d; }
  return s;
}

/** Rounds to register resolution (whole Hz, Q 0.01, gain 0.1 dB) and lowers gains until every filter is Q30-encodable. */
export function finalizeBands(bands: Band[]): Band[] {
  return bands.map((b) => {
    const r: Band = { type: b.type, freq: Math.round(b.freq), q: Math.round(b.q * 100) / 100, gain: Math.round(b.gain * 10) / 10 };
    while (Math.abs(r.gain) > 0 && q30Violation(r.freq, r.gain, r.q, r.type)) r.gain = Math.round((r.gain - Math.sign(r.gain) * 0.1) * 10) / 10;
    return r;
  });
}

/** Fit against a finished EQ curve. */
export function fitCurve(freqs: Float64Array, eq: Float64Array, maxIter = 60): FitResult {
  const t0 = performance.now();
  if (freqs.length !== eq.length || freqs.length < 8) throw new Error(`Grid (${freqs.length}) and EQ curve (${eq.length}) do not match`);
  if (!eq.every(Number.isFinite) || !freqs.every((f) => Number.isFinite(f) && f > 0)) throw new Error('EQ curve contains invalid values');
  const grid = new FreqGrid(freqs);
  const w = weights(freqs);
  const n = eq.length;
  let v = initParams(freqs, eq, grid);
  const P = v.length;
  const buf = new Float64Array(n), buf2 = new Float64Array(n);
  let c = cost(v, eq, w, grid, buf);
  let lambda = 1e-2;
  const J = Array.from({ length: P }, () => new Float64Array(n));
  for (let it = 0; it < maxIter; it++) {
    respond(v, grid, buf);
    const r = new Float64Array(n);
    for (let i = 0; i < n; i++) r[i] = (eq[i] as number) - (buf[i] as number);
    for (let p = 0; p < P; p++) {
      const h = p < 2 || (p - 2) % 3 === 2 ? 1e-3 : 1e-4;
      const vp = Float64Array.from(v);
      vp[p] = (vp[p] as number) + h;
      respond(vp, grid, buf2);
      const Jp = J[p] as Float64Array;
      for (let i = 0; i < n; i++) Jp[i] = ((buf2[i] as number) - (buf[i] as number)) / h;
    }
    const A = Array.from({ length: P }, () => new Float64Array(P));
    const g = new Float64Array(P);
    for (let a = 0; a < P; a++) {
      const Ja = J[a] as Float64Array;
      let gs = 0;
      for (let i = 0; i < n; i++) gs += (w[i] as number) * (Ja[i] as number) * (r[i] as number);
      g[a] = gs;
      for (let b = a; b < P; b++) {
        const Jb = J[b] as Float64Array;
        let s = 0;
        for (let i = 0; i < n; i++) s += (w[i] as number) * (Ja[i] as number) * (Jb[i] as number);
        (A[a] as Float64Array)[b] = s; (A[b] as Float64Array)[a] = s;
      }
    }
    let improved = false;
    for (let tries = 0; tries < 8; tries++) {
      const Al = A.map((row, i) => { const x = Float64Array.from(row); x[i] = (x[i] as number) * (1 + lambda) + 1e-9; return x; });
      const d = solve(Al, g);
      if (!d) { lambda *= 10; continue; }
      const nv = Float64Array.from(v, (x, i) => x + (d[i] as number));
      project(nv);
      const nc = cost(nv, eq, w, grid, buf2);
      if (nc < c) {
        const rel = (c - nc) / c;
        v = nv; c = nc; lambda = Math.max(1e-7, lambda / 3); improved = true;
        if (rel < 1e-5) it = maxIter;
        break;
      }
      lambda *= 4;
    }
    if (!improved) break;
  }
  const bands = finalizeBands(vecToBands(v));
  if (!bands.every((b) => [b.freq, b.gain, b.q].every(Number.isFinite))) throw new Error('Fit produced invalid values');
  // RMS up to 10 kHz with the final (rounded) bands
  buf.fill(0);
  for (const b of bands) bandInto(b.type, b.freq, b.gain, b.q, grid, buf);
  let s = 0, k = 0;
  for (let i = 0; i < n; i++) if ((freqs[i] as number) <= 10000) { const d = (buf[i] as number) - (eq[i] as number); s += d * d; k++; }
  // order: LS, HS, PK by frequency
  const pks = bands.slice(2).sort((a, b) => a.freq - b.freq);
  const out = [bands[0] as Band, bands[1] as Band, ...pks];
  return { bands: out, preamp: autoPreampDb(out), rms: Math.sqrt(s / k), eq: Array.from(eq), ms: performance.now() - t0 };
}

/** Measurement + target → 8 filters. */
export function fitProfile(freqs: Float64Array, measurement: ArrayLike<number>, target: ArrayLike<number>, opts: FitOptions = {}): FitResult {
  const t0 = performance.now();
  if (measurement.length !== freqs.length || target.length !== freqs.length) throw new Error(`Measurement (${measurement.length}) / target (${target.length}) do not match the grid (${freqs.length})`);
  const r = fitCurve(freqs, equalizationCurve(freqs, measurement, target, opts));
  return { ...r, ms: performance.now() - t0 };
}
