/**
 * DawnTune Geräte-CLI (Desktop, node-hid): dieselbe Session, derselbe Codec und dieselbe Allowlist wie die App.
 *
 *   npx tsx tools/device-cli.ts info
 *   npx tsx tools/device-cli.ts read
 *   npx tsx tools/device-cli.ts backup <datei.json>
 *   npx tsx tools/device-cli.ts restore <datei.json>        (Bänder byte-genau inkl. Koeffizienten + Pre-Gain)
 *   npx tsx tools/device-cli.ts write-test                  (Testprofil, Read-back)
 *   npx tsx tools/device-cli.ts pregain <dB>                (T5: nur 01 23, kein Save)
 *   npx tsx tools/device-cli.ts watch <Sekunden>            (T3: Index/Gains/Band 1 pollen, Änderungen ausgeben)
 *
 * Jede Sitzung schreibt ein TX/RX-Log nach research/device-runs/.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import HID from 'node-hid';
import { bandWriteFromRaw, type RawBand } from '../src/core/codec';
import { DAWN_PRO_2 } from '../src/core/device';
import { fromHex, hex } from '../src/core/num';
import type { Band } from '../src/core/types';
import { hexlog } from '../src/device/log';
import { DawnSession, type Snapshot } from '../src/device/session';
import { guardAndPad } from '../src/transport/guard';
import type { DeviceInfo, HidTransport, ReportListener } from '../src/transport/types';

class NodeHidTransport implements HidTransport {
  readonly kind = 'webhid' as const; // Desktop-Pfad
  readonly info: DeviceInfo;
  private dev: HID.HIDAsync | null = null;
  private listeners = new Set<ReportListener>();
  constructor(private readonly d: HID.Device) {
    this.info = {
      vendorId: d.vendorId, productId: d.productId, productName: d.product ?? '',
      collections: [`UsagePage 0x${(d.usagePage ?? 0).toString(16)} Usage 0x${(d.usage ?? 0).toString(16)} Interface ${d.interface}`],
      variant: d.product === DAWN_PRO_2.productName ? 'native' : 'unknown',
    };
  }
  async open(): Promise<void> {
    if (this.info.variant !== 'native') throw new Error(`Nicht unterstützt: "${this.info.productName}"`);
    this.dev = await HID.HIDAsync.open(this.d.path!);
    this.dev.on('data', (buf: Buffer) => {
      const id = buf[0] ?? 0;
      const data = Uint8Array.from(buf.subarray(1));
      for (const l of this.listeners) l(id, data);
    });
    this.dev.on('error', (e: Error) => hexlog.error(`HID: ${e.message}`));
  }
  async send(reportId: number, payload: Uint8Array): Promise<void> {
    const padded = guardAndPad(reportId, payload);
    const n = await this.dev!.write([reportId, ...padded]);
    if (n !== padded.length + 1) throw new Error(`write: ${n} von ${padded.length + 1} Byte`);
  }
  onReport(cb: ReportListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  async close(): Promise<void> {
    this.listeners.clear();
    const d = this.dev;
    this.dev = null;
    if (d) await d.close().catch(() => undefined);
  }
  descriptor(): string | null {
    return null; // node-hid liefert unter Windows keinen Report-Deskriptor
  }
}

const RUN_DIR = join(process.cwd(), 'research', 'device-runs');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function table(s: Snapshot): string {
  const rows = s.raw.map((r, i) => {
    const b = s.bands[i] as Band;
    return `  ${i + 1}  ${b.type.padEnd(2)} ${String(r.freq).padStart(5)} Hz  ${(r.gain8 / 256).toFixed(2).padStart(6)} dB  Q ${b.q.toFixed(3).padStart(6)} (Reg ${r.q8})  Typ ${r.type}  Bank ${r.bank}`;
  });
  return [`EQ-Index ${s.index} (${s.writable ? 'Custom-PEQ' : 'Werkspreset'})  Global ${s.globalGainRaw / 256} dB  Pre-Gain ${s.preGainRaw === null ? '?' : s.preGainRaw / 256 + ' dB'}`, ...rows].join('\n');
}

interface Backup { device: DeviceInfo; index: number; globalGainRaw: number; preGainRaw: number | null; bands: { hex: string }[] }

function rawToHex(r: RawBand): string {
  // Antwortformat rekonstruieren: 80 09 18 00 i 00 00 <Koeff> f q g T 00 Bank
  const p = new Uint8Array(36);
  p.set([0x80, 0x09, 0x18, 0, r.index, 0, 0]);
  p.set(r.coefficients, 7);
  const f = r.freq & 0xffff, q = r.q8 & 0xffff, g = r.gain8 & 0xffff;
  p.set([f & 255, f >> 8, q & 255, q >> 8, g & 255, g >> 8, r.type, 0, r.bank], 27);
  return hex(p);
}

/** Liest jede Sekunde alle Werte und protokolliert Änderungen. Verbindung bleibt offen; nach Abstecken wird neu geöffnet. */
async function monitor(secs: number): Promise<void> {
  const out: string[] = [];
  const say = (s: string) => { console.log(s); out.push(s); };
  const flush = () => {
    mkdirSync(RUN_DIR, { recursive: true });
    writeFileSync(join(RUN_DIR, `${stamp}-monitor.log`), out.join('\n') + '\n');
  };
  say(`Monitor ${secs} s: Index, Global, Pre-Gain, alle Bänder (Register)`);
  let last = '';
  let t: NodeHidTransport | null = null;
  let session: DawnSession | null = null;
  const drop = async () => { session?.dispose(); session = null; if (t) await t.close(); t = null; };
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    let key: string;
    try {
      if (!session) {
        const d = HID.devices().find((x) => x.vendorId === DAWN_PRO_2.vendorId && x.productId === DAWN_PRO_2.productId && x.usagePage === 0x0c);
        if (!d) throw new Error('nicht verbunden');
        t = new NodeHidTransport(d);
        await t.open();
        session = new DawnSession(t, { timeoutMs: 500 });
      }
      const s = await session.read(true);
      key = `Index ${s.index} | Global ${s.globalGainRaw / 256} | Pre ${s.preGainRaw === null ? '?' : s.preGainRaw / 256} | ` +
        s.raw.map((r) => `${r.type}/${r.freq}/${r.gain8 / 256}/${r.q8}`).join(' ');
    } catch (e) {
      key = (e as Error).message === 'nicht verbunden' ? 'nicht verbunden' : `Fehler: ${(e as Error).message}`;
      await drop();
    }
    if (key !== last) { say(`${new Date().toLocaleTimeString()}  ${key}`); last = key; flush(); }
    await new Promise((r) => setTimeout(r, 1000));
  }
  await drop();
  flush();
}

