/** Formate der eingebauten Profil-DB (erzeugt von tools/build-profiles.py). */
import type { FilterTypeName } from '../core/types';

export type FormFactor = 'over-ear' | 'in-ear' | 'earbud';

/** index.json: kompakte Zeilen. */
export interface DbIndexFile {
  v: 1;
  fields: ['id', 'manufacturer', 'model', 'variant', 'form', 'source', 'rig', 'recommended'];
  rows: [id: string, manufacturer: string, model: string, variant: string, form: FormFactor, source: string, rig: string, recommended: 0 | 1][];
}

export interface DbFilter { type: FilterTypeName; fc: number; q: number; gain: number }

/** p/<id>.json */
export interface DbProfile {
  id: string;
  manufacturer: string;
  model: string;
  variant: string;
  form: FormFactor;
  source: string;
  rig: string | null;
  label: string;
  sourceName: string;
  filters: DbFilter[];
  preamp: number;
  target: string;
  targetHow: string;
  bassBoost: number;
  /** Messung auf dem Gitter aus meta.json (128 Punkte, 1 kHz = 0 dB). */
  fr: number[];
  /** true = aus AutoEqs GraphicEQ rekonstruiert (crinacle), Retarget nur näherungsweise. */
  approx: boolean;
  /** RMS-Fehler des Fits gegen die AutoEq-EQ-Kurve bis 10 kHz (dB). */
  err: number;
}

export interface DbMeta {
  generated: string;
  autoeqCommit: string;
  grid: number[];
  fs: number;
  config: string;
  stats: Record<string, unknown>;
}

export interface DbTarget { id: string; name: string; bassBoost: number; fr: number[] }
