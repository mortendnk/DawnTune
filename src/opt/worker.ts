/// <reference lib="webworker" />
import { fitCurve, fitProfile, type FitOptions } from './optimizer';

export type FitRequest =
  | { id: number; kind: 'profile'; freqs: number[]; measurement: number[]; target: number[]; opts: FitOptions }
  | { id: number; kind: 'curve'; freqs: number[]; eq: number[] };

self.onmessage = (e: MessageEvent<FitRequest>) => {
  const m = e.data;
  try {
    const f = Float64Array.from(m.freqs);
    const r = m.kind === 'profile' ? fitProfile(f, m.measurement, m.target, m.opts) : fitCurve(f, Float64Array.from(m.eq));
    (self as unknown as Worker).postMessage({ id: m.id, ok: true, result: r });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: m.id, ok: false, error: (err as Error).message });
  }
};
