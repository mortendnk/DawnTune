/**
 * Tolerantes Einlesen von Kurven und PEQ-Dateien.
 * - Kurven: AutoEq-CSV (`frequency,raw`), squig.link-Export, REW-Textexport, beliebige 2-Spalten-Tabellen
 *   (Trennzeichen Komma/Semikolon/Tab/Leerzeichen, Dezimalkomma bei ;/Tab, Kommentarzeilen) → Gitter, 1 kHz = 0 dB.
 * - GraphicEQ (Equalizer APO / Wavelet): ist eine EQ-Kurve (nicht Frequenzgang) → direkt fitten.
 * - PEQ: AutoEq ParametricEQ.txt / Equalizer APO config.txt / squig.link (`Filter n: ON PK Fc … Gain … Q …`, `Preamp:`),
 *   JSON mit Bandlisten (Poweramp/Wavelet-artig, String-Typen).
 * Shelves aus EAPO/AutoEq sind RBJ-Q-Form; das Gerät spielt Slope-Form → exakte Umrechnung Q → S ({@link shelfQToSlope}).
 */
import type { Band, FilterTypeName } from '../core/types';

export type ImportResult =
  | { kind: 'peq'; bands: Band[]; preamp: number | null; warnings: string[] }
  | { kind: 'curve'; freqs: number[]; values: number[]; warnings: string[] }
  | { kind: 'eqcurve'; freqs: number[]; values: number[]; warnings: string[] };

/**
 * RBJ-Shelf Q-Form → Slope-Form mit identischem Betragsgang: 1/Q² = (A + 1/A)(1/S − 1) + 2.
 * null, wenn keine positive Slope existiert.
 */
export function shelfQToSlope(q: number, gainDb: number): number | null {
  const a = Math.pow(10, gainDb / 40);
  if (Math.abs(gainDb) < 1e-9) return q; // Form egal
  const invS = (1 / (q * q) - 2) / (a + 1 / a) + 1;
  if (!(invS > 0)) return null;
  return 1 / invS;
}

/** Umkehrung von {@link shelfQToSlope}: Slope-Form (Gerät) → RBJ-Q-Form (EAPO/AutoEq). null, wenn keine reelle Q-Form existiert. */
export function slopeToShelfQ(s: number, gainDb: number): number | null {
  const a = Math.pow(10, gainDb / 40);
  if (Math.abs(gainDb) < 1e-9) return s;
  const invQ2 = (a + 1 / a) * (1 / s - 1) + 2;
  return invQ2 > 0 ? 1 / Math.sqrt(invQ2) : null;
}

/** Equalizer-APO-/AutoEq-Text der aktuellen Bänder (Shelf-Q in RBJ-Q-Form umgerechnet). */
export function toEapo(bands: readonly Band[], preamp: number): string {
  const type = { PK: 'PK', LS: 'LSC', HS: 'HSC', LP: 'LPQ', HP: 'HPQ' } as const;
  const lines = [`Preamp: ${preamp.toFixed(1)} dB`];
  bands.forEach((b, i) => {
    if (b.enabled === false) return;
    const q = b.type === 'LS' || b.type === 'HS' ? (slopeToShelfQ(b.q, b.gain) ?? 0.707) : b.q;
    const gain = b.type === 'LP' || b.type === 'HP' ? '' : ` Gain ${b.gain.toFixed(1)} dB`;
    lines.push(`Filter ${i + 1}: ON ${type[b.type]} Fc ${Math.round(b.freq)} Hz${gain} Q ${q.toFixed(3)}`);
  });
  return lines.join('\n') + '\n';
}

const NUM = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;

function toNum(s: string, decimalComma: boolean): number | null {
  let t = s.trim().replace(/^"|"$/g, '');
  if (decimalComma) t = t.replace(',', '.');
  return NUM.test(t) ? Number(t) : null;
}

