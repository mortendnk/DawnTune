import { describe, expect, it } from 'vitest';
import { DawnSession, NotWritableError } from '../src/device/session';
import { MockTransport, type MockOptions } from '../src/transport/mock';
import { hex } from '../src/core/num';
import { bandWriteFromRaw } from '../src/core/codec';
import type { HidTransport } from '../src/transport/types';
import type { Band } from '../src/core/types';

async function setup(opts: MockOptions = {}) {
  const mock = new MockTransport({ latencyMs: 0, ...opts });
  await mock.open();
  const session = new DawnSession(mock, { sleep: async () => {}, timeoutMs: 50 });
  return { mock, session };
}

const profile: Band[] = [
  { type: 'LS', freq: 105, gain: 4.5, q: 0.7 },
  { type: 'HS', freq: 10000, gain: -2, q: 0.7 },
  { type: 'PK', freq: 250, gain: -3.2, q: 1.4 },
  { type: 'PK', freq: 3200, gain: 2.1, q: 2.5 },
];

describe('DawnSession gegen Mock', () => {
  it('liest den Zustand des Testgeräts (Bank 9)', async () => {
    const { session } = await setup();
    const s = await session.read();
    expect(s.index).toBe(9);
    expect(s.writable).toBe(true);
    expect(s.bands.map((b) => b.freq)).toEqual([20, 60, 200, 600, 1400, 5400, 14000, 20000]);
    expect(s.bands[6]).toMatchObject({ type: 'PK', gain: -5, q: 2 });
    expect(s.preGainRaw).toBe(0);
    expect((await session.readFirmware()).text).toBe('1.5');
  });

  it('schreibt die Hub-Sequenz, liest zurück und verifiziert', async () => {
    const { mock, session } = await setup();
    const r = await session.write(profile, -4.5);
    expect(r.problems).toEqual([]);
    expect(r.verified).toBe(true);
    expect(r.after.index).toBe(9);
    expect(r.after.bands[0]).toMatchObject({ type: 'LS', freq: 105, gain: 4.5 });
    expect(r.after.bands[0]!.q).toBeCloseTo(0.7, 2);
    expect(r.after.preGainRaw).toBe(Math.round(-4.5 * 256));
    expect(mock.saves).toBe(1);
    const writes = mock.sent.filter((p) => p[0] === 0x01).map((p) => p[1]);
    expect(writes).toEqual([0x0f, 9, 9, 9, 9, 9, 9, 9, 9, 0x0a, 0x23, 0x03, 0x01]);
  });

  it('sendet auf einem Werkspreset nichts', async () => {
    const { mock, session } = await setup({ index: 3 });
    await expect(session.write(profile, 0)).rejects.toBeInstanceOf(NotWritableError);
    expect(mock.sent.every((p) => p[0] === 0x80)).toBe(true);
  });

  it('erkennt ein Gerät, das nichts speichert, und sendet danach nur noch Reads', async () => {
    const { mock, session } = await setup({ ignoreBands: true });
    const r = await session.write(profile, null);
    expect(r.verified).toBe(false);
    expect(r.problems.join()).toMatch(/Band 1/);
    const last = mock.sent.map((p) => p[0]).lastIndexOf(0x01);
    expect(hex(mock.sent[last]!.slice(0, 3))).toBe('01 01 00');
    expect(mock.sent.slice(last + 1).every((p) => p[0] === 0x80)).toBe(true);
  });

  it('ungültige Bänder: kein einziger Frame', async () => {
    const { mock, session } = await setup();
    await expect(session.write([{ type: 'PK', freq: 1000, gain: 20, q: 1 }], 0)).rejects.toThrow(/Band 1/);
    expect(mock.sent).toHaveLength(0);
  });

  it('Pre-Gain ohne Antwort: Write trotzdem verifiziert, Pre-Gain unbestätigt', async () => {
    const { session } = await setup({ noPreGainReply: true });
    const r = await session.write(profile, -3);
    expect(r.verified).toBe(true);
    expect(r.after.preGainRaw).toBeNull();
  });

  it('Backup Byte-genau zurückschreiben', async () => {
    const { mock, session } = await setup();
    const original = mock.banks.get(9)!.map((b) => hex(b));
    const before = await session.read();
    await session.write(profile, null);
    expect(mock.banks.get(9)!.map((b) => hex(b))).not.toEqual(original);
    const r = await session.writeBands(before.raw.map(bandWriteFromRaw), null);
    expect(r.verified).toBe(true);
    expect(mock.banks.get(9)!.map((b) => hex(b))).toEqual(original);
  });

  it('serialisiert parallele Aufrufe', async () => {
    const { session } = await setup({ latencyMs: 1 });
    const [a, b, c] = await Promise.all([session.read(), session.readFirmware(), session.read(false)]);
    expect(a.index).toBe(9);
    expect(b.text).toBe('1.5');
    expect(c.preGainRaw).toBeNull();
  });

  it('T5: Pre-Gain einzeln – genau ein Write-Frame 01 23, kein Save', async () => {
    const { mock, session } = await setup({ preGainRaw: -512 });
    const r = await session.writePreGainOnly(-6);
    expect(r).toMatchObject({ beforeRaw: -512, afterRaw: -1536, sentRaw: -1536, index: 9 });
    const writes = mock.sent.filter((p) => p[0] === 0x01);
    expect(writes.map((p) => hex(p.slice(0, 5)))).toEqual(['01 23 02 00 fa']);
    expect(mock.saves).toBe(0);
  });

  it('T5: auf Werkspreset nichts senden', async () => {
    const { mock, session } = await setup({ index: 3 });
    await expect(session.writePreGainOnly(-6)).rejects.toBeInstanceOf(NotWritableError);
    expect(mock.sent.every((p) => p[0] === 0x80)).toBe(true);
  });

  it('Timeout, wenn das Gerät nicht antwortet', async () => {
    const silent: HidTransport = {
      kind: 'mock', info: new MockTransport().info,
      open: async () => {}, close: async () => {}, send: async () => {}, onReport: () => () => {},
    };
    const session = new DawnSession(silent, { timeoutMs: 10, sleep: async () => {} });
    await expect(session.read()).rejects.toThrow(/Keine Antwort/);
  });
});
