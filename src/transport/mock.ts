/**
 * Simulierter Dawn Pro 2 (nach Contours `FakeDawn`, Verhalten des Testgeräts FW 1.5):
 * Bänke 7, 9 und Werkspreset 3; ignoriert den Index-Switch und speichert Bandframes in die AKTIVE Bank.
 * Startzustand von Bank 9 = echter Read-Log (Contour). Jeder Frame läuft durch dieselbe Allowlist wie am Gerät.
 */
import { DAWN_PRO_2 } from '../core/device';
import { fromHex, s16le } from '../core/num';
import { guardAndPad } from './guard';
import type { DeviceInfo, HidTransport, ReportListener } from './types';

/** Bank 9 des Testgeräts (Read-Log 21.10.2026, Contour), ohne Report-ID. */
const SEED_BANK_9 = [
  '80 09 18 00 00 00 00 00 00 00 40 ab 55 1e 80 83 b1 e1 3f 55 aa e1 7f 7d 4e 1e c0 14 00 b5 00 00 00 02 00 09',
  '80 09 18 00 01 00 00 00 00 00 40 f1 00 5b 80 90 3f a5 3f 0f ff a4 7f 70 c0 5a c0 3c 00 b5 00 00 00 02 00 09',
  '80 09 18 00 02 00 00 00 00 00 40 55 56 2f 81 c0 71 d3 3e ab a9 d0 7e 40 8e 2c c1 c8 00 b5 00 00 00 02 00 09',
  '80 09 18 00 03 00 00 00 00 00 40 db ce 8d 83 bf c5 8a 3c 25 31 72 7c 41 3a 75 c3 58 02 b5 00 00 00 02 00 09',
  '80 09 18 00 04 00 00 ac 77 cf 3e e7 2a a6 88 99 14 0b 39 19 d5 59 77 bc 73 25 c8 78 05 cd 00 00 fd 02 00 09',
  '80 09 18 00 05 00 00 ae cb 41 3e f1 1b 1c 93 cb 93 ce 35 0f e4 e3 6c 88 a0 ef cb 18 15 00 02 00 fd 02 00 09',
  '80 09 18 00 06 00 00 e1 26 24 3a 9f 88 60 c2 a7 e2 15 2b 61 77 9f 3d 79 f6 c5 da b0 36 00 02 00 fb 02 00 09',
  '80 09 18 00 07 00 00 00 00 00 40 41 24 51 ec 60 a7 0c 0c bf db ae 13 a0 58 f3 f3 20 4e b5 00 00 00 02 00 09',
];

export interface MockOptions {
  /** Aktiver EQ-Index beim Start (9 = Testgerät, 3 = Werkspreset). */
  index?: number;
  /** Gerät folgt dem Index-Switch (Default false wie das Testgerät). */
  followsSelect?: boolean;
  /** Gerät speichert keine Bandframes (Fehlerfall). */
  ignoreBands?: boolean;
  /** Antwortet nicht auf 0x23 (Pre-Gain-Layout unbewiesen). */
  noPreGainReply?: boolean;
  /** Antwortlatenz in ms (echtes Gerät: 4–8 ms). */
  latencyMs?: number;
  globalGainRaw?: number;
  preGainRaw?: number;
}

export class MockTransport implements HidTransport {
  readonly kind = 'mock' as const;
  readonly info: DeviceInfo = {
    vendorId: DAWN_PRO_2.vendorId,
    productId: DAWN_PRO_2.productId,
    productName: DAWN_PRO_2.productName,
    collections: ['UsagePage 0x000C Usage 0x0001 | In: 0x03(1 B), 0x4b(63 B), 0x54(63 B) | Out: 0x4b(63 B), 0x54(63 B) | Feature: – (Mock)'],
    variant: 'native',
  };
  readonly banks = new Map<number, Uint8Array[]>();
  index: number;
  globalGainRaw: number;
  preGainRaw: number;
  /** Alle gesendeten (gepolsterten) Frames, für Tests. */
  readonly sent: Uint8Array[] = [];
  saves = 0;
  private listeners = new Set<ReportListener>();
  private opened = false;

  constructor(private readonly opts: MockOptions = {}) {
    this.index = opts.index ?? 9;
    this.globalGainRaw = opts.globalGainRaw ?? 0;
    this.preGainRaw = opts.preGainRaw ?? 0;
    const seed = SEED_BANK_9.map((h) => pad(fromHex(h)));
    this.banks.set(9, seed);
    this.banks.set(7, seed.map((b) => withBank(b, 7)));
    this.banks.set(3, seed.map((b) => withBank(b, 3)));
  }

  async open(): Promise<void> { this.opened = true; }
  async close(): Promise<void> { this.opened = false; this.listeners.clear(); }
  onReport(cb: ReportListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async send(reportId: number, payload: Uint8Array): Promise<void> {
    if (!this.opened) throw new Error('Mock nicht geöffnet');
    const p = guardAndPad(reportId, payload);
    this.sent.push(p);
    if (p[0] === 0x01) this.applyWrite(p);
    else this.answer(p);
  }

  private applyWrite(p: Uint8Array): void {
    switch (p[1]) {
      case 0x09: {
        if (this.opts.ignoreBands) return;
        const bank = this.banks.get(this.index);
        if (!bank) return;
        const stored = p.slice();
        stored[0] = 0x80; stored[2] = 0x18; stored[35] = this.index;
        bank[p[4] as number] = stored;
        return;
      }
      case 0x0f:
        if (this.opts.followsSelect) this.index = p[3] as number;
        return;
      case 0x03: this.globalGainRaw = s16le(p, 3); return;
      case 0x23: this.preGainRaw = s16le(p, 3); return;
      case 0x01: this.saves++; return;
      default: return;
    }
  }

  private answer(q: Uint8Array): void {
    const out = new Uint8Array(DAWN_PRO_2.payloadBytes);
    out[0] = 0x80; out[1] = q[1] as number;
    switch (q[1]) {
      case 0x0f: out[3] = this.index; break;
      case 0x09: {
        const b = this.banks.get(this.index)?.[q[4] as number];
        if (!b) return;
        out.set(b);
        break;
      }
      case 0x03: out[2] = 2; out[3] = this.globalGainRaw & 255; out[4] = (this.globalGainRaw >> 8) & 255; break;
      case 0x23:
        if (this.opts.noPreGainReply) return;
        out[2] = 2; out[3] = this.preGainRaw & 255; out[4] = (this.preGainRaw >> 8) & 255; break; // SYNTHETISCH
      case 0x0c: out.set([0x03, 0x31, 0x2e, 0x35], 2); break; // SYNTHETISCH: "1.5"
      default: return;
    }
    const delay = this.opts.latencyMs ?? 5;
    setTimeout(() => { for (const l of this.listeners) l(DAWN_PRO_2.reportId, out); }, delay);
  }

  /** Simuliert die Tastenkombi / Werkspreset-Wechsel. */
  setIndex(i: number): void { this.index = i; }
}

function pad(p: Uint8Array): Uint8Array {
  const out = new Uint8Array(DAWN_PRO_2.payloadBytes);
  out.set(p);
  return out;
}
function withBank(b: Uint8Array, bank: number): Uint8Array {
  const c = b.slice();
  c[35] = bank;
  return c;
}
