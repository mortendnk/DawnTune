/**
 * Device session over any {@link HidTransport}. Port of Contour `MoondropSession.kt`:
 * - all operations run serialized through a queue (never in parallel),
 * - request/reply with timeout (1 s), match `d[0]==0x80 && d[1]==CMD` (+ band index),
 * - write = Hub "Write Cfg", only on EQ index 7/9, followed by a read-back of all 8 bands and a comparison.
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
  /** true if the index is a custom PEQ bank (7 or 9). */
  writable: boolean;
  raw: RawBand[];
  bands: Band[];
  globalGainRaw: number;
  /** null = 0x23 did not reply (validly). */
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
      if (id !== DAWN_PRO_2.reportId) return; // 0x03 buttons, 0x54: ignore
      const w = this.waiter;
      if (w && replyMatches(w.query, data)) {
        this.waiter = null;
        w.resolve(data);
      }
    });
  }

  dispose(): void { this.unsub(); }

  /** Runs `fn` exclusively (command queue). */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async send(payload: Uint8Array): Promise<void> {
    try {
      requireSendable(DAWN_PRO_2.reportId, payload); // first safeguard; the transport checks again
      await this.transport.send(DAWN_PRO_2.reportId, payload);
      hexlog.tx(DAWN_PRO_2.reportId, payload);
    } catch (e) {
      hexlog.error(`Send rejected/failed: ${(e as Error).message}`);
      throw e;
    }
  }

  private async request(query: Uint8Array): Promise<Uint8Array> {
    if (this.waiter) throw new Error('Internal error: parallel request');
    const reply = new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter?.query === query) this.waiter = null;
        reject(new TimeoutError(`No reply to ${query[0]?.toString(16)} ${query[1]?.toString(16)} after ${this.timeoutMs} ms`));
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

  /** One request with a single retry on timeout. */
  private async requestRetry(query: Uint8Array): Promise<Uint8Array> {
    try {
      return await this.request(query);
    } catch (e) {
      if (!(e instanceof TimeoutError)) throw e;
      hexlog.warn(`${e.message} – retrying once`);
      return this.request(query);
    }
  }

  private async readUnlocked(withPreGain: boolean): Promise<Snapshot> {
    const index = parseIndex(await this.requestRetry(indexQuery()));
    const raw: RawBand[] = [];
    for (let i = 0; i < DAWN_PRO_2.bandCount; i++) raw.push(parseBand(await this.requestRetry(bandQuery(i)), i, index));
    const globalGainRaw = parseGainRaw(await this.requestRetry(globalGainQuery()), CMD.GLOBAL_GAIN);
    const after = parseIndex(await this.requestRetry(indexQuery()));
    if (after !== index) throw new Error(`EQ index changed while reading (${index} → ${after})`);
    let preGainRawValue: number | null = null;
    if (withPreGain) {
      try {
        preGainRawValue = parseGainRaw(await this.request(preGainQuery()), CMD.PRE_GAIN);
      } catch (e) {
        hexlog.warn(`Pre-gain (0x23) not readable: ${(e as Error).message}`);
      }
    }
    return {
      index, writable: DAWN_PRO_2.writableIndexes.includes(index), raw, bands: raw.map(bandFromRaw), globalGainRaw, preGainRaw: preGainRawValue,
    };
  }

  /** Index, 8 bands, global gain, index (+ pre-gain best effort). Reads only. */
  read(withPreGain = true): Promise<Snapshot> {
    return this.run(() => this.readUnlocked(withPreGain));
  }

  /** Firmware `80 0C` (read only). */
  readFirmware(): Promise<Firmware> {
    return this.run(async () => {
      this.firmware = parseVersion(await this.requestRetry(versionQuery()));
      return this.firmware;
    });
  }

  /**
   * Writes 8 bands (+ pre-gain) as the Hub sequence and reads back. Throws before the first frame if the bands
   * violate limits or the device is not on EQ index 7/9.
   */
  write(bands: readonly Band[], preampDb: number | null): Promise<WriteResult> {
    const plan = planFor(bands, preampDb);
    if (plan.issues.length) return Promise.reject(new RangeError(plan.issues.join('; ')));
    return this.writeBands(plan.bands, plan.preampDb);
  }

  /**
   * Device test T5 (docs/TASK.md §8.3): ONLY `01 23 02 lo hi`, no commit, no `01 01 00`. Reads pre-gain before and after.
   * Clarifies whether the pre-gain takes effect immediately and whether it survives a replug without a flash save. Only on EQ index 7/9.
   */
  writePreGainOnly(db: number): Promise<{ beforeRaw: number | null; afterRaw: number | null; sentRaw: number; index: number }> {
    return this.run(async () => {
      const sentRaw = preGainRaw(db);
      const frame = preGainPayload(db);
      requireSendable(DAWN_PRO_2.reportId, frame);
      const index = parseIndex(await this.requestRetry(indexQuery()));
      if (!DAWN_PRO_2.writableIndexes.includes(index)) {
        throw new NotWritableError(`Device is on EQ index ${index} (factory preset). Nothing sent.`);
      }
      const readPre = async () => {
        try { return parseGainRaw(await this.request(preGainQuery()), CMD.PRE_GAIN); } catch (e) {
          hexlog.warn(`Pre-gain not readable: ${(e as Error).message}`);
          return null;
        }
      };
      const beforeRaw = await readPre();
      hexlog.info(`T5: sending pre-gain ${db} dB on its own (without 01 01 00), before: ${beforeRaw === null ? '?' : beforeRaw / 256} dB`);
      await this.send(frame);
      await this.sleep(PACING.gain);
      const afterRaw = await readPre();
      hexlog.info(`T5: pre-gain after sending ${afterRaw === null ? '?' : afterRaw / 256} dB (expected ${sentRaw / 256} dB)`);
      return { beforeRaw, afterRaw, sentRaw, index };
    });
  }

  /** Like {@link write}, but with finished band frames (e.g. byte-exact restore of a backup). */
  writeBands(bands: readonly BandWrite[], preampDb: number | null): Promise<WriteResult> {
    return this.run(async () => {
      // Preflight before any I/O
      writeSteps(bands, preampDb, 0).forEach((s) => requireSendable(DAWN_PRO_2.reportId, s.payload));
      const before = await this.readUnlocked(preampDb !== null);
      if (!before.writable) {
        throw new NotWritableError(`Device is on EQ index ${before.index} (factory preset). Nothing sent – writes only go to custom PEQ (7/9).`);
      }
      const steps = writeSteps(bands, preampDb, before.globalGainRaw);
      steps.forEach((s) => requireSendable(DAWN_PRO_2.reportId, s.payload));
      hexlog.info(`Write: ${steps.length} frames, EQ index ${before.index}`);
      for (const s of steps) {
        await this.send(s.payload);
        await this.sleep(s.delayAfterMs);
      }
      const after = await this.readUnlocked(preampDb !== null);
      const problems = compareReadback(bands, after.index, after.raw);
      if (preampDb !== null) {
        const want = preGainRaw(preampDb);
        if (after.preGainRaw === null) hexlog.warn('Pre-gain not confirmed (0x23 without a valid reply)');
        else if (after.preGainRaw !== want) problems.push(`Pre-gain ${want} → ${after.preGainRaw} (Q8.8)`);
      }
      if (problems.length) problems.push(`EQ index ${before.index} → ${after.index}`);
      const verified = problems.length === 0;
      (verified ? hexlog.info : hexlog.error)(verified ? 'Read-back identical ✓' : `Read-back differs: ${problems.join('; ')}`);
      return { verified, problems, before, after, sent: steps.length };
    });
  }
}
