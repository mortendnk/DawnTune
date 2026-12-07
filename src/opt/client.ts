/** Promise interface to the optimizer worker. Older, superseded requests are discarded (latest wins). */
import type { FitOptions, FitResult } from './optimizer';
import type { FitRequest } from './worker';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (r: FitResult) => void; reject: (e: Error) => void }>();

function get(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; result?: FitResult; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.ok && e.data.result) p.resolve(e.data.result);
      else p.reject(new Error(e.data.error ?? 'Fit failed'));
    };
    // Worker failed to load or crashed: reject all pending requests and restart on the next call
    worker.onerror = (ev) => {
      ev.preventDefault();
      for (const p of pending.values()) p.reject(new Error(`Optimizer worker: ${ev.message || 'error'}`));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

type Req = { kind: 'profile'; freqs: number[]; measurement: number[]; target: number[]; opts: FitOptions } | { kind: 'curve'; freqs: number[]; eq: number[] };

function post(req: Req): Promise<FitResult> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    get().postMessage({ ...req, id } as FitRequest);
  });
}

export function fitProfileAsync(freqs: number[], measurement: number[], target: number[], opts: FitOptions): Promise<FitResult> {
  return post({ kind: 'profile', freqs, measurement, target, opts });
}
export function fitCurveAsync(freqs: number[], eq: number[]): Promise<FitResult> {
  return post({ kind: 'curve', freqs, eq });
}
