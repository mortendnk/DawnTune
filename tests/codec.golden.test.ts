/**
 * Golden tests against Contour's test vectors (Hub capture "Write Cfg", real read log, shelf Q registers, gain frames).
 * The vectors live in tests/vectors/dawn-pro-2.json and are also checked by the Android plugin.
 */
import { describe, expect, it } from 'vitest';
import vectors from './vectors/dawn-pro-2.json';
import {
  bandFromRaw, bandPayload, bandQuery, bandWrite, compareReadback, globalGainQuery, globalGainRawPayload, indexQuery,
  neutralBand, parseBand, parseGainRaw, parseIndex, planFor, preGainPayload, writeSteps, CMD,
} from '../src/core/codec';
import { requireSendable } from '../src/core/allowlist';
import { designCoefficientBytes } from '../src/core/dsp';
import { fromHex, hex } from '../src/core/num';
import type { Band, FilterTypeName } from '../src/core/types';

const trimZeros = (h: string) => h.replace(/( 00)+$/, '');
/** Read log: without report ID (WebHID view). */
const log = vectors.readLog.map((f) => ({ tx: fromHex(f.tx).slice(1), rx: fromHex(f.rx ?? '').slice(1) }));
const hubFrames = vectors.hubWriteCfg.map(fromHex);

describe('Read log Dawn Pro 2 (FW 1.5, bank 9)', () => {
  it('our queries are byte-for-byte the frames that were sent', () => {
    const ours = [indexQuery(), ...[0, 1, 2, 3, 4, 5, 6, 7].map(bandQuery), globalGainQuery()];
    expect(log.slice(0, 10).map((f) => trimZeros(hex(f.tx)))).toEqual(ours.map((q) => trimZeros(hex(q))));
    // the log frames are padded to 63 bytes
    expect(log.every((f) => f.tx.length === 63 && f.rx.length === 63)).toBe(true);
  });

  it('parses index, bands and global gain like Contour', () => {
    const idx = parseIndex(log[0]!.rx);
    expect(idx).toBe(9);
    const bands = [1, 2, 3, 4, 5, 6, 7, 8].map((k, i) => parseBand(log[k]!.rx, i, idx));
    expect(bands.every((b) => b.bank === 9)).toBe(true);
    expect(bands[0]).toMatchObject({ freq: 20, type: 2, q8: 181, gain8: 0 });
    expect(bands[4]).toMatchObject({ freq: 1400, q8: 205, gain8: -768 });
    expect(bandFromRaw(bands[4]!).gain).toBe(-3);
    expect(parseGainRaw(log[9]!.rx, CMD.GLOBAL_GAIN)).toBe(0);
    expect(parseIndex(log[10]!.rx)).toBe(9);
  });

  it('rejects a band reply with the wrong bank or wrong index', () => {
    expect(() => parseBand(log[1]!.rx, 0, 7)).toThrow(/bank/);
    expect(() => parseBand(log[1]!.rx, 1, 9)).toThrow(/index echo/);
  });

  it('the stored bands arise bit-exactly from the input values (registers + coefficients)', () => {
    const idx = parseIndex(log[0]!.rx);
    vectors.readLogIntendedBands.forEach((b, i) => {
      const r = parseBand(log[1 + i]!.rx, i, idx);
      const w = bandWrite(i, b as Band);
      expect(hex(w.coefficients), `Band ${i}`).toBe(hex(r.coefficients));
      expect([w.freq, w.q8, w.gain8, w.type]).toEqual([r.freq, r.q8, r.gain8, r.type]);
    });
  });

  it('Register/256 as Q does NOT reproduce the coefficients (the biquad uses the unrounded Q)', () => {
    const r = parseBand(log[1]!.rx, 0, 9);
    expect(hex(designCoefficientBytes(r.freq, 0, r.q8 / 256, 'PK'))).not.toBe(hex(r.coefficients));
  });
});

describe('Hub "Write Cfg" (Beta 1.6.5, flat EQ)', () => {
  /** The bands of the capture with the Hub's coefficient bytes. */
  const hubBands = hubFrames.slice(1, 9).map((f, i) => {
    const r = parseBand(Uint8Array.from([0x80, 0x09, 0x18, ...f.slice(3)]), i, 7);
    return { index: i, freq: r.freq, q8: r.q8, gain8: r.gain8, type: r.type as 2, coefficients: r.coefficients };
  });

  it('writeSteps reproduces the capture frame by frame', () => {
    const steps = writeSteps(hubBands, 0, 0);
    expect(steps.map((s) => trimZeros(hex(s.payload)))).toEqual(vectors.hubWriteCfg.map(trimZeros));
    expect(steps.map((s) => s.delayAfterMs)).toEqual([160, 35, 35, 35, 35, 35, 35, 35, 35, 60, 65, 65, 200]);
  });

  it('every Hub frame passes the allowlist', () => {
    for (const f of hubFrames) expect(() => requireSendable(0x4b, f)).not.toThrow();
  });

  it('the complete Hub sequence arises byte-exactly from the input values (own coefficients)', () => {
    const plan = planFor(vectors.hubIntendedBands as Band[], 0);
    expect(plan.issues).toEqual([]);
    const steps = writeSteps(plan.bands, plan.preampDb, 0);
    expect(steps.map((s) => trimZeros(hex(s.payload)))).toEqual(vectors.hubWriteCfg.map(trimZeros));
  });
});

