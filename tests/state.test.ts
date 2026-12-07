/**
 * App state against the mock: sync status, changes during a write, unsent work on reconnect,
 * level. Real pauses (one write ≈ 1 s), hence longer timeouts.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app/state.svelte';
import { connection } from '../src/device/connection.svelte';
import { MockTransport } from '../src/transport/mock';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('Timeout beim Warten');
    await wait(20);
  }
}
/** Bands the mock holds in bank 9, as register tuples. */
function deviceBands(mock: MockTransport): string {
  return mock.banks.get(9)!.map((b) => `${b[33]}/${b[27]! | (b[28]! << 8)}/${(((b[31]! | (b[32]! << 8)) << 16) >> 16)}`).join(',');
}
function currentBands(): string {
  return app.current.bands.map((b) => `${{ LS: 1, PK: 2, HS: 3, LP: 4, HP: 5 }[b.type]}/${Math.round(b.freq)}/${Math.round(b.gain * 256)}`).join(',');
}

let mock: MockTransport;
async function connectMock(): Promise<void> {
  mock = new MockTransport({ latencyMs: 1 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (connection as any).connect(mock);
  await until(() => connection.snapshot !== null);
}

beforeAll(async () => {
  await app.init();
  app.setSetting('autoSend', true);
  app.setSetting('levelLive', true);
});
afterEach(async () => {
  await until(() => app.sync !== 'sending');
  await connection.disconnect();
});

describe('App-Zustand', () => {
  it('after connecting the app shows the device state and is in sync', async () => {
    await connectMock();
    expect(app.current.origin).toBe('device');
    expect(app.sync).toBe('synced');
  });

  it('a change during a running write is sent afterwards (no false "synced")', async () => {
    await connectMock();
    app.beginEdit();
    app.setBand(3, { gain: 3 });
    await until(() => app.sync === 'sending');
    app.beginEdit();
    app.setBand(5, { gain: -4 }); // during the write
    await until(() => app.sync === 'synced' && deviceBands(mock) === currentBands(), 10000);
    expect(deviceBands(mock)).toBe(currentBands());
  }, 15000);

  it('unsent work survives a reconnect and is sent; undo is kept', async () => {
    await connectMock();
    await connection.disconnect();
    app.beginEdit();
    app.setBand(2, { gain: -6.5 }); // edited offline
    const edited = currentBands();
    await connectMock(); // mock starts in its initial state
    expect(currentBands()).toBe(edited);
    await until(() => app.sync === 'synced', 10000);
    expect(deviceBands(mock)).toBe(edited);
    app.undo();
    expect(app.current.bands[2]!.gain).not.toBe(-6.5);
  }, 15000);

  it('no-op gesture + externally changed device: the app adopts the device state instead of overwriting it', async () => {
    await connectMock();
    await until(() => app.sync === 'synced');
    app.beginEdit();
    app.commit(); // e.g. a click on a band point without movement
    await wait(600);
    // device is changed externally (e.g. MOONDROP Hub): band 1 to 100 Hz
    const b0 = mock.banks.get(9)![0]!;
    b0[27] = 100; b0[28] = 0;
    const savesBefore = mock.saves;
    await connection.readAll();
    await wait(800);
    expect(app.current.bands[0]!.freq).toBe(100);
    expect(mock.saves).toBe(savesBefore); // nothing overwritten
  }, 15000);

  it('reset: flat bands, preamp and level 0 dB on the device; undo restores', async () => {
    await connectMock();
    await until(() => app.sync === 'synced');
    app.beginEdit();
    app.setBand(1, { gain: 5 });
    app.setPreamp(-5);
    await until(() => app.sync === 'synced' && mock.preGainRaw === -5 * 256, 8000);
    app.resetFlat();
    await until(() => app.sync === 'synced' && mock.preGainRaw === 0, 8000);
    expect(app.current.bands.every((b) => b.type === 'PK' && b.gain === 0)).toBe(true);
    expect(deviceBands(mock)).toBe(currentBands());
    expect(app.settings.level).toBe(0);
    app.undo();
    expect(app.current.bands[1]!.gain).toBe(5);
    await until(() => app.sync === 'synced', 8000);
  }, 25000);

  it('live level: only 01 23 while dragging, then exactly one save', async () => {
    await connectMock();
    await until(() => app.sync === 'synced');
    const before = mock.sent.length;
    app.setLevel(-3, false);
    await wait(200);
    app.setLevel(-6, false);
    await wait(200);
    app.setLevel(-6, true);
    await until(() => mock.saves >= 1, 6000);
    await until(() => app.sync === 'synced');
    const writes = mock.sent.slice(before).filter((p) => p[0] === 0x01).map((p) => p[1]);
    expect(writes.slice(0, 2)).toEqual([0x23, 0x23]);
    expect(mock.saves).toBe(1);
    expect(mock.preGainRaw).toBe(Math.round(app.effectivePreamp * 256));
    app.setLevel(0, true);
    await until(() => mock.saves >= 2 && app.sync === 'synced', 6000);
  }, 20000);
});
