/**
 * Frames of the native Moondrop protocol (Dawn Pro 2, 35D8:011D). Payloads WITHOUT report ID, unpadded;
 * the transport pads them to 63 bytes. Port of Contour `MoondropCodec.kt` (Apache-2.0).
 */
import { DAWN_PRO_2, PACING } from './device';
import { designCoefficientBytes, EncodeError } from './dsp';
import { jsRound, s16le, s32le, toInt32, u16le } from './num';
import type { Band, FilterCode, FilterTypeName } from './types';
import { FILTER_NAMES, FilterType, isPass, isShelf } from './types';

export const READ = 0x80;
export const WRITE = 0x01;
export const CMD = {
  SAVE: 0x01,
  GLOBAL_GAIN: 0x03,
  BAND: 0x09,
  COMMIT: 0x0a,
  VERSION: 0x0c,
  EQ_INDEX: 0x0f,
  PRE_GAIN: 0x23,
} as const;

export const BAND_PAYLOAD_BYTES = 37;

// ---- Reads ---------------------------------------------------------------------------------------------------------

export const indexQuery = (): Uint8Array => Uint8Array.of(READ, CMD.EQ_INDEX, 0);
export const versionQuery = (): Uint8Array => Uint8Array.of(READ, CMD.VERSION);
export const globalGainQuery = (): Uint8Array => Uint8Array.of(READ, CMD.GLOBAL_GAIN);
export const preGainQuery = (): Uint8Array => Uint8Array.of(READ, CMD.PRE_GAIN, 0);
export function bandQuery(index: number): Uint8Array {
  if (!(Number.isInteger(index) && index >= 0 && index < DAWN_PRO_2.bandCount)) throw new RangeError(`Band index ${index}`);
  return Uint8Array.of(READ, CMD.BAND, 0x18, 0, index, 0);
}

/** Does a reply match the query? `d[0]==0x80 && d[1]==CMD`, for a band also the index. */
export function replyMatches(query: Uint8Array, reply: Uint8Array): boolean {
  if (reply[0] !== READ || reply[1] !== query[1]) return false;
  if (query[1] === CMD.BAND) return reply[4] === query[4];
  return true;
}

export class ParseError extends Error {}
function need(cond: boolean, msg: string): asserts cond {
  if (!cond) throw new ParseError(msg);
}
function header(p: Uint8Array, cmd: number, minLen: number): void {
  need(p.length >= minLen, `Reply too short (${p.length} < ${minLen})`);
  need(p[0] === READ && p[1] === cmd, `wrong reply ${p[0]?.toString(16)} ${p[1]?.toString(16)} to 0x${cmd.toString(16)}`);
}

export function parseIndex(p: Uint8Array): number {
  header(p, CMD.EQ_INDEX, 4);
  need(p[2] === 0, 'EQ index header d[2] ≠ 0');
  return p[3] as number;
}

/** Q8.8 gain (global 0x03 or pre 0x23) as a raw value. */
export function parseGainRaw(p: Uint8Array, cmd: typeof CMD.GLOBAL_GAIN | typeof CMD.PRE_GAIN): number {
  header(p, cmd, 5);
  return s16le(p, 3);
}

export interface Firmware { text: string; raw: number[] }
/** Like MDHUB: bytes after the 3-byte header without zeros as UTF-8. Layout on the Dawn unproven → also show `raw`. */
export function parseVersion(p: Uint8Array): Firmware {
  header(p, CMD.VERSION, 4);
  const text = new TextDecoder().decode(p.slice(3).filter((b) => b !== 0));
  return { text, raw: Array.from(p) };
}

export interface RawBand {
  index: number;
  freq: number;
  q8: number;
  gain8: number;
  type: number;
  bank: number;
  coefficients: Uint8Array;
  /** b0, b1, b2, −a1, −a2 as signed Q30. */
  coefficientsQ30: number[];
}

export function parseBand(p: Uint8Array, index: number, expectedBank: number): RawBand {
  header(p, CMD.BAND, 36);
  need(p[2] === 0x18 && p[3] === 0 && p[4] === index && p[5] === 0 && p[6] === 0, `Band header / index echo missing (Band ${index})`);
  need(p[35] === expectedBank, `Band ${index}: bank ${p[35]} ≠ active EQ index ${expectedBank}`);
  const freq = u16le(p, 27);
  const q8 = s16le(p, 29);
  const gain8 = s16le(p, 31);
  const type = p[33] as number;
  need(type === 0 || (type >= 1 && type <= 5), `Band ${index}: unknown type ${type}`);
  if (type !== 0) need(freq >= 11 && freq <= 23999 && q8 > 0, `Band ${index}: invalid registers`);
  return {
    index, freq, q8, gain8, type, bank: p[35] as number,
    coefficients: p.slice(7, 27),
    coefficientsQ30: [0, 1, 2, 3, 4].map((k) => s32le(p, 7 + k * 4)),
  };
}

