/**
 * Gerätesitzung über einen beliebigen {@link HidTransport}. Portierung von Contour `MoondropSession.kt`:
 * - alle Operationen laufen serialisiert durch eine Queue (nie parallel),
 * - Request/Reply mit Timeout (1 s), Match `d[0]==0x80 && d[1]==CMD` (+ Bandindex),
 * - Write = Hub „Write Cfg“, nur auf EQ-Index 7/9, danach Read-back aller 8 Bänder und Vergleich.
 */
import { requireSendable } from '../core/allowlist';
import {
  bandFromRaw, bandQuery, CMD, compareReadback, globalGainQuery, indexQuery, parseBand, parseGainRaw, parseIndex, parseVersion,
  planFor, preGainPayload, preGainQuery, preGainRaw, replyMatches, versionQuery, writeSteps, type BandWrite, type Firmware, type RawBand,
} from '../core/codec';
import { DAWN_PRO_2, PACING } from '../core/device';
import type { Band } from '../core/types';
import type { HidTransport } from '../transport/types';
import { hexlog } from './log';

export interface Snapshot {
  index: number;
  /** true, wenn der Index eine Custom-PEQ-Bank ist (7 oder 9). */
  writable: boolean;
  raw: RawBand[];
  bands: Band[];
  globalGainRaw: number;
  /** null = 0x23 hat nicht (gültig) geantwortet. */
  preGainRaw: number | null;
}

export interface WriteResult {
  verified: boolean;
  problems: string[];
  before: Snapshot;
  after: Snapshot;
  sent: number;
}

export class TimeoutError extends Error {}
export class NotWritableError extends Error {}

