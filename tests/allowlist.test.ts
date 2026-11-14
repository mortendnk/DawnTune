import { describe, expect, it } from 'vitest';
import { ForbiddenFrameError, isSendable, requireSendable } from '../src/core/allowlist';
import {
  bandPayload, bandQuery, bandWrite, commitPayload, globalGainQuery, globalGainRawPayload, indexQuery, preGainPayload,
  preGainQuery, savePayload, selectPayload, versionQuery,
} from '../src/core/codec';
import { fromHex } from '../src/core/num';

const ok = (h: string, id = 0x4b) => expect(isSendable(id, fromHex(h)), h).toBe(true);
const no = (h: string, why: RegExp, id = 0x4b) => expect(() => requireSendable(id, fromHex(h)), h).toThrow(why);

describe('Allowlist: verbotene Frames', () => {
  it('Flash löschen, Firmware, Flash-Reset, Offset-Save', () => {
    no('01 05 01 04', /Flash löschen/);
    no('01 05 00', /Flash löschen/);
    no('01 ff 00', /Firmware/);
    no('01 17 00', /Flash-Reset/);
    no('01 04 00', /Offset-Save/);
  });

  it('Report 0x54 und fremde Report-IDs', () => {
    no('80 0c', /0x54/, 0x54);
    no('80 0c', /0x4B/, 0x03);
  });

  it('devicePEQ-Befehle anderer Moondrop-Geräte (DAC-Filter, LED, Balance, DAC-Gain, DAC-Mode)', () => {
    for (const c of ['11', '18', '16', '19', '1d']) {
      no(`01 ${c} 01 01`, /nicht gesendet/);
      no(`80 ${c} 00`, /nicht gesendet/);
    }
  });

  it('devicePEQ-Varianten bekannter Befehle', () => {
    no('01 01 01 00', /Save/); // enable + persist (WalkPlay)
    no('01 0a 04 00 00 ff ff 01', /Commit/);
    no('01 0a 04 09 00 ff ff', /Commit/); // enableAllPEQ mit Index
    // Bandframe mit devicePEQ-Längenbyte 0x18
    const w = bandPayload(bandWrite(0, { type: 'PK', freq: 1000, gain: 3, q: 1 }));
    w[2] = 0x18;
    expect(() => requireSendable(0x4b, w)).toThrow(ForbiddenFrameError);
  });

  it('Werte außerhalb der Grenzen', () => {
    no('01 23 02 00 01', /Pre-Gain/); // +1 dB
    no('01 03 02 00 01', /Global Gain/);
    no('01 03 02 00 ed', /Global Gain/); // −19 dB
    no('01 0f 01 03', /Index-Switch/); // Werkspreset
    const band = (mut: (p: Uint8Array) => void) => {
      const p = bandPayload(bandWrite(1, { type: 'PK', freq: 1000, gain: 3, q: 1 }));
      mut(p);
      return () => requireSendable(0x4b, p);
    };
    expect(band((p) => (p[4] = 8))).toThrow(/Bandindex/);
    expect(band((p) => (p[33] = 6))).toThrow(/Filtertyp/);
    expect(band((p) => (p[35] = 3))).toThrow(/Bank/);
    expect(band((p) => (p[36] = 1))).toThrow(/nach dem Bank-Tag/);
    expect(band((p) => { p[27] = 10; p[28] = 0; })).toThrow(/Frequenz/);
    expect(band((p) => { p[31] = 0x00; p[32] = 0x0d; })).toThrow(/Gain/); // +13 dB
  });

  it('unbekannte Opcodes und kaputte Längen', () => {
    no('02 0f 00', /weder Read/);
    no('80', /Länge/);
    expect(() => requireSendable(0x4b, new Uint8Array(64))).toThrow(/Länge/);
    no('80 0f 01', /Index-Read/);
    no('80 09 18 00 08 00', /Band-Read/);
  });
});

describe('Allowlist: alles, was die App sendet, passiert', () => {
  it('Reads', () => {
    for (const q of [indexQuery(), versionQuery(), globalGainQuery(), preGainQuery(), ...[0, 1, 2, 3, 4, 5, 6, 7].map(bandQuery)]) {
      expect(isSendable(0x4b, q)).toBe(true);
    }
  });
  it('Writes, auch auf 63 Byte gepolstert', () => {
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