/** Raw band → band in the user domain (shelf Q / √2). */
export function bandFromRaw(r: RawBand): Band {
  const type: FilterTypeName = FILTER_NAMES[r.type as FilterCode] ?? 'PK';
  const qReg = r.q8 / 256;
  return {
    type,
    freq: r.freq,
    gain: isPass(type) ? 0 : r.gain8 / 256,
    q: isShelf(type) ? qReg / DAWN_PRO_2.shelfQScale : qReg,
    enabled: r.type !== 0,
  };
}

// ---- Writes --------------------------------------------------------------------------------------------------------

export interface BandWrite {
  index: number;
  freq: number;
  q8: number;
  gain8: number;
  type: FilterCode;
  coefficients: Uint8Array;
}

/**
 * Band as the Hub writes it: registers rounded (freq whole Hz, Q and gain Q8.8, shelf Q × √2),
 * biquad from the UNROUNDED user values at 96 kHz with the intended Q.
 */
export function bandWrite(index: number, band: Band, coefficients?: Uint8Array): BandWrite {
  if (!(Number.isInteger(index) && index >= 0 && index < DAWN_PRO_2.bandCount)) throw new EncodeError(`Band index ${index}`);
  const type = FilterType[band.type];
  const scale = isShelf(band.type) ? DAWN_PRO_2.shelfQScale : 1;
  const freq = toInt32(jsRound(band.freq));
  const q8 = toInt32(jsRound(band.q * scale * 256));
  const gain8 = isPass(band.type) ? 0 : toInt32(jsRound(band.gain * 256));
  const coeff = coefficients ?? designCoefficientBytes(band.freq, band.gain, band.q, band.type);
  if (coeff.length !== 20) throw new EncodeError('20 coefficient bytes expected');
  if (!(freq >= 1 && freq <= 65535 && q8 >= 1 && q8 <= 32767 && gain8 >= -32768 && gain8 <= 32767)) throw new EncodeError(`Band ${index + 1}: registers outside the format`);
  return { index, freq, q8, gain8, type, coefficients: coeff };
}

export function neutralBand(index: number): BandWrite {
  return bandWrite(index, { type: 'PK', freq: DAWN_PRO_2.defaultFreqs[index] as number, gain: 0, q: DAWN_PRO_2.neutralQ });
}

/** `01 09 21 00 i 00 00` + coeff + f + q + g + type + 00 + bank + 00 (37 bytes). */
export function bandPayload(w: BandWrite, bank: number = DAWN_PRO_2.writableIndex): Uint8Array {
  const p = new Uint8Array(BAND_PAYLOAD_BYTES);
  p.set([WRITE, CMD.BAND, 0x21, 0, w.index, 0, 0], 0);
  p.set(w.coefficients, 7);
  const f = w.freq & 0xffff, q = w.q8 & 0xffff, g = w.gain8 & 0xffff;
  p.set([f & 255, f >> 8, q & 255, q >> 8, g & 255, g >> 8, w.type, 0, bank, 0], 27);
  return p;
}

export const selectPayload = (index: number): Uint8Array => Uint8Array.of(WRITE, CMD.EQ_INDEX, 1, index);
export const commitPayload = (): Uint8Array => Uint8Array.of(WRITE, CMD.COMMIT, 4, 0, 0, 0xff, 0xff);
export const savePayload = (): Uint8Array => Uint8Array.of(WRITE, CMD.SAVE, 0);

/** Pre-gain on the 0.1 dB grid as a Q8.8 raw value. */
export function preGainRaw(db: number): number {
  if (!(Number.isFinite(db) && db >= DAWN_PRO_2.preGainMin && db <= DAWN_PRO_2.preGainMax)) throw new EncodeError(`Pre-gain ${db} dB outside ${DAWN_PRO_2.preGainMin}..${DAWN_PRO_2.preGainMax}`);
  return toInt32(jsRound(db * 256));
}
export function preGainPayload(db: number): Uint8Array {
  const v = preGainRaw(db) & 0xffff;
  return Uint8Array.of(WRITE, CMD.PRE_GAIN, 2, v & 255, v >> 8);
}
/** Write the global gain back as read (the device ignores it, the Hub sends it anyway). */
export function globalGainRawPayload(raw: number): Uint8Array {
  const v = raw & 0xffff;
  return Uint8Array.of(WRITE, CMD.GLOBAL_GAIN, 2, v & 255, v >> 8);
}

export interface Plan { bands: BandWrite[]; preampDb: number | null; issues: string[] }

