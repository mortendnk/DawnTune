import { describe, expect, it } from 'vitest';
import { autoPreampDb, FreqGrid, responseDb } from '../src/core/dsp';
import { jsRound, toInt32 } from '../src/core/num';

describe('dsp', () => {
  const grid = new FreqGrid(Float64Array.of(1000, 30, 15000));

  it('PK has exactly the gain at f0', () => {
    expect(responseDb([{ type: 'PK', freq: 1000, gain: 6, q: 1 }], grid)[0]).toBeCloseTo(6, 6);
  });
  it('shelves reach the gain far into the passband', () => {
    expect(responseDb([{ type: 'LS', freq: 1000, gain: 6, q: 0.7 }], grid)[1]).toBeCloseTo(6, 1);
    expect(responseDb([{ type: 'HS', freq: 1000, gain: -4, q: 0.7 }], grid)[2]).toBeCloseTo(-4, 1);
  });
  it('disabled bands do not count', () => {
    expect(responseDb([{ type: 'PK', freq: 1000, gain: 6, q: 1, enabled: false }], grid)[0]).toBe(0);
  });
  it('auto preamp = −max, rounded down to 0.1 dB', () => {
    expect(autoPreampDb([{ type: 'PK', freq: 1000, gain: 6, q: 1 }])).toBe(-6);
    expect(autoPreampDb([{ type: 'PK', freq: 1000, gain: -6, q: 1 }])).toBe(0);
  });
  it('jsRound/toInt32 like JS', () => {
    expect(jsRound(-2.5)).toBe(-2);
    expect(jsRound(2.5)).toBe(3);
    expect(toInt32(2 ** 31)).toBe(-(2 ** 31));
    expect(toInt32(-1.9)).toBe(-1);
  });
});
