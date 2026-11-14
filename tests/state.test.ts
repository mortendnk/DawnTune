/**
 * App-Zustand gegen den Mock: Sync-Status, Änderungen während eines Writes, ungesendete Arbeit beim Reconnect,
 * Pegel. Echte Pausen (ein Write ≈ 1 s), daher längere Timeouts.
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
/** Bänder, die der Mock in Bank 9 hält, als Register-Tupel. */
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
  it('nach dem Verbinden zeigt die App den Gerätezustand und ist synchron', async () => {
    await connectMock();
    expect(app.current.origin).toBe('device');
    expect(app.sync).toBe('synced');
  });

  it('Änderung während eines laufenden Writes wird nachgesendet (kein falsches „synced“)', async () => {
    await connectMock();
    app.beginEdit();
    app.setBand(3, { gain: 3 });
    await until(() => app.sync === 'sending');
    app.beginEdit();
    app.setBand(5, { gain: -4 }); // während des Writes
    await until(() => app.sync === 'synced' && deviceBands(mock) === currentBands(), 10000);
    expect(deviceBands(mock)).toBe(currentBands());
  }, 15000);

  it('ungesendete Arbeit überlebt einen Reconnect und wird gesendet; Undo bleibt erhalten', async () => {
    await connectMock();
    await connection.disconnect();
    app.beginEdit();
    app.setBand(2, { gain: -6.5 }); // offline bearbeitet
    const edited = currentBands();
    await connectMock(); // Mock startet mit Werkszustand
    expect(currentBands()).toBe(edited);
    await until(() => app.sync === 'synced', 10000);
    expect(deviceBands(mock)).toBe(edited);
    app.undo();
    expect(app.current.bands[2]!.gain).not.toBe(-6.5);
  }, 15000);

  it('No-op-Geste + extern geändertes Gerät: App übernimmt den Gerätezustand statt ihn zu überschreiben', async () => {
    await connectMock();
    await until(() => app.sync === 'synced');
    app.beginEdit();
    app.commit(); // z. B. Klick auf einen Bandpunkt ohne Bewegung
    await wait(600);
    // Gerät wird extern geändert (z. B. MOONDROP Hub): Band 1 auf 100 Hz
    const b0 = mock.banks.get(9)![0]!;
    b0[27] = 100; b0[28] = 0;
    const savesBefore = mock.saves;
    await connection.readAll();
    await wait(800);
    expect(app.current.bands[0]!.freq).toBe(100);
    expect(mock.saves).toBe(savesBefore); // nichts überschrieben
  }, 15000);

  it('Zurücksetzen: flache Bänder, Preamp und Pegel 0 dB auf dem Gerät; Undo stellt wieder her', async () => {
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

  it('Pegel live: nur 01 23 beim Ziehen, danach genau ein Speichern', async () => {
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
