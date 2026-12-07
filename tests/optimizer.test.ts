import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planFor } from '../src/core/codec';
import { FreqGrid, logFreqs, responseDb } from '../src/core/dsp';
import type { DbMeta, DbProfile, DbTarget } from '../src/db/types';
import { fitCurve, fitProfile, HS_MAX_GAIN } from '../src/opt/optimizer';

const DB = join(__dirname, '..', 'public', 'db');
const have = existsSync(join(DB, 'meta.json'));
const read = <T>(p: string): T => JSON.parse(readFileSync(join(DB, p), 'utf-8')) as T;

describe('Optimizer', () => {
  it('HS limit = +6.0 dB (as in pipeline)', () => {
    expect(HS_MAX_GAIN).toBe(6);
  });

  it('recovers a known 8-filter profile (RMS < 0.3 dB)', () => {
    const f = logFreqs(128);
    const truth = [
      { type: 'LS' as const, freq: 105, gain: 3, q: 0.7 }, { type: 'HS' as const, freq: 10000, gain: -2, q: 0.7 },
      { type: 'PK' as const, freq: 60, gain: -2, q: 1.2 }, { type: 'PK' as const, freq: 300, gain: 3, q: 1.5 },
      { type: 'PK' as const, freq: 1500, gain: -4, q: 2 }, { type: 'PK' as const, freq: 3000, gain: 5, q: 3 },
      { type: 'PK' as const, freq: 5500, gain: -3, q: 4 }, { type: 'PK' as const, freq: 8000, gain: 2, q: 2 },
    ];
    const eq = responseDb(truth, new FreqGrid(f));
    const r = fitCurve(f, eq);
    expect(r.rms).toBeLessThan(0.3);
    expect(r.bands).toHaveLength(8);
    expect(planFor(r.bands, r.preamp).issues).toEqual([]);
  });

  it('rejects invalid input instead of returning NaN', () => {
    const f = logFreqs(128);
    expect(() => fitCurve(f, new Float64Array(64))).toThrow(/do not match/);
    const bad = new Float64Array(128); bad[5] = NaN;
    expect(() => fitCurve(f, bad)).toThrow(/invalid/);
    expect(() => fitProfile(f, new Array(100).fill(0), new Array(128).fill(0))).toThrow(/do not match/);
  });

  it.skipIf(!have)('live retarget of real profiles: < 300 ms, sendable, quality as in pipeline', () => {
    const meta = read<DbMeta>('meta.json');
    const f = Float64Array.from(meta.grid);
    const ids = ['c45ce12ffd', 'ef7b21b3b6', 'caf4a3482d']; // DT 700 Pro X: oratory1990, Rtings, Kuulokenurkka
    for (const id of ids) {
      const p = read<DbProfile>(`p/${id}.json`);
      const t = read<DbTarget>(`targets/${p.target.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.json`);
      fitProfile(f, p.fr, t.fr, { bassBoost: p.bassBoost }); // warm-up (JIT)
      const r = fitProfile(f, p.fr, t.fr, { bassBoost: p.bassBoost });
      expect(r.ms).toBeLessThan(300);
      expect(planFor(r.bands, r.preamp).issues).toEqual([]);
      expect(r.rms).toBeLessThan(1.0);
      // EQ curve similar to the pipeline: response of the DB filters vs. our filters, up to 10 kHz
      const grid = new FreqGrid(f);
      const db = responseDb(p.filters.map((x) => ({ type: x.type, freq: x.fc, gain: x.gain, q: x.q })), grid);
      const ours = responseDb(r.bands, grid);
      let s = 0, k = 0;
      f.forEach((fr, i) => { if (fr <= 10000) { s += ((db[i] as number) - (ours[i] as number)) ** 2; k++; } });
      expect(Math.sqrt(s / k), id).toBeLessThan(1.5);
    }
  });
});
