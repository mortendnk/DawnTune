/**
 * Golden-Tests gegen Contours Testvektoren (Hub-Mitschnitt „Write Cfg“, echter Read-Log, Shelf-Q-Register, Gain-Frames).
 * Die Vektoren liegen in tests/vectors/dawn-pro-2.json und werden auch vom Android-Plugin geprüft.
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
/** Read-Log: ohne Report-ID (WebHID-Sicht). */
const log = vectors.readLog.map((f) => ({ tx: fromHex(f.tx).slice(1), rx: fromHex(f.rx ?? '').slice(1) }));
const hubFrames = vectors.hubWriteCfg.map(fromHex);

describe('Read-Log Dawn Pro 2 (FW 1.5, Bank 9)', () => {
  it('unsere Queries sind byte-genau die gesendeten Frames', () => {
    const ours = [indexQuery(), ...[0, 1, 2, 3, 4, 5, 6, 7].map(bandQuery), globalGainQuery()];
    expect(log.slice(0, 10).map((f) => trimZeros(hex(f.tx)))).toEqual(ours.map((q) => trimZeros(hex(q))));
    // die Log-Frames sind auf 63 Byte gepolstert
    expect(log.every((f) => f.tx.length === 63 && f.rx.length === 63)).toBe(true);
  });

  it('parst Index, Bänder und Global Gain wie Contour', () => {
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

  it('lehnt eine Band-Antwort mit falscher Bank oder falschem Index ab', () => {
    expect(() => parseBand(log[1]!.rx, 0, 7)).toThrow(/Bank/);
    expect(() => parseBand(log[1]!.rx, 1, 9)).toThrow(/Index/);
  });

  it('die gespeicherten Bänder entstehen bit-genau aus den Eingabewerten (Register + Koeffizienten)', () => {
    const idx = parseIndex(log[0]!.rx);
    vectors.readLogIntendedBands.forEach((b, i) => {
      const r = parseBand(log[1 + i]!.rx, i, idx);
      const w = bandWrite(i, b as Band);
      expect(hex(w.coefficients), `Band ${i}`).toBe(hex(r.coefficients));
      expect([w.freq, w.q8, w.gain8, w.type]).toEqual([r.freq, r.q8, r.gain8, r.type]);
    });
  });

  it('Register/256 als Q reproduziert die Koeffizienten NICHT (Biquad nutzt das ungerundete Q)', () => {
    const r = parseBand(log[1]!.rx, 0, 9);
    expect(hex(designCoefficientBytes(r.freq, 0, r.q8 / 256, 'PK'))).not.toBe(hex(r.coefficients));
  });
});

describe('Hub „Write Cfg“ (Beta 1.6.5, flaches EQ)', () => {
  /** Die Bänder des Mitschnitts mit den Koeffizientenbytes des Hubs. */
  const hubBands = hubFrames.slice(1, 9).map((f, i) => {
    const r = parseBand(Uint8Array.from([0x80, 0x09, 0x18, ...f.slice(3)]), i, 7);
    return { index: i, freq: r.freq, q8: r.q8, gain8: r.gain8, type: r.type as 2, coefficients: r.coefficients };
  });

  it('writeSteps erzeugt Frame für Frame den Mitschnitt', () => {
    const steps = writeSteps(hubBands, 0, 0);
    expect(steps.map((s) => trimZeros(hex(s.payload)))).toEqual(vectors.hubWriteCfg.map(trimZeros));
    expect(steps.map((s) => s.delayAfterMs)).toEqual([160, 35, 35, 35, 35, 35, 35, 35, 35, 60, 65, 65, 200]);
  });

  it('jeder Hub-Frame passiert die Allowlist', () => {
    for (const f of hubFrames) expect(() => requireSendable(0x4b, f)).not.toThrow();
  });

  it('aus den Eingabewerten entsteht die komplette Hub-Sequenz byte-genau (eigene Koeffizienten)', () => {
    const plan = planFor(vectors.hubIntendedBands as Band[], 0);
    expect(plan.issues).toEqual([]);
    const steps = writeSteps(plan.bands, plan.preampDb, 0);
    expect(steps.map((s) => trimZeros(hex(s.payload)))).toEqual(vectors.hubWriteCfg.map(trimZeros));
  });
});

describe('Register-Konventionen', () => {
  it('Shelf-Q-Register = Q × √2, PK/LP/HP unverändert (MoondropShelfQTest)', () => {
    for (const v of vectors.shelfQRegisters) {
      const band: Band = { type: v.type as FilterTypeName, freq: v.freq, gain: v.gain, q: v.q };
      const plan = planFor([band], null);
      expect(plan.issues).toEqual([]);
      expect(plan.bands[0]!.q8, v.type).toBe(v.q8);
    }
  });

  it('der Biquad bleibt beim beabsichtigten Q, nur das Register verschiebt sich', () => {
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

  it('LP/HP schreiben Gain 0', () => {
    expect(bandWrite(0, { type: 'LP', freq: 8000, gain: 6, q: 0.71 }).gain8).toBe(0);
  });

  it('neutrale Bänder: PK 0 dB Q 0.707 auf den Default-Frequenzen', () => {
    const plan = planFor([], null);
    expect(plan.bands.map((b) => b.freq)).toEqual([20, 60, 200, 600, 1400, 5400, 14000, 20000]);
    expect(plan.bands.every((b) => b.type === 2 && b.gain8 === 0 && b.q8 === 181)).toBe(true);
    expect(hex(neutralBand(0).coefficients)).toBe(hex(parseBand(log[1]!.rx, 0, 9).coefficients));
  });
});

describe('Grenzen und Ablehnung vor dem Senden', () => {
  it('meldet Werte außerhalb der Gerätegrenzen', () => {
    const issues = planFor([
      { type: 'PK', freq: 10, gain: 0, q: 1 },
      { type: 'PK', freq: 1000, gain: 13, q: 1 },
      { type: 'PK', freq: 1000, gain: 0, q: 11 },
      { type: 'HS', freq: 8000, gain: 0, q: 7.1 },
    ], 1).issues;
    expect(issues).toHaveLength(5);
  });

  it('Shelf ohne reelle Lösung wird abgelehnt (hohes Q, tiefer Cut)', () => {
    const plan = planFor([{ type: 'HS', freq: 8000, gain: -18, q: 7 }], null);
    expect(plan.issues.join()).toMatch(/reelle|Q30/);
  });

  it('mehr als 8 Bänder werden nicht abgeschnitten, sondern gemeldet', () => {
    const many: Band[] = Array.from({ length: 9 }, () => ({ type: 'PK', freq: 1000, gain: 0, q: 1 }));
    expect(planFor(many, null).issues.length).toBeGreaterThan(0);
  });

  it('Read-back-Vergleich findet jede Abweichung', () => {
    const idx = 9;
    const raws = [1, 2, 3, 4, 5, 6, 7, 8].map((k, i) => parseBand(log[k]!.rx, i, idx));
    const expected = raws.map((r) => ({ index: r.index, freq: r.freq, q8: r.q8, gain8: r.gain8, type: r.type as 2, coefficients: r.coefficients }));
    expect(compareReadback(expected, 9, raws)).toEqual([]);
    const changed = expected.map((e, i) => (i === 3 ? { ...e, gain8: e.gain8 + 1 } : e));
    expect(compareReadback(changed, 9, raws)).toEqual(['Band 4 Gain 1 → 0']);
  });

  it('Bandframe hat 37 Byte, Länge 0x21, Bank-Tag 07', () => {
    const p = bandPayload(bandWrite(2, { type: 'PK', freq: 250, gain: 10, q: 1 }));
    expect(p.length).toBe(37);
    expect(p[2]).toBe(0x21);
    expect(p[35]).toBe(7);
  });
});