/** Zwei Zahlenspalten (Frequenz, Wert) aus beliebigem Tabellentext. */
export function parseTable(text: string): { f: number[]; v: number[] } {
  const f: number[] = [];
  const v: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^[#*;/!]/.test(line)) continue;
    let parts: string[];
    let decimalComma = false;
    if (line.includes(';') || line.includes('\t')) {
      parts = line.split(/[;\t]+/);
      decimalComma = true;
    } else if (line.includes(',')) {
      parts = line.split(',');
    } else {
      parts = line.split(/\s+/);
    }
    const nums = parts.map((p) => toNum(p, decimalComma)).filter((x): x is number => x !== null);
    if (nums.length < 2) continue;
    const [fr, val] = nums as [number, number];
    if (!(fr > 0 && Number.isFinite(val))) continue;
    if (f.length && fr <= (f[f.length - 1] as number)) continue; // nur aufsteigend
    f.push(fr);
    v.push(val);
  }
  return { f, v };
}

/** Log-Interpolation auf das Gitter, außerhalb konstant fortgesetzt. */
export function resample(f: readonly number[], v: readonly number[], grid: readonly number[]): number[] {
  const lf = f.map(Math.log);
  return grid.map((g) => {
    const x = Math.log(g);
    if (x <= (lf[0] as number)) return v[0] as number;
    if (x >= (lf[lf.length - 1] as number)) return v[v.length - 1] as number;
    let lo = 0, hi = lf.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if ((lf[mid] as number) <= x) lo = mid; else hi = mid;
    }
    const t = (x - (lf[lo] as number)) / ((lf[hi] as number) - (lf[lo] as number));
    return (v[lo] as number) + t * ((v[hi] as number) - (v[lo] as number));
  });
}

export function normalizeAt1k(grid: readonly number[], values: number[]): number[] {
  const at = resample(grid as number[], values, [1000])[0] as number;
  return values.map((x) => Math.round((x - at) * 100) / 100);
}

const TYPE_MAP: Record<string, FilterTypeName> = {
  PK: 'PK', PEQ: 'PK', PEAK: 'PK', PEAKING: 'PK', BELL: 'PK',
  LS: 'LS', LSC: 'LS', LSQ: 'LS', LOWSHELF: 'LS', LOW_SHELF: 'LS',
  HS: 'HS', HSC: 'HS', HSQ: 'HS', HIGHSHELF: 'HS', HIGH_SHELF: 'HS',
  LP: 'LP', LPQ: 'LP', LOWPASS: 'LP', LOW_PASS: 'LP',
  HP: 'HP', HPQ: 'HP', HIGHPASS: 'HP', HIGH_PASS: 'HP',
};

function shelfFromQForm(type: FilterTypeName, freq: number, gain: number, q: number, warnings: string[], n: number): Band {
  if (type !== 'LS' && type !== 'HS') return { type, freq, gain, q };
  const s = shelfQToSlope(q, gain);
  if (s === null) {
    warnings.push(`Filter ${n}: Shelf-Q ${q} hat keine Slope-Entsprechung, S = 1 verwendet`);
    return { type, freq, gain, q: 1 };
  }
  return { type, freq, gain, q: Math.round(s * 1000) / 1000 };
}

/** Equalizer-APO-/AutoEq-/squig-Text. */
export function parseEapo(text: string): { bands: Band[]; preamp: number | null; warnings: string[] } | null {
  const warnings: string[] = [];
  const bands: Band[] = [];
  let preamp: number | null = null;
  let n = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const pm = /^preamp\s*:\s*([-+]?[\d.]+)\s*db/i.exec(line);
    if (pm) { preamp = Number(pm[1]); continue; }
    const fm = /^filter\s*\d*\s*:\s*(on|off)\s+([a-z_]+)(.*)$/i.exec(line);
    if (!fm) continue;
    n++;
    if ((fm[1] as string).toLowerCase() === 'off') continue;
    const type = TYPE_MAP[(fm[2] as string).toUpperCase()];
    const rest = fm[3] as string;
    const fc = /fc\s*([\d.]+)\s*hz/i.exec(rest);
    const g = /gain\s*([-+]?[\d.]+)\s*db/i.exec(rest);
    const q = /\bq\s*([\d.]+)/i.exec(rest);
    const bw = /\bbw\s*oct\s*([\d.]+)/i.exec(rest);
    if (!type || !fc) { warnings.push(`Filter ${n}: "${line}" nicht unterstützt, übersprungen`); continue; }
    let qq = q ? Number(q[1]) : 0.707;
    if (!q && bw) { const b = Number(bw[1]); qq = Math.sqrt(2 ** b) / (2 ** b - 1); }
    if (!q && !bw && (type === 'LS' || type === 'HS')) qq = 0.707;
    bands.push(shelfFromQForm(type, Number(fc[1]), g ? Number(g[1]) : 0, qq, warnings, n));
  }
  if (!bands.length) return null;
  return { bands, preamp, warnings };
}

