/** Plain-text interpretation of a frame for the hex log. Display only, no logic. */
import { s16le, u16le } from '../core/num';
import { FILTER_NAMES, type FilterCode } from '../core/types';

const NAMES: Record<number, string> = {
  0x01: 'Save', 0x03: 'Global Gain', 0x09: 'Band', 0x0a: 'Commit', 0x0c: 'Version', 0x0f: 'EQ-Index', 0x23: 'Pre-Gain',
};

export function describeFrame(dir: 'tx' | 'rx', p: Uint8Array, reportId = 0x4b): string {
  if (reportId === 0x03) return 'Button report (ignored)';
  if (reportId !== 0x4b) return `Report 0x${reportId.toString(16)}`;
  const op = p[0], cmd = p[1] ?? -1;
  const name = NAMES[cmd] ?? `CMD 0x${cmd.toString(16)}`;
  const rw = op === 0x80 ? (dir === 'tx' ? 'Read' : 'Reply') : op === 0x01 ? 'Write' : `OP 0x${op?.toString(16)}`;
  if (cmd === 0x09 && p.length >= 36 && (dir === 'rx' || op === 0x01)) {
    const t = FILTER_NAMES[p[33] as FilterCode] ?? `type ${p[33]}`;
    return `${rw} ${name} ${(p[4] ?? 0) + 1}: ${t} ${u16le(p, 27)} Hz ${(s16le(p, 31) / 256).toFixed(2)} dB Qreg ${(s16le(p, 29) / 256).toFixed(3)} Bank ${p[35]}`;
  }
  if (cmd === 0x09) return `${rw} ${name} ${(p[4] ?? 0) + 1}`;
  if (cmd === 0x0f) return dir === 'rx' ? `${rw} ${name} = ${p[3]}` : op === 0x01 ? `${rw} ${name} → ${p[3]}` : `${rw} ${name}`;
  if ((cmd === 0x03 || cmd === 0x23) && (dir === 'rx' || op === 0x01)) return `${rw} ${name} ${(s16le(p, 3) / 256).toFixed(2)} dB`;
  if (cmd === 0x0c && dir === 'rx') return `${rw} ${name} "${new TextDecoder().decode(p.slice(3).filter((b) => b !== 0 && b >= 0x20 && b < 0x7f))}"`;
  return `${rw} ${name}`;
}
