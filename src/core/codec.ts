/**
 * Frames des nativen Moondrop-Protokolls (Dawn Pro 2, 35D8:011D). Payloads OHNE Report-ID, ungepolstert;
 * der Transport füllt auf 63 Byte auf. Portierung von Contour `MoondropCodec.kt` (Apache-2.0).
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
  if (!(Number.isInteger(index) && index >= 0 && index < DAWN_PRO_2.bandCount)) throw new RangeError(`Bandindex ${index}`);
  return Uint8Array.of(READ, CMD.BAND, 0x18, 0, index, 0);
}

/** Passt eine Antwort zur Anfrage? `d[0]==0x80 && d[1]==CMD`, beim Band zusätzlich der Index. */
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
  need(p.length >= minLen, `Antwort zu kurz (${p.length} < ${minLen})`);
  need(p[0] === READ && p[1] === cmd, `falsche Antwort ${p[0]?.toString(16)} ${p[1]?.toString(16)} auf 0x${cmd.toString(16)}`);
}

export function parseIndex(p: Uint8Array): number {
  header(p, CMD.EQ_INDEX, 4);
  need(p[2] === 0, 'EQ-Index-Header d[2] ≠ 0');
  return p[3] as number;
}

/** Q8.8-Gain (Global 0x03 oder Pre 0x23) als Rohwert. */
export function parseGainRaw(p: Uint8Array, cmd: typeof CMD.GLOBAL_GAIN | typeof CMD.PRE_GAIN): number {
  header(p, cmd, 5);
  return s16le(p, 3);
}

export interface Firmware { text: string; raw: number[] }
/** Wie MDHUB: Bytes nach dem 3-Byte-Header ohne Nullen als UTF-8. Layout am Dawn unbewiesen → `raw` mit anzeigen. */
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
  /** b0, b1, b2, −a1, −a2 als signed Q30. */
  coefficientsQ30: number[];
}

export function parseBand(p: Uint8Array, index: number, expectedBank: number): RawBand {
  header(p, CMD.BAND, 36);
  need(p[2] === 0x18 && p[3] === 0 && p[4] === index && p[5] === 0 && p[6] === 0, `Band-Header/Index-Echo fehlt (Band ${index})`);
  need(p[35] === expectedBank, `Band ${index}: Bank ${p[35]} ≠ aktiver EQ-Index ${expectedBank}`);
  const freq = u16le(p, 27);
  const q8 = s16le(p, 29);
  const gain8 = s16le(p, 31);
  const type = p[33] as number;
  need(type === 0 || (type >= 1 && type <= 5), `Band ${index}: unbekannter Typ ${type}`);
  if (type !== 0) need(freq >= 11 && freq <= 23999 && q8 > 0, `Band ${index}: ungültige Register`);
  return {
    index, freq, q8, gain8, type, bank: p[35] as number,
    coefficients: p.slice(7, 27),
    coefficientsQ30: [0, 1, 2, 3, 4].map((k) => s32le(p, 7 + k * 4)),
  };
}

/** Rohband → Band in der Nutzer-Domäne (Shelf-Q / √2). */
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
 * Band wie der Hub es schreibt: Register gerundet (Freq ganze Hz, Q und Gain Q8.8, Shelf-Q × √2),
 * Biquad aus den UNGERUNDETEN Nutzerwerten bei 96 kHz mit dem beabsichtigten Q.
 */
export function bandWrite(index: number, band: Band, coefficients?: Uint8Array): BandWrite {
  if (!(Number.isInteger(index) && index >= 0 && index < DAWN_PRO_2.bandCount)) throw new EncodeError(`Bandindex ${index}`);
  const type = FilterType[band.type];
  const scale = isShelf(band.type) ? DAWN_PRO_2.shelfQScale : 1;
  const freq = toInt32(jsRound(band.freq));
  const q8 = toInt32(jsRound(band.q * scale * 256));
  const gain8 = isPass(band.type) ? 0 : toInt32(jsRound(band.gain * 256));
  const coeff = coefficients ?? designCoefficientBytes(band.freq, band.gain, band.q, band.type);
  if (coeff.length !== 20) throw new EncodeError('20 Koeffizientenbytes erwartet');
  if (!(freq >= 1 && freq <= 65535 && q8 >= 1 && q8 <= 32767 && gain8 >= -32768 && gain8 <= 32767)) throw new EncodeError(`Band ${index + 1}: Register außerhalb des Formats`);
  return { index, freq, q8, gain8, type, coefficients: coeff };
}

export function neutralBand(index: number): BandWrite {
  return bandWrite(index, { type: 'PK', freq: DAWN_PRO_2.defaultFreqs[index] as number, gain: 0, q: DAWN_PRO_2.neutralQ });
}

/** `01 09 21 00 i 00 00` + Koeff + f + q + g + Typ + 00 + Bank + 00 (37 Byte). */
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

/** Pre-Gain auf dem 0.1-dB-Raster als Q8.8-Rohwert. */
export function preGainRaw(db: number): number {
  if (!(Number.isFinite(db) && db >= DAWN_PRO_2.preGainMin && db <= DAWN_PRO_2.preGainMax)) throw new EncodeError(`Pre-Gain ${db} dB außerhalb ${DAWN_PRO_2.preGainMin}..${DAWN_PRO_2.preGainMax}`);
  return toInt32(jsRound(db * 256));
}
export function preGainPayload(db: number): Uint8Array {
  const v = preGainRaw(db) & 0xffff;
  return Uint8Array.of(WRITE, CMD.PRE_GAIN, 2, v & 255, v >> 8);
}
/** Global Gain wie gelesen zurückschreiben (Gerät ignoriert ihn, der Hub sendet ihn trotzdem). */
export function globalGainRawPayload(raw: number): Uint8Array {
  const v = raw & 0xffff;
  return Uint8Array.of(WRITE, CMD.GLOBAL_GAIN, 2, v & 255, v >> 8);
}