/** JSON mit Bandliste (Poweramp-/Wavelet-artig oder eigenes Format). */
export function parsePeqJson(text: string): { bands: Band[]; preamp: number | null; warnings: string[] } | null {
  let data: unknown;
  try { data = JSON.parse(text); } catch { return null; }
  const warnings: string[] = [];
  const root = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
  if (!root || typeof root !== 'object') return null;
  const list = (root.bands ?? root.filters ?? root.eq) as unknown;
  if (!Array.isArray(list)) return null;
  const bands: Band[] = [];
  list.forEach((b: Record<string, unknown>, i) => {
    const freq = Number(b.frequency ?? b.freq ?? b.fc);
    const gain = Number(b.gain ?? 0);
    const q = Number(b.q ?? b.Q ?? 0.707);
    const tRaw = b.type ?? b.filterType ?? 'PK';
    if (b.enabled === false) return;
    let type: FilterTypeName | undefined;
    if (typeof tRaw === 'string') type = TYPE_MAP[tRaw.toUpperCase().replace(/[\s-]/g, '')];
    else warnings.push(`Band ${i + 1}: numerischer Typ ${String(tRaw)} unbekannt, als PK übernommen`);
    if (!Number.isFinite(freq)) { warnings.push(`Band ${i + 1}: keine Frequenz`); return; }
    bands.push(shelfFromQForm(type ?? 'PK', freq, gain, q, warnings, i + 1));
  });
  if (!bands.length) return null;
  const preamp = typeof root.preamp === 'number' ? root.preamp : null;
  return { bands, preamp, warnings };
}

function parseGraphicEq(text: string): { f: number[]; v: number[] } | null {
  const m = /graphiceq\s*:\s*([^\n]+)/i.exec(text);
  if (!m) return null;
  const f: number[] = [], v: number[] = [];
  for (const pair of (m[1] as string).split(';')) {
    const [a, b] = pair.trim().split(/\s+/);
    const x = Number(a), y = Number(b);
    if (x > 0 && Number.isFinite(y)) { f.push(x); v.push(y); }
  }
  return f.length >= 10 ? { f, v } : null;
}

/** Erkennt das Format und liefert Bänder oder eine Kurve (auf `grid`, 1 kHz = 0 dB). */
export function importText(text: string, grid: readonly number[]): ImportResult {
  const geq = parseGraphicEq(text);
  if (geq) return { kind: 'eqcurve', freqs: [...grid], values: resample(geq.f, geq.v, grid), warnings: [] };
  const peq = parseEapo(text) ?? (text.trim().startsWith('{') || text.trim().startsWith('[') ? parsePeqJson(text) : null);
  if (peq) {
    const warnings = [...peq.warnings];
    if (peq.bands.length > 8) warnings.push(`${peq.bands.length} Filter – das Gerät hat 8. „Auf 8 neu fitten“ verwenden.`);
    return { kind: 'peq', bands: peq.bands, preamp: peq.preamp, warnings };
  }
  const t = parseTable(text);
  if (t.f.length < 10) throw new Error('Kein bekanntes Format: weder PEQ-Filter noch Frequenzgang mit mindestens 10 Punkten gefunden.');
  const warnings: string[] = [];
  if ((t.f[0] as number) > 30 || (t.f[t.f.length - 1] as number) < 15000) warnings.push(`Kurve deckt nur ${Math.round(t.f[0] as number)}–${Math.round(t.f[t.f.length - 1] as number)} Hz ab; Ränder konstant fortgesetzt.`);
  return { kind: 'curve', freqs: [...grid], values: normalizeAt1k(grid, resample(t.f, t.v, grid)), warnings };
}
