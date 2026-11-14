/**
 * Die EINZIGE Pforte vor jedem sendReport. Jeder Transport (WebHID, Mock, Android) ruft {@link requireSendable}
 * mit der ungepolsterten Payload auf, bevor er sie auf 63 Byte auffüllt und sendet.
 *
 * Basis: Contour `MoondropCodec.requireSendable`, enger gefasst (Bandindex, Bank, Typ, Gain-Bereiche, Select-Index).
 * Erlaubt:
 *   Reads  80 0F 00 | 80 09 18 00 i 00 | 80 03 | 80 23 00 | 80 0C
 *   Writes 01 0F 01 {07|09} | 01 09 21 00 i 00 00 <20> f f q q g g T 00 B (00) | 01 0A 04 00 00 FF FF
 *          01 23 02 lo hi (−128..0 dB) | 01 03 02 lo hi (−18..0 dB) | 01 01 00
 * Alles andere wird abgelehnt; Flash löschen, Firmware, Flash-Reset, Offset-Save und Report 0x54 namentlich.
 */
import { DAWN_PRO_2 } from './device';
import { s16le, u16le } from './num';

export class ForbiddenFrameError extends Error {
  constructor(message: string) {
    super(`Frame gesperrt: ${message}`);
    this.name = 'ForbiddenFrameError';
  }
}

const READ = 0x80;
const WRITE = 0x01;

/** Payload entspricht exakt `expected`, gefolgt höchstens von Null-Padding (fehlende Bytes zählen als 0). */
function exact(p: Uint8Array, expected: readonly number[]): boolean {
  return expected.every((v, i) => (p[i] ?? 0) === v) && onlyPaddingAfter(p, expected.length);
}
/** Nach `len` Bytes darf nur Null-Padding folgen. */
function onlyPaddingAfter(p: Uint8Array, len: number): boolean {
  for (let i = len; i < p.length; i++) if (p[i] !== 0) return false;
  return true;
}

function fail(msg: string): never {
  throw new ForbiddenFrameError(msg);
}

export function requireSendable(reportId: number, payload: Uint8Array): void {
  if (reportId === 0x54) fail('Report 0x54 wird nie gesendet');
  if (reportId !== DAWN_PRO_2.reportId) fail(`Report-ID 0x${reportId.toString(16)} ist nicht 0x4B`);
  if (payload.length < 2 || payload.length > DAWN_PRO_2.payloadBytes) fail(`Payload-Länge ${payload.length}`);
  const op = payload[0] as number;
  const cmd = payload[1] as number;
  const h = (n: number) => n.toString(16).padStart(2, '0');

  if (op === READ) {
    switch (cmd) {
      case 0x0f:
        if (!exact(payload, [READ, 0x0f, 0x00])) fail('unbekannter Index-Read');
        return;
      case 0x09: {
        const i = payload[4] ?? 255;
        if (!(payload[2] === 0x18 && payload[3] === 0 && i < DAWN_PRO_2.bandCount && onlyPaddingAfter(payload, 5))) fail('unbekannter Band-Read');
        return;
      }
      case 0x03:
        if (!onlyPaddingAfter(payload, 2)) fail('unbekannter Global-Gain-Read');
        return;
      case 0x23:
        if (!onlyPaddingAfter(payload, 2)) fail('unbekannter Pre-Gain-Read');
        return;
      case 0x0c:
        if (!onlyPaddingAfter(payload, 2)) fail('unbekannter Versions-Read');
        return;
      default:
        fail(`Read 0x${h(cmd)} wird von der App nicht gesendet`);
    }
  }

  if (op !== WRITE) fail(`erstes Byte 0x${h(op)} ist weder Read (0x80) noch Write (0x01)`);

  switch (cmd) {
    case 0x05:
      return fail('01 05 ist Flash löschen');
    case 0xff:
      return fail('01 FF ist der Firmware-Upgrade-Einstieg');
    case 0x17:
      return fail('01 17 ist der Flash-Reset');
    case 0x04:
      return fail('01 04 ist der Offset-Save');
    case 0x09: {
      // 01 09 21 00 i 00 00 <20 Byte Koeff> f_lo f_hi q_lo q_hi g_lo g_hi TYP 00 BANK 00
      if (payload[2] !== 0x21 || payload[3] !== 0 || payload[5] !== 0 || payload[6] !== 0) fail('unbekannter Band-Write-Header');
      const index = payload[4] as number;
      if (index >= DAWN_PRO_2.bandCount) fail(`Bandindex ${index}`);
      const type = payload[33] as number;
      if (type < 1 || type > 5) fail(`Filtertyp ${type}`);
      if (payload[34] !== 0) fail('Byte 34 ≠ 0');
      const bank = payload[35] as number;
      if (!DAWN_PRO_2.writableIndexes.includes(bank)) fail(`Bank-Tag ${bank}`);
      if (!onlyPaddingAfter(payload, 36)) fail('Daten nach dem Bank-Tag');
      const f = u16le(payload, 27);
      const q = u16le(payload, 29);
      const g = s16le(payload, 31);
      if (f < DAWN_PRO_2.minFreq || f > DAWN_PRO_2.maxFreq) fail(`Frequenz ${f} Hz`);
      if (q < Math.round(DAWN_PRO_2.minQ * 256) || q > Math.round(DAWN_PRO_2.maxQ * 256)) fail(`Q-Register ${q}`);
      if (g < DAWN_PRO_2.minGain * 256 || g > DAWN_PRO_2.maxGain * 256) fail(`Gain-Register ${g}`);
      if ((type === 4 || type === 5) && g !== 0) fail('LP/HP mit Gain ≠ 0');
      return;
    }
    case 0x0a:
      if (!exact(payload, [WRITE, 0x0a, 0x04, 0x00, 0x00, 0xff, 0xff])) fail('unbekannter Commit');
      return;
    case 0x23: {
      if (payload[2] !== 2 || !onlyPaddingAfter(payload, 5)) fail('unbekannter Pre-Gain-Write');
      const v = s16le(payload, 3);
      if (v < DAWN_PRO_2.preGainMin * 256 || v > DAWN_PRO_2.preGainMax * 256) fail(`Pre-Gain ${v / 256} dB`);
      return;
    }
    case 0x03: {
      if (payload[2] !== 2 || !onlyPaddingAfter(payload, 5)) fail('unbekannter Global-Gain-Write');
      const v = s16le(payload, 3);
      if (v < DAWN_PRO_2.globalGainMin * 256 || v > DAWN_PRO_2.globalGainMax * 256) fail(`Global Gain ${v / 256} dB`);
      return;
    }
    case 0x0f: {
      if (payload[2] !== 1 || !onlyPaddingAfter(payload, 4)) fail('unbekannter Index-Write');
      const idx = payload[3] as number;
      if (!DAWN_PRO_2.writableIndexes.includes(idx)) fail(`Index-Switch auf ${idx}`);
      return;
    }
    case 0x01:
      if (!exact(payload, [WRITE, 0x01, 0x00])) fail('unbekannter Save (nur 01 01 00 erlaubt)');
      return;
    default:
      fail(`Write 0x${h(cmd)} wird von der App nicht gesendet`);
  }
}

/** true, wenn der Frame die Allowlist passiert. */
export function isSendable(reportId: number, payload: Uint8Array): boolean {
  try {
    requireSendable(reportId, payload);
    return true;
  } catch {
    return false;
  }
}
