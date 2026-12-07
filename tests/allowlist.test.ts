import { describe, expect, it } from 'vitest';
import { ForbiddenFrameError, isSendable, requireSendable } from '../src/core/allowlist';
import {
  bandPayload, bandQuery, bandWrite, commitPayload, globalGainQuery, globalGainRawPayload, indexQuery, preGainPayload,
  preGainQuery, savePayload, selectPayload, versionQuery,
} from '../src/core/codec';
import { fromHex } from '../src/core/num';

const ok = (h: string, id = 0x4b) => expect(isSendable(id, fromHex(h)), h).toBe(true);
const no = (h: string, why: RegExp, id = 0x4b) => expect(() => requireSendable(id, fromHex(h)), h).toThrow(why);

describe('Allowlist: forbidden frames', () => {
  it('flash erase, firmware, flash reset, offset save', () => {
    no('01 05 01 04', /flash erase/);
    no('01 05 00', /flash erase/);
    no('01 ff 00', /firmware update entry/);
    no('01 17 00', /flash reset/);
    no('01 04 00', /offset save/);
  });

  it('Report 0x54 and foreign report IDs', () => {
    no('80 0c', /0x54/, 0x54);
    no('80 0c', /0x4B/, 0x03);
  });

  it('devicePEQ commands of other Moondrop devices (DAC filter, LED, balance, DAC gain, DAC mode)', () => {
    for (const c of ['11', '18', '16', '19', '1d']) {
      no(`01 ${c} 01 01`, /not sent by the app/);
      no(`80 ${c} 00`, /not sent by the app/);
    }
  });

  it('devicePEQ variants of known commands', () => {
    no('01 01 01 00', /unknown save/); // enable + persist (WalkPlay)
    no('01 0a 04 00 00 ff ff 01', /unknown commit/);
    no('01 0a 04 09 00 ff ff', /unknown commit/); // enableAllPEQ with index
    // Band frame with the devicePEQ length byte 0x18
    const w = bandPayload(bandWrite(0, { type: 'PK', freq: 1000, gain: 3, q: 1 }));
    w[2] = 0x18;
    expect(() => requireSendable(0x4b, w)).toThrow(ForbiddenFrameError);
  });

  it('values outside the limits', () => {
    no('01 23 02 00 01', /pre-gain/); // +1 dB
    no('01 03 02 00 01', /global gain/);
    no('01 03 02 00 ed', /global gain/); // −19 dB
    no('01 0f 01 03', /index switch/); // factory preset
    const band = (mut: (p: Uint8Array) => void) => {
      const p = bandPayload(bandWrite(1, { type: 'PK', freq: 1000, gain: 3, q: 1 }));
      mut(p);
      return () => requireSendable(0x4b, p);
    };
    expect(band((p) => (p[4] = 8))).toThrow(/band index/);
    expect(band((p) => (p[33] = 6))).toThrow(/filter type/);
    expect(band((p) => (p[35] = 3))).toThrow(/bank tag/);
    expect(band((p) => (p[36] = 1))).toThrow(/data after the bank tag/);
    expect(band((p) => { p[27] = 10; p[28] = 0; })).toThrow(/frequency/);
    expect(band((p) => { p[31] = 0x00; p[32] = 0x0d; })).toThrow(/gain register/); // +13 dB
  });

  it('unknown opcodes and broken lengths', () => {
    no('02 0f 00', /neither read/);
    no('80', /payload length/);
    expect(() => requireSendable(0x4b, new Uint8Array(64))).toThrow(/payload length/);
    no('80 0f 01', /index read/);
    no('80 09 18 00 08 00', /band read/);
  });
});

describe('Allowlist: everything the app sends passes', () => {
  it('Reads', () => {
    for (const q of [indexQuery(), versionQuery(), globalGainQuery(), preGainQuery(), ...[0, 1, 2, 3, 4, 5, 6, 7].map(bandQuery)]) {
      expect(isSendable(0x4b, q)).toBe(true);
    }
  });
  it('Writes, also padded to 63 bytes', () => {
    const frames = [
      selectPayload(7), commitPayload(), savePayload(), preGainPayload(-3), preGainPayload(-128), globalGainRawPayload(-18 * 256),
      bandPayload(bandWrite(0, { type: 'LS', freq: 105, gain: 6, q: 0.7 })),
      bandPayload(bandWrite(7, { type: 'HP', freq: 20, gain: 0, q: 0.71 })),
    ];
    for (const f of frames) {
      expect(isSendable(0x4b, f)).toBe(true);
      const padded = new Uint8Array(63);
      padded.set(f);
      expect(isSendable(0x4b, padded)).toBe(true);
    }
    ok('01 0f 01 09');
  });
});