export interface SessionOptions {
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class DawnSession {
  private queue: Promise<unknown> = Promise.resolve();
  private waiter: { query: Uint8Array; resolve: (d: Uint8Array) => void } | null = null;
  private readonly unsub: () => void;
  private readonly timeoutMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  firmware: Firmware | null = null;

  constructor(readonly transport: HidTransport, opts: SessionOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? PACING.replyTimeout;
    this.sleep = opts.sleep ?? realSleep;
    this.unsub = transport.onReport((id, data) => {
      hexlog.rx(id, data);
      if (id !== DAWN_PRO_2.reportId) return; // 0x03 Tasten, 0x54: ignorieren
      const w = this.waiter;
      if (w && replyMatches(w.query, data)) {
        this.waiter = null;
        w.resolve(data);
      }
    });
  }

  dispose(): void { this.unsub(); }

  /** Führt `fn` exklusiv aus (Command-Queue). */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async send(payload: Uint8Array): Promise<void> {
    try {
      requireSendable(DAWN_PRO_2.reportId, payload); // erste Sicherung; der Transport prüft erneut
      await this.transport.send(DAWN_PRO_2.reportId, payload);
      hexlog.tx(DAWN_PRO_2.reportId, payload);
    } catch (e) {
      hexlog.error(`Senden abgelehnt/fehlgeschlagen: ${(e as Error).message}`);
      throw e;
    }
  }

  private async request(query: Uint8Array): Promise<Uint8Array> {
    if (this.waiter) throw new Error('Interner Fehler: parallele Anfrage');
    const reply = new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter?.query === query) this.waiter = null;
        reject(new TimeoutError(`Keine Antwort auf ${query[0]?.toString(16)} ${query[1]?.toString(16)} nach ${this.timeoutMs} ms`));
      }, this.timeoutMs);
      this.waiter = { query, resolve: (d) => { clearTimeout(timer); resolve(d); } };
    });
    try {
      await this.send(query);
    } catch (e) {
      this.waiter = null;
      reply.catch(() => undefined);
      throw e;
    }
    return reply;
  }

  /** Ein Request mit einem Wiederholungsversuch bei Timeout. */
  private async requestRetry(query: Uint8Array): Promise<Uint8Array> {
    try {
      return await this.request(query);
    } catch (e) {
      if (!(e instanceof TimeoutError)) throw e;
      hexlog.warn(`${e.message} – wiederhole einmal`);
      return this.request(query);
    }
  }

  private async readUnlocked(withPreGain: boolean): Promise<Snapshot> {
    const index = parseIndex(await this.requestRetry(indexQuery()));
    const raw: RawBand[] = [];
    for (let i = 0; i < DAWN_PRO_2.bandCount; i++) raw.push(parseBand(await this.requestRetry(bandQuery(i)), i, index));
    const globalGainRaw = parseGainRaw(await this.requestRetry(globalGainQuery()), CMD.GLOBAL_GAIN);
    const after = parseIndex(await this.requestRetry(indexQuery()));
    if (after !== index) throw new Error(`EQ-Index hat sich während des Lesens geändert (${index} → ${after})`);
    let preGainRawValue: number | null = null;
    if (withPreGain) {
      try {
        preGainRawValue = parseGainRaw(await this.request(preGainQuery()), CMD.PRE_GAIN);
      } catch (e) {
        hexlog.warn(`Pre-Gain (0x23) nicht lesbar: ${(e as Error).message}`);
      }
    }
    return {
      index, writable: DAWN_PRO_2.writableIndexes.includes(index), raw, bands: raw.map(bandFromRaw), globalGainRaw, preGainRaw: preGainRawValue,
    };
  }

  /** Index, 8 Bänder, Global Gain, Index (+ Pre-Gain best effort). Nur Reads. */
  read(withPreGain = true): Promise<Snapshot> {
    return this.run(() => this.readUnlocked(withPreGain));
  }

  /** Firmware `80 0C` (nur lesen). */
  readFirmware(): Promise<Firmware> {
    return this.run(async () => {
      this.firmware = parseVersion(await this.requestRetry(versionQuery()));
      return this.firmware;
    });
  }

  /**
   * Schreibt 8 Bänder (+ Pre-Gain) als Hub-Sequenz und liest zurück. Wirft vor dem ersten Frame, wenn die Bänder
   * Grenzen verletzen oder das Gerät nicht auf EQ-Index 7/9 steht.
   */
  write(bands: readonly Band[], preampDb: number | null): Promise<WriteResult> {
    const plan = planFor(bands, preampDb);
    if (plan.issues.length) return Promise.reject(new RangeError(plan.issues.join('; ')));
    return this.writeBands(plan.bands, plan.preampDb);
  }

  /**
   * Gerätetest T5 (TASK.md §8.3): NUR `01 23 02 lo hi`, kein Commit, kein `01 01 00`. Liest Pre-Gain davor und danach.
   * Klärt, ob der Pre-Gain sofort wirkt und ob er ohne Flash-Save einen Replug überlebt. Nur auf EQ-Index 7/9.
   */
  writePreGainOnly(db: number): Promise<{ beforeRaw: number | null; afterRaw: number | null; sentRaw: number; index: number }> {
    return this.run(async () => {
      const sentRaw = preGainRaw(db);
      const frame = preGainPayload(db);
      requireSendable(DAWN_PRO_2.reportId, frame);
      const index = parseIndex(await this.requestRetry(indexQuery()));
      if (!DAWN_PRO_2.writableIndexes.includes(index)) {
        throw new NotWritableError(`Gerät steht auf EQ-Index ${index} (Werkspreset). Nichts gesendet.`);
      }
      const readPre = async () => {
        try { return parseGainRaw(await this.request(preGainQuery()), CMD.PRE_GAIN); } catch (e) {
          hexlog.warn(`Pre-Gain nicht lesbar: ${(e as Error).message}`);
          return null;
        }
      };
      const beforeRaw = await readPre();
      hexlog.info(`T5: Pre-Gain ${db} dB einzeln senden (ohne 01 01 00), vorher ${beforeRaw === null ? '?' : beforeRaw / 256} dB`);
      await this.send(frame);
      await this.sleep(PACING.gain);
      const afterRaw = await readPre();
      hexlog.info(`T5: Pre-Gain nach dem Senden ${afterRaw === null ? '?' : afterRaw / 256} dB (erwartet ${sentRaw / 256} dB)`);
      return { beforeRaw, afterRaw, sentRaw, index };
    });
  }

  /** Wie {@link write}, aber mit fertigen Bandframes (z. B. Byte-genaues Zurückschreiben eines Backups). */
  writeBands(bands: readonly BandWrite[], preampDb: number | null): Promise<WriteResult> {
    return this.run(async () => {
      // Preflight vor jedem I/O
      writeSteps(bands, preampDb, 0).forEach((s) => requireSendable(DAWN_PRO_2.reportId, s.payload));
      const before = await this.readUnlocked(preampDb !== null);
      if (!before.writable) {
        throw new NotWritableError(`Gerät steht auf EQ-Index ${before.index} (Werkspreset). Nichts gesendet – nur auf Custom-PEQ (7/9) wird geschrieben.`);
      }
      const steps = writeSteps(bands, preampDb, before.globalGainRaw);
      steps.forEach((s) => requireSendable(DAWN_PRO_2.reportId, s.payload));
      hexlog.info(`Write: ${steps.length} Frames, EQ-Index ${before.index}`);
      for (const s of steps) {
        await this.send(s.payload);
        await this.sleep(s.delayAfterMs);
      }
      const after = await this.readUnlocked(preampDb !== null);
      const problems = compareReadback(bands, after.index, after.raw);
      if (preampDb !== null) {
        const want = preGainRaw(preampDb);
        if (after.preGainRaw === null) hexlog.warn('Pre-Gain nicht bestätigt (0x23 ohne gültige Antwort)');
        else if (after.preGainRaw !== want) problems.push(`Pre-Gain ${want} → ${after.preGainRaw} (Q8.8)`);
      }
      if (problems.length) problems.push(`EQ-Index ${before.index} → ${after.index}`);
      const verified = problems.length === 0;
      (verified ? hexlog.info : hexlog.error)(verified ? 'Read-back identisch ✓' : `Read-back abweichend: ${problems.join('; ')}`);
      return { verified, problems, before, after, sent: steps.length };
    });
  }
}
