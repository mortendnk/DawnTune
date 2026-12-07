/**
 * The ONLY gate in front of every sendReport. Every transport (WebHID, Mock, Android) calls {@link requireSendable}
 * with the unpadded payload before it pads it to 63 bytes and sends it.
 *
 * Based on Contour `MoondropCodec.requireSendable`, but stricter (band index, bank, type, gain ranges, select index).
 * Allowed:
 *   Reads  80 0F 00 | 80 09 18 00 i 00 | 80 03 | 80 23 00 | 80 0C
 *   Writes 01 0F 01 {07|09} | 01 09 21 00 i 00 00 <20> f f q q g g T 00 B (00) | 01 0A 04 00 00 FF FF
 *          01 23 02 lo hi (−128..0 dB) | 01 03 02 lo hi (−18..0 dB) | 01 01 00
 * Everything else is rejected; flash erase, firmware, flash reset, offset save and report 0x54 explicitly by name.
 */
import { DAWN_PRO_2 } from './device';
import { s16le, u16le } from './num';

export class ForbiddenFrameError extends Error {
  constructor(message: string) {
    super(`Frame blocked: ${message}`);
    this.name = 'ForbiddenFrameError';
  }
}

const READ = 0x80;
const WRITE = 0x01;

/** Payload matches `expected` exactly, followed at most by zero padding (missing bytes count as 0). */
function exact(p: Uint8Array, expected: readonly number[]): boolean {
  return expected.every((v, i) => (p[i] ?? 0) === v) && onlyPaddingAfter(p, expected.length);
}
/** After `len` bytes only zero padding may follow. */
function onlyPaddingAfter(p: Uint8Array, len: number): boolean {
  for (let i = len; i < p.length; i++) if (p[i] !== 0) return false;
  return true;
}

function fail(msg: string): never {
  throw new ForbiddenFrameError(msg);
}

export function requireSendable(reportId: number, payload: Uint8Array): void {
  if (reportId === 0x54) fail('Report 0x54 is never sent');
  if (reportId !== DAWN_PRO_2.reportId) fail(`Report ID 0x${reportId.toString(16)} is not 0x4B`);
  if (payload.length < 2 || payload.length > DAWN_PRO_2.payloadBytes) fail(`payload length ${payload.length}`);
  const op = payload[0] as number;
  const cmd = payload[1] as number;
  const h = (n: number) => n.toString(16).padStart(2, '0');

  if (op === READ) {
    switch (cmd) {
      case 0x0f:
        if (!exact(payload, [READ, 0x0f, 0x00])) fail('unknown index read');
        return;
      case 0x09: {
        const i = payload[4] ?? 255;
        if (!(payload[2] === 0x18 && payload[3] === 0 && i < DAWN_PRO_2.bandCount && onlyPaddingAfter(payload, 5))) fail('unknown band read header');
        return;
      }
      case 0x03:
        if (!onlyPaddingAfter(payload, 2)) fail('unknown global gain read');
        return;
      case 0x23:
        if (!onlyPaddingAfter(payload, 2)) fail('unknown pre-gain read');
        return;
      case 0x0c:
        if (!onlyPaddingAfter(payload, 2)) fail('unknown version read');
        return;
      default:
        fail(`Read 0x${h(cmd)} is not sent by the app`);
    }
  }

  if (op !== WRITE) fail(`first byte 0x${h(op)} is neither read (0x80) nor write (0x01)`);

  switch (cmd) {
    case 0x05:
      return fail('01 05 is the flash erase');
    case 0xff:
      return fail('01 FF is the firmware update entry');
    case 0x17:
      return fail('01 17 is the flash reset');
    case 0x04:
      return fail('01 04 is the offset save');
    case 0x09: {
      // 01 09 21 00 i 00 00 <20 bytes coeff> f_lo f_hi q_lo q_hi g_lo g_hi TYP 00 BANK 00
      if (payload[2] !== 0x21 || payload[3] !== 0 || payload[5] !== 0 || payload[6] !== 0) fail('unknown band write header');
      const index = payload[4] as number;
      if (index >= DAWN_PRO_2.bandCount) fail(`band index ${index}`);
      const type = payload[33] as number;
      if (type < 1 || type > 5) fail(`filter type ${type}`);
      if (payload[34] !== 0) fail('byte 34 ≠ 0');
      const bank = payload[35] as number;
      if (!DAWN_PRO_2.writableIndexes.includes(bank)) fail(`bank tag ${bank}`);
      if (!onlyPaddingAfter(payload, 36)) fail('data after the bank tag');
      const f = u16le(payload, 27);
      const q = u16le(payload, 29);
      const g = s16le(payload, 31);
      if (f < DAWN_PRO_2.minFreq || f > DAWN_PRO_2.maxFreq) fail(`frequency ${f} Hz`);
      if (q < Math.round(DAWN_PRO_2.minQ * 256) || q > Math.round(DAWN_PRO_2.maxQ * 256)) fail(`Q register ${q}`);
      if (g < DAWN_PRO_2.minGain * 256 || g > DAWN_PRO_2.maxGain * 256) fail(`gain register ${g}`);
      if ((type === 4 || type === 5) && g !== 0) fail('LP/HP with gain ≠ 0');
      return;
    }
    case 0x0a:
      if (!exact(payload, [WRITE, 0x0a, 0x04, 0x00, 0x00, 0xff, 0xff])) fail('unknown commit');
      return;
    case 0x23: {
      if (payload[2] !== 2 || !onlyPaddingAfter(payload, 5)) fail('unknown pre-gain write');
      const v = s16le(payload, 3);
      if (v < DAWN_PRO_2.preGainMin * 256 || v > DAWN_PRO_2.preGainMax * 256) fail(`pre-gain ${v / 256} dB`);
      return;
    }
    case 0x03: {
      if (payload[2] !== 2 || !onlyPaddingAfter(payload, 5)) fail('unknown global gain write');
      const v = s16le(payload, 3);
      if (v < DAWN_PRO_2.globalGainMin * 256 || v > DAWN_PRO_2.globalGainMax * 256) fail(`global gain ${v / 256} dB`);
      return;
    }
    case 0x0f: {
      if (payload[2] !== 1 || !onlyPaddingAfter(payload, 4)) fail('unknown index write');
      const idx = payload[3] as number;
      if (!DAWN_PRO_2.writableIndexes.includes(idx)) fail(`index switch to ${idx}`);
      return;
    }
    case 0x01:
      if (!exact(payload, [WRITE, 0x01, 0x00])) fail('unknown save (only 01 01 00 allowed)');
      return;
    default:
      fail(`Write 0x${h(cmd)} is not sent by the app`);
  }
}

/** true if the frame passes the allowlist. */
export function isSendable(reportId: number, payload: Uint8Array): boolean {
  try {
    requireSendable(reportId, payload);
    return true;
  } catch {
    return false;
  }
}