async function main(): Promise<void> {
  const [cmd = 'read', arg] = process.argv.slice(2);
  if (cmd === 'monitor') return monitor(Number(arg ?? 120));
  const devs = HID.devices().filter((d) => d.vendorId === DAWN_PRO_2.vendorId);
  if (!devs.length) throw new Error('Kein Moondrop-Gerät (VID 35D8) gefunden');
  for (const d of devs) console.log(`Gerät: "${d.product}" ${d.vendorId.toString(16)}:${d.productId.toString(16)} UsagePage 0x${(d.usagePage ?? 0).toString(16)} Usage ${d.usage} Interface ${d.interface}`);
  const target = devs.find((d) => d.productId === DAWN_PRO_2.productId && d.usagePage === 0x0c) ?? devs[0]!;
  const t = new NodeHidTransport(target);
  await t.open();
  const session = new DawnSession(t);
  const out: string[] = [];
  const say = (s: string) => { console.log(s); out.push(s); };
  try {
    if (cmd === 'info') {
      say(`Report-Deskriptor: ${t.descriptor() ?? '(node-hid liefert keinen)'}`);
      const fw = await session.readFirmware();
      say(`Firmware: "${fw.text}" roh ${hex(fw.raw.slice(0, 12))}`);
    } else if (cmd === 'read') {
      const fw = await session.readFirmware();
      say(`Firmware: "${fw.text}" roh ${hex(fw.raw.slice(0, 12))}`);
      say(table(await session.read(true)));
    } else if (cmd === 'backup') {
      if (!arg) throw new Error('Dateiname fehlt');
      const s = await session.read(true);
      const b: Backup = { device: t.info, index: s.index, globalGainRaw: s.globalGainRaw, preGainRaw: s.preGainRaw, bands: s.raw.map((r) => ({ hex: rawToHex(r) })) };
      writeFileSync(arg, JSON.stringify(b, null, 1));
      say(table(s));
      say(`Backup → ${arg}`);
    } else if (cmd === 'selftest') {
      // Backup → Testprofil → Grenzwerte → Pre-Gain einzeln → Backup zurück; Wiederherstellung auch bei Fehlern.
      const orig = await session.read(true);
      const origHex = orig.raw.map(rawToHex);
      const results: string[] = [];
      const check = (name: string, ok: boolean, detail = '') => { results.push(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ` – ${detail}` : ''}`); say(results[results.length - 1]!); };
      try {
        const t0 = performance.now();
        const w1 = await session.write([
          { type: 'LS', freq: 105, gain: 2.5, q: 0.7 }, { type: 'HS', freq: 10000, gain: -1.5, q: 0.7 },
          { type: 'PK', freq: 60, gain: 1, q: 1.2 }, { type: 'PK', freq: 250, gain: -2, q: 1.4 },
          { type: 'PK', freq: 1200, gain: 0.5, q: 0.9 }, { type: 'PK', freq: 3100, gain: -1.5, q: 2.5 },
          { type: 'PK', freq: 6000, gain: -2.5, q: 3 }, { type: 'PK', freq: 8500, gain: 1, q: 2 },
        ], -4.5);
        check('Testprofil schreiben + Read-back', w1.verified, `${(performance.now() - t0).toFixed(0)} ms ${w1.problems.join('; ')}`);
        const w2 = await session.write([
          { type: 'LS', freq: 20, gain: -18, q: 0.1 }, { type: 'HS', freq: 10000, gain: 6, q: 0.7 },
          { type: 'PK', freq: 20000, gain: 12, q: 10 }, { type: 'PK', freq: 20, gain: -18, q: 0.1 },
          { type: 'LP', freq: 18000, gain: 0, q: 0.71 }, { type: 'HP', freq: 20, gain: 0, q: 0.71 },
          { type: 'PK', freq: 1000, gain: -0.1, q: 7.07 }, { type: 'HS', freq: 8000, gain: -6, q: 1.5 },
        ], -12);
        check('Grenzwerte (Gain −18/+12, Q 0.1/10/7.07, LP/HP, HS +6 dB, Pre −12) + Read-back', w2.verified, w2.problems.join('; '));
        const p = await session.writePreGainOnly(-13.7);
        check('Pre-Gain einzeln (−13.7 dB)', p.afterRaw === p.sentRaw, `gelesen ${p.afterRaw === null ? '?' : p.afterRaw / 256} dB`);
      } catch (e) {
        check('Ablauf', false, (e as Error).message);
      } finally {
        const writes = orig.raw.map(bandWriteFromRaw);
        const r = await session.writeBands(writes, orig.preGainRaw === null ? null : orig.preGainRaw / 256);
        const now = (await session.read(true)).raw.map(rawToHex);
        check('Ursprungszustand byte-genau zurück', r.verified && now.every((h, i) => h === origHex[i]), r.problems.join('; '));
      }
      say(`\nErgebnis: ${results.every((x) => x.startsWith('OK')) ? 'ALLE OK' : 'FEHLER'}`);
    } else if (cmd === 'restore') {
      if (!arg) throw new Error('Dateiname fehlt');
      const b = JSON.parse(readFileSync(arg, 'utf-8')) as Backup;
      const writes = b.bands.map((x, i) => {
        const p = fromHex(x.hex);
        const r: RawBand = {
          index: i, freq: p[27]! | (p[28]! << 8), q8: ((p[29]! | (p[30]! << 8)) << 16) >> 16, gain8: ((p[31]! | (p[32]! << 8)) << 16) >> 16,
          type: p[33]!, bank: p[35]!, coefficients: p.slice(7, 27), coefficientsQ30: [],
        };
        return bandWriteFromRaw(r);
      });
      const r = await session.writeBands(writes, b.preGainRaw === null ? null : b.preGainRaw / 256);
      say(table(r.after));
      say(r.verified ? 'Wiederhergestellt, Read-back byte-genau identisch ✓' : `Abweichung: ${r.problems.join('; ')}`);
    } else if (cmd === 'write-test') {
      const profile: Band[] = [
        { type: 'LS', freq: 105, gain: 2.5, q: 0.7 }, { type: 'HS', freq: 10000, gain: -1.5, q: 0.7 },
        { type: 'PK', freq: 60, gain: 1, q: 1.2 }, { type: 'PK', freq: 250, gain: -2, q: 1.4 },
        { type: 'PK', freq: 1200, gain: 0.5, q: 0.9 }, { type: 'PK', freq: 3100, gain: -1.5, q: 2.5 },
        { type: 'PK', freq: 6000, gain: -2.5, q: 3 }, { type: 'PK', freq: 8500, gain: 1, q: 2 },
      ];
      const t0 = performance.now();
      const r = await session.write(profile, -4.5);
      say(table(r.after));
      say(`${r.verified ? 'Write verifiziert ✓' : `Abweichung: ${r.problems.join('; ')}`} (${r.sent} Frames, ${(performance.now() - t0).toFixed(0)} ms inkl. Reads)`);
    } else if (cmd === 'pregain') {
      const db = Number(arg);
      const r = await session.writePreGainOnly(db);
      say(`Pre-Gain einzeln: vorher ${r.beforeRaw === null ? '?' : r.beforeRaw / 256} dB → gesendet ${r.sentRaw / 256} dB → gelesen ${r.afterRaw === null ? '?' : r.afterRaw / 256} dB, EQ-Index ${r.index}`);
    } else if (cmd === 'watch') {
      const secs = Number(arg ?? 60);
      say(`Beobachte ${secs} s (Index, Global, Pre-Gain, Band 1) …`);
      let last = '';
      const end = Date.now() + secs * 1000;
      while (Date.now() < end) {
        const s = await session.read(true);
        const key = `Index ${s.index} Global ${s.globalGainRaw / 256} Pre ${s.preGainRaw === null ? '?' : s.preGainRaw / 256} Band1 ${s.raw[0]!.freq}/${s.raw[0]!.gain8}/${s.raw[0]!.q8}/T${s.raw[0]!.type}`;
        if (key !== last) { say(`${new Date().toLocaleTimeString()}  ${key}`); last = key; }
        await new Promise((r) => setTimeout(r, 700));
      }
    } else {
      throw new Error(`Unbekannter Befehl ${cmd}`);
    }
  } finally {
    session.dispose();
    await t.close();
    mkdirSync(RUN_DIR, { recursive: true });
    const file = join(RUN_DIR, `${stamp}-${cmd}.log`);
    writeFileSync(file, `# DawnTune device-cli ${cmd} ${arg ?? ''}\n${out.join('\n')}\n\n# TX/RX\n${hexlog.exportText()}\n`);
    console.log(`Log → ${file}`);
  }
}

main().catch((e: Error) => { console.error(`FEHLER: ${e.message}`); process.exit(1); });
