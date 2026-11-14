import { describe, expect, it } from 'vitest';
import { FreqGrid, logFreqs } from '../src/core/dsp';
import { importText, parseTable, shelfQToSlope } from '../src/io/import';
import { fitCurve } from '../src/opt/optimizer';

const grid = Array.from(logFreqs(128));

/** RBJ-Q-Form-Shelf (wie EAPO/AutoEq) – Referenz für die Umrechnung. */
function qFormShelfDb(type: 'LS' | 'HS', fc: number, gain: number, q: number, f: number, fs = 48000): number {
  const A = 10 ** (gain / 40), w0 = (2 * Math.PI * fc) / fs, c = Math.cos(w0), al = Math.sin(w0) / (2 * q), k = 2 * Math.sqrt(A) * al;
  let b0, b1, b2, a0, a1, a2;
  if (type === 'LS') {
    b0 = A * (A + 1 - (A - 1) * c + k); b1 = 2 * A * (A - 1 - (A + 1) * c); b2 = A * (A + 1 - (A - 1) * c - k);
    a0 = A + 1 + (A - 1) * c + k; a1 = -2 * (A - 1 + (A + 1) * c); a2 = A + 1 + (A - 1) * c - k;
  } else {
    b0 = A * (A + 1 + (A - 1) * c + k); b1 = -2 * A * (A - 1 + (A + 1) * c); b2 = A * (A + 1 + (A - 1) * c - k);
    a0 = A + 1 - (A - 1) * c + k; a1 = 2 * (A - 1 - (A + 1) * c); a2 = A + 1 - (A - 1) * c - k;
  }
  const w = (2 * Math.PI * f) / fs;
  const re = (x0: number, x1: number, x2: number) => [x0 + x1 * Math.cos(w) + x2 * Math.cos(2 * w), -x1 * Math.sin(w) - x2 * Math.sin(2 * w)];
  const [nr, ni] = re(b0, b1, b2) as [number, number];
  const [dr, di] = re(a0, a1, a2) as [number, number];
  return 10 * Math.log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

describe('Shelf Q-Form → Slope', () => {
  it('Q 0.7071 entspricht S 1', () => {
    expect(shelfQToSlope(Math.SQRT1_2, 6)).toBeCloseTo(1, 6);
  });
  it('gleicher Betragsgang nach Umrechnung', async () => {
    const { responseDb } = await import('../src/core/dsp');
    const fg = new FreqGrid(Float64Array.from(grid));
    for (const [type, fc, gain, q] of [['LS', 105, 5.5, 0.7], ['HS', 10000, -3, 0.7], ['LS', 200, -6, 0.5]] as const) {
      const s = shelfQToSlope(q, gain)!;
      const ours = responseDb([{ type, freq: fc, gain, q: s }], fg);
      grid.forEach((f, i) => expect(ours[i]).toBeCloseTo(qFormShelfDb(type, fc, gain, q, f), 6));
    }
  });
});

describe('Kurven-Import', () => {
  it('AutoEq-CSV mit Header', () => {
    const csv = 'frequency,raw\n' + grid.map((f) => `${f.toFixed(2)},${(Math.log2(f / 1000) * -1 + 3).toFixed(2)}`).join('\n');
    const r = importText(csv, grid);
    expect(r.kind).toBe('curve');
    if (r.kind !== 'curve') return;
    expect(r.values[0]).toBeCloseTo(Math.log2(1000 / 20), 1);
    expect(r.values[64]!).toBeCloseTo(-Math.log2(grid[64]! / 1000), 1);
  });
  it('REW-Export mit * Kommentaren und Phase-Spalte, Tab und Dezimalkomma', () => {
    const rew = '* Measurement data\n* Freq(Hz)\tSPL(dB)\tPhase\n' + grid.map((f) => `${f.toFixed(3).replace('.', ',')}\t${(80).toFixed(1).replace('.', ',')}\t0`).join('\n');
    const t = parseTable(rew);
    expect(t.f.length).toBe(128);
    expect(t.v[5]).toBe(80);
    const r = importText(rew, grid);
    expect(r.kind === 'curve' && r.values.every((x) => x === 0)).toBe(true);
  });
  it('squig.link-Export (Leerzeichen getrennt)', () => {
    const sq = grid.map((f) => `${f} ${f < 1000 ? 2 : 0}`).join('\n');
    expect(importText(sq, grid).kind).toBe('curve');
  });
  it('GraphicEQ ist eine EQ-Kurve', () => {
    const g = 'GraphicEQ: ' + grid.map((f) => `${Math.round(f)} ${f > 3000 ? -2 : 1}`).join('; ');
    expect(importText(g, grid).kind).toBe('eqcurve');
  });
  it('unbekanntes Format wirft', () => {
    expect(() => importText('hallo welt', grid)).toThrow(/Kein bekanntes Format/);
  });
});

describe('PEQ-Import', () => {
  const autoeq = `Preamp: -6.2 dB
Filter 1: ON LSC Fc 105 Hz Gain 5.5 dB Q 0.70
Filter 2: ON PK Fc 180 Hz Gain -3.3 dB Q 0.57
Filter 3: ON PK Fc 2458 Hz Gain -5.3 dB Q 4.04
Filter 4: ON PK Fc 3842 Hz Gain 6.4 dB Q 3.05
Filter 5: ON PK Fc 9140 Hz Gain 5.6 dB Q 3.46
Filter 6: ON PK Fc 166 Hz Gain 0.4 dB Q 1.76
Filter 7: ON PK Fc 368 Hz Gain -0.6 dB Q 1.31
Filter 8: ON PK Fc 893 Hz Gain 1.6 dB Q 2.04
Filter 9: ON PK Fc 5939 Hz Gain -3.1 dB Q 6.00
Filter 10: ON HSC Fc 10000 Hz Gain -1.1 dB Q 0.70`;

  it('AutoEq ParametricEQ.txt: 10 Filter, Warnung, Shelf-Q umgerechnet', () => {
    const r = importText(autoeq, grid);
    expect(r.kind).toBe('peq');
    if (r.kind !== 'peq') return;
    expect(r.bands).toHaveLength(10);
    expect(r.preamp).toBe(-6.2);
    expect(r.warnings.join()).toMatch(/10 Filter/);
    expect(r.bands[0]!.type).toBe('LS');
    expect(r.bands[0]!.q).toBeCloseTo(shelfQToSlope(0.7, 5.5)!, 3);
  });

  it('„auf 8 neu fitten“: Antwort der 10 Filter → 8-Filter-Fit < 1 s, kleiner Fehler', async () => {
    const r = importText(autoeq, grid);
    if (r.kind !== 'peq') throw new Error();
    const { responseDb } = await import('../src/core/dsp');
    const f = Float64Array.from(grid);
    const eq = responseDb(r.bands, new FreqGrid(f));
    const fit = fitCurve(f, eq);
    expect(fit.ms).toBeLessThan(1000);
    expect(fit.rms).toBeLessThan(1.2);
  });

  it('EAPO mit OFF-Filtern und BW-Angabe', () => {
    const r = importText('Filter 1: OFF PK Fc 100 Hz Gain 3 dB Q 1\nFilter 2: ON PK Fc 1000 Hz Gain -2 dB BW Oct 1', grid);
    expect(r.kind === 'peq' && r.bands.length === 1 && Math.abs(r.bands[0]!.q - 1.414) < 0.01).toBe(true);
  });

  it('JSON-Bandliste', () => {
    const r = importText(JSON.stringify({ preamp: -3, bands: [{ type: 'peaking', frequency: 1000, gain: 2, q: 1 }, { type: 'lowshelf', frequency: 100, gain: 3, q: 0.7071 }] }), grid);
    expect(r.kind).toBe('peq');
    if (r.kind !== 'peq') return;
    expect(r.preamp).toBe(-3);
    expect(r.bands[1]).toMatchObject({ type: 'LS', freq: 100 });
    expect(r.bands[1]!.q).toBeCloseTo(1, 2);
  });
});

describe('EAPO-Export', () => {
  it('Hin- und Rückweg ergibt dieselben Bänder (Shelf-Q exakt umgerechnet)', async () => {
    const { toEapo, slopeToShelfQ } = await import('../src/io/import');
    const bands = [
      { type: 'LS' as const, freq: 105, gain: 4.5, q: 0.7 }, { type: 'HS' as const, freq: 10000, gain: -2, q: 0.7 },
      { type: 'PK' as const, freq: 1000, gain: -3, q: 1.41 }, { type: 'LP' as const, freq: 18000, gain: 0, q: 0.71 },
    ];
    const text = toEapo(bands, -4.5);
    expect(text).toMatch(/^Preamp: -4\.5 dB/);
    expect(text).toMatch(/LSC Fc 105 Hz Gain 4\.5 dB Q 0\.589/);
    const back = importText(text, grid);
    if (back.kind !== 'peq') throw new Error(back.kind);
    expect(back.preamp).toBe(-4.5);
    back.bands.forEach((b, i) => {
      expect(b.type).toBe(bands[i]!.type);
      expect(b.freq).toBe(bands[i]!.freq);
      expect(b.q).toBeCloseTo(bands[i]!.q, 2);
    });
    expect(slopeToShelfQ(1, 6)).toBeCloseTo(Math.SQRT1_2, 6);
  });
});
