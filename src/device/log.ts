/** TX/RX hex log for the debug panel. Framework-free (subscribe pattern, compatible with Svelte stores). */
import { hex } from '../core/num';
import { describeFrame } from './describe';

export type LogKind = 'tx' | 'rx' | 'info' | 'warn' | 'error';
export interface LogEntry {
  id: number;
  t: number;
  kind: LogKind;
  text: string;
  reportId?: number;
  hex?: string;
}

const MAX = 2000;
let entries: LogEntry[] = [];
let nextId = 1;
const subs = new Set<(e: readonly LogEntry[]) => void>();

function push(e: Omit<LogEntry, 'id' | 't'>): void {
  entries = [...entries.slice(-(MAX - 1)), { ...e, id: nextId++, t: performance.now() }];
  for (const s of subs) s(entries);
}

export const hexlog = {
  subscribe(fn: (e: readonly LogEntry[]) => void): () => void {
    subs.add(fn);
    fn(entries);
    return () => subs.delete(fn);
  },
  tx(reportId: number, payload: Uint8Array): void {
    push({ kind: 'tx', reportId, hex: trim(hex(payload)), text: describeFrame('tx', payload) });
  },
  rx(reportId: number, data: Uint8Array): void {
    push({ kind: 'rx', reportId, hex: trim(hex(data)), text: describeFrame('rx', data, reportId) });
  },
  info(text: string): void { push({ kind: 'info', text }); },
  warn(text: string): void { push({ kind: 'warn', text }); },
  error(text: string): void { push({ kind: 'error', text }); },
  clear(): void {
    entries = [];
    for (const s of subs) s(entries);
  },
  all(): readonly LogEntry[] { return entries; },
  /** Text export (time ms, direction, report ID, hex, interpretation). */
  exportText(): string {
    const t0 = entries[0]?.t ?? 0;
    return entries
      .map((e) => `${(e.t - t0).toFixed(1).padStart(9)} ${e.kind.toUpperCase().padEnd(5)} ${e.reportId !== undefined ? e.reportId.toString(16).padStart(2, '0') + ' ' : ''}${e.hex ?? ''}${e.hex ? '  # ' : ''}${e.text}`)
      .join('\n');
  },
};

/** Omit trailing zero padding in the log (… indicates that it was shortened). */
function trim(h: string): string {
  const t = h.replace(/( 00)+$/, '');
  return t.length < h.length ? `${t} …` : t;
}