export interface Plan { bands: BandWrite[]; preampDb: number | null; issues: string[] }

/** Prüft die Bänder gegen die Gerätegrenzen (ohne zu werfen) und baut alle 8 Bandframes; fehlende/deaktivierte = neutral. */
export function planFor(bands: readonly Band[], preampDb: number | null): Plan {
  const d = DAWN_PRO_2;
  const issues: string[] = [];
  if (bands.length > d.bandCount) issues.push(`${bands.length} Bänder, das Gerät hat ${d.bandCount}`);
  if (preampDb !== null && !(Number.isFinite(preampDb) && preampDb >= d.preGainMin && preampDb <= d.preGainMax)) issues.push(`Pre-Gain ${preampDb} dB außerhalb ${d.preGainMin}..${d.preGainMax} dB`);
  const writes: BandWrite[] = [];
  for (let i = 0; i < d.bandCount; i++) {
    const b = bands[i];
    if (!b || b.enabled === false) { writes.push(neutralBand(i)); continue; }
    const n = i + 1;
    const before = issues.length;
    if (!(b.type in FilterType)) issues.push(`Band ${n}: Typ ${String(b.type)} unbekannt`);
    if (!(Number.isFinite(b.freq) && b.freq >= d.minFreq && b.freq <= d.maxFreq)) issues.push(`Band ${n}: ${b.freq} Hz außerhalb ${d.minFreq}–${d.maxFreq} Hz`);
    if (!isPass(b.type) && !(Number.isFinite(b.gain) && b.gain >= d.minGain && b.gain <= d.maxGain)) issues.push(`Band ${n}: ${b.gain} dB außerhalb ${d.minGain}..${d.maxGain} dB`);
    const scale = isShelf(b.type) ? d.shelfQScale : 1;
    if (!(Number.isFinite(b.q) && b.q >= d.minQ / scale && b.q <= d.maxQ / scale)) issues.push(`Band ${n}: Q ${b.q} außerhalb ${+(d.minQ / scale).toFixed(3)}–${+(d.maxQ / scale).toFixed(3)}`);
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
 * Hub „Write Cfg“ Frame für Frame: `01 0F 01 07`, 8 Bänder (Bank-Tag 07), Commit, Pre-Gain (falls gegeben),
 * Global Gain wie gelesen, `01 01 00`.
 */
export function writeSteps(bands: readonly BandWrite[], preampDb: number | null, globalGainRaw: number): WriteStep[] {
  const d = DAWN_PRO_2;
  if (bands.length !== d.bandCount || !bands.every((b, i) => b.index === i)) throw new EncodeError(`Ein Write umfasst alle ${d.bandCount} Bänder in Reihenfolge`);
  const steps: WriteStep[] = [];
  steps.push({ payload: selectPayload(d.writableIndex), delayAfterMs: PACING.select, what: `EQ-Index ${d.writableIndex} wählen (wie Hub; Gerät ignoriert es ggf.)` });
  for (const b of bands) steps.push({ payload: bandPayload(b, d.writableIndex), delayAfterMs: PACING.band, what: `Band ${b.index + 1}` });
  steps.push({ payload: commitPayload(), delayAfterMs: PACING.commit, what: 'Koeffizienten übernehmen' });
  if (preampDb !== null) steps.push({ payload: preGainPayload(preampDb), delayAfterMs: PACING.gain, what: `Pre-Gain ${preampDb} dB` });
  steps.push({ payload: globalGainRawPayload(globalGainRaw), delayAfterMs: PACING.gain, what: 'Global Gain unverändert zurück' });
  steps.push({ payload: savePayload(), delayAfterMs: PACING.save, what: 'In Flash speichern' });
  return steps;
}

/** Read-back-Vergleich: Typ, Freq, Q8, Gain8, Bank und alle 20 Koeffizientenbytes. Leere Liste = identisch. */
export function compareReadback(expected: readonly BandWrite[], bank: number, actual: readonly RawBand[]): string[] {
  const out: string[] = [];
  for (const e of expected) {
    const r = actual.find((a) => a.index === e.index);
    const n = e.index + 1;
    if (!r) { out.push(`Band ${n} fehlt`); continue; }
    if (r.type !== e.type) out.push(`Band ${n} Typ ${e.type} → ${r.type}`);
    if (r.freq !== e.freq) out.push(`Band ${n} Freq ${e.freq} → ${r.freq}`);
    if (r.q8 !== e.q8) out.push(`Band ${n} Q ${e.q8} → ${r.q8}`);
    if (r.gain8 !== e.gain8) out.push(`Band ${n} Gain ${e.gain8} → ${r.gain8}`);
    if (r.bank !== bank) out.push(`Band ${n} Bank ${bank} → ${r.bank}`);
    if (!r.coefficients.every((v, i) => v === e.coefficients[i])) out.push(`Band ${n} Koeffizienten abweichend`);
  }
  return out;
}

/** Rohband als BandWrite (Byte-genaues Zurückschreiben eines gelesenen Zustands). */
export function bandWriteFromRaw(r: RawBand): BandWrite {
  return { index: r.index, freq: r.freq, q8: r.q8, gain8: r.gain8, type: r.type as FilterCode, coefficients: r.coefficients.slice() };
}