describe('Register conventions', () => {
  it('shelf Q register = Q × √2, PK/LP/HP unchanged (MoondropShelfQTest)', () => {
    for (const v of vectors.shelfQRegisters) {
      const band: Band = { type: v.type as FilterTypeName, freq: v.freq, gain: v.gain, q: v.q };
      const plan = planFor([band], null);
      expect(plan.issues).toEqual([]);
      expect(plan.bands[0]!.q8, v.type).toBe(v.q8);
    }
  });

  it('the biquad keeps the intended Q, only the register shifts', () => {
    const w = bandWrite(0, { type: 'LS', freq: 100, gain: 5, q: 0.71 });
    expect(hex(w.coefficients)).toBe(hex(designCoefficientBytes(100, 5, 0.71, 'LS')));
    expect(w.q8).toBe(257);
  });

  it('Gain-Frames', () => {
    expect(hex(preGainPayload(-3))).toBe(vectors.gainFrames[0]!.hex);
    expect(hex(globalGainRawPayload(-6 * 256 + 128))).toBe(vectors.gainFrames[1]!.hex);
    expect(() => preGainPayload(1)).toThrow();
    expect(() => preGainPayload(-129)).toThrow();
  });

  it('LP/HP write gain 0', () => {
    expect(bandWrite(0, { type: 'LP', freq: 8000, gain: 6, q: 0.71 }).gain8).toBe(0);
  });

  it('neutral bands: PK 0 dB Q 0.707 at the default frequencies', () => {
    const plan = planFor([], null);
    expect(plan.bands.map((b) => b.freq)).toEqual([20, 60, 200, 600, 1400, 5400, 14000, 20000]);
    expect(plan.bands.every((b) => b.type === 2 && b.gain8 === 0 && b.q8 === 181)).toBe(true);
    expect(hex(neutralBand(0).coefficients)).toBe(hex(parseBand(log[1]!.rx, 0, 9).coefficients));
  });
});

describe('Limits and rejection before sending', () => {
  it('reports values outside the device limits', () => {
    const issues = planFor([
      { type: 'PK', freq: 10, gain: 0, q: 1 },
      { type: 'PK', freq: 1000, gain: 13, q: 1 },
      { type: 'PK', freq: 1000, gain: 0, q: 11 },
      { type: 'HS', freq: 8000, gain: 0, q: 7.1 },
    ], 1).issues;
    expect(issues).toHaveLength(5);
  });

  it('shelf without a real solution is rejected (high Q, deep cut)', () => {
    const plan = planFor([{ type: 'HS', freq: 8000, gain: -18, q: 7 }], null);
    expect(plan.issues.join()).toMatch(/real solution|Q30/);
  });

  it('more than 8 bands are not truncated but reported', () => {
    const many: Band[] = Array.from({ length: 9 }, () => ({ type: 'PK', freq: 1000, gain: 0, q: 1 }));
    expect(planFor(many, null).issues.length).toBeGreaterThan(0);
  });

  it('read-back comparison finds every difference', () => {
    const idx = 9;
    const raws = [1, 2, 3, 4, 5, 6, 7, 8].map((k, i) => parseBand(log[k]!.rx, i, idx));
    const expected = raws.map((r) => ({ index: r.index, freq: r.freq, q8: r.q8, gain8: r.gain8, type: r.type as 2, coefficients: r.coefficients }));
    expect(compareReadback(expected, 9, raws)).toEqual([]);
    const changed = expected.map((e, i) => (i === 3 ? { ...e, gain8: e.gain8 + 1 } : e));
    expect(compareReadback(changed, 9, raws)).toEqual(['Band 4 Gain 1 → 0']);
  });

  it('band frame has 37 bytes, length 0x21, bank tag 07', () => {
    const p = bandPayload(bandWrite(2, { type: 'PK', freq: 250, gain: 10, q: 1 }));
    expect(p.length).toBe(37);
    expect(p[2]).toBe(0x21);
    expect(p[35]).toBe(7);
  });
});