/** Checks the bands against the device limits (without throwing) and builds all 8 band frames; missing/disabled = neutral. */
export function planFor(bands: readonly Band[], preampDb: number | null): Plan {
  const d = DAWN_PRO_2;
  const issues: string[] = [];
  if (bands.length > d.bandCount) issues.push(`${bands.length} bands, the device has ${d.bandCount}`);
  if (preampDb !== null && !(Number.isFinite(preampDb) && preampDb >= d.preGainMin && preampDb <= d.preGainMax)) issues.push(`Pre-gain ${preampDb} dB outside ${d.preGainMin}..${d.preGainMax} dB`);
  const writes: BandWrite[] = [];
  for (let i = 0; i < d.bandCount; i++) {
    const b = bands[i];
    if (!b || b.enabled === false) { writes.push(neutralBand(i)); continue; }
    const n = i + 1;
    const before = issues.length;
    if (!(b.type in FilterType)) issues.push(`Band ${n}: unknown type ${String(b.type)}`);
    if (!(Number.isFinite(b.freq) && b.freq >= d.minFreq && b.freq <= d.maxFreq)) issues.push(`Band ${n}: ${b.freq} Hz outside ${d.minFreq}–${d.maxFreq} Hz`);
    if (!isPass(b.type) && !(Number.isFinite(b.gain) && b.gain >= d.minGain && b.gain <= d.maxGain)) issues.push(`Band ${n}: ${b.gain} dB outside ${d.minGain}..${d.maxGain} dB`);
    const scale = isShelf(b.type) ? d.shelfQScale : 1;
    if (!(Number.isFinite(b.q) && b.q >= d.minQ / scale && b.q <= d.maxQ / scale)) issues.push(`Band ${n}: Q ${b.q} outside ${+(d.minQ / scale).toFixed(3)}–${+(d.maxQ / scale).toFixed(3)}`);
    if (issues.length > before) { writes.push(neutralBand(i)); continue; }
    try {
      writes.push(bandWrite(i, b));
    } catch (e) {
      issues.push(`Band ${n}: ${(e as Error).message}`);
      writes.push(neutralBand(i));
    }
  }
  return { bands: writes, preampDb, issues };
}

export interface WriteStep { payload: Uint8Array; delayAfterMs: number; what: string }

/**
 * Hub "Write Cfg" frame by frame: `01 0F 01 07`, 8 bands (bank tag 07), commit, pre-gain (if given),
 * global gain as read, `01 01 00`.
 */
export function writeSteps(bands: readonly BandWrite[], preampDb: number | null, globalGainRaw: number): WriteStep[] {
  const d = DAWN_PRO_2;
  if (bands.length !== d.bandCount || !bands.every((b, i) => b.index === i)) throw new EncodeError(`A write covers all ${d.bandCount} bands in order`);
  const steps: WriteStep[] = [];
  steps.push({ payload: selectPayload(d.writableIndex), delayAfterMs: PACING.select, what: `Select EQ index ${d.writableIndex} (like the Hub; the device may ignore it)` });
  for (const b of bands) steps.push({ payload: bandPayload(b, d.writableIndex), delayAfterMs: PACING.band, what: `Band ${b.index + 1}` });
  steps.push({ payload: commitPayload(), delayAfterMs: PACING.commit, what: 'Apply coefficients' });
  if (preampDb !== null) steps.push({ payload: preGainPayload(preampDb), delayAfterMs: PACING.gain, what: `Pre-gain ${preampDb} dB` });
  steps.push({ payload: globalGainRawPayload(globalGainRaw), delayAfterMs: PACING.gain, what: 'Write global gain back unchanged' });
  steps.push({ payload: savePayload(), delayAfterMs: PACING.save, what: 'Save to flash' });
  return steps;
}

/** Read-back comparison: type, freq, Q8, gain8, bank and all 20 coefficient bytes. Empty list = identical. */
export function compareReadback(expected: readonly BandWrite[], bank: number, actual: readonly RawBand[]): string[] {
  const out: string[] = [];
  for (const e of expected) {
    const r = actual.find((a) => a.index === e.index);
    const n = e.index + 1;
    if (!r) { out.push(`Band ${n} missing`); continue; }
    if (r.type !== e.type) out.push(`Band ${n} Type ${e.type} → ${r.type}`);
    if (r.freq !== e.freq) out.push(`Band ${n} Freq ${e.freq} → ${r.freq}`);
    if (r.q8 !== e.q8) out.push(`Band ${n} Q ${e.q8} → ${r.q8}`);
    if (r.gain8 !== e.gain8) out.push(`Band ${n} Gain ${e.gain8} → ${r.gain8}`);
    if (r.bank !== bank) out.push(`Band ${n} Bank ${bank} → ${r.bank}`);
    if (!r.coefficients.every((v, i) => v === e.coefficients[i])) out.push(`Band ${n} coefficients differ`);
  }
  return out;
}

/** Raw band as BandWrite (byte-exact write-back of a state that was read). */
export function bandWriteFromRaw(r: RawBand): BandWrite {
  return { index: r.index, freq: r.freq, q8: r.q8, gain8: r.gain8, type: r.type as FilterCode, coefficients: r.coefficients.slice() };
}
