/** Lazily loads the built-in profile DB (public/db): index immediately, details only on selection. */
import type { DbIndexFile, DbMeta, DbProfile, DbTarget, FormFactor } from './types';

const BASE = `${import.meta.env.BASE_URL ?? './'}db/`;

export interface ModelEntry {
  key: string;
  manufacturer: string;
  model: string;
  variant: string;
  form: FormFactor;
  display: string;
  /** Profiles of this model, recommended first. */
  profiles: { id: string; source: string; rig: string; recommended: boolean }[];
}

let indexPromise: Promise<ModelEntry[]> | null = null;
let metaPromise: Promise<DbMeta> | null = null;
let targetListPromise: Promise<{ id: string; name: string }[]> | null = null;
const profileCache = new Map<string, Promise<DbProfile>>();
const targetCache = new Map<string, Promise<DbTarget>>();

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(BASE + path);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return (await r.json()) as T;
}

export function displayName(manufacturer: string, model: string, variant: string): string {
  return `${manufacturer} ${model}${variant ? ` (${variant})` : ''}`.trim();
}

/** Groups the index rows into models. */
export function groupIndex(file: DbIndexFile): ModelEntry[] {
  const map = new Map<string, ModelEntry>();
  for (const [id, manufacturer, model, variant, form, source, rig, rec] of file.rows) {
    const key = `${manufacturer}|${model}|${variant}`.toLowerCase();
    let e = map.get(key);
    if (!e) {
      e = { key, manufacturer, model, variant, form, display: displayName(manufacturer, model, variant), profiles: [] };
      map.set(key, e);
    }
    e.profiles.push({ id, source, rig, recommended: rec === 1 });
  }
  for (const e of map.values()) e.profiles.sort((a, b) => Number(b.recommended) - Number(a.recommended));
  return [...map.values()];
}

export function loadIndex(): Promise<ModelEntry[]> {
  indexPromise ??= getJson<DbIndexFile>('index.json').then(groupIndex);
  return indexPromise;
}
export function loadMeta(): Promise<DbMeta> {
  metaPromise ??= getJson<DbMeta>('meta.json');
  return metaPromise;
}
export function loadProfile(id: string): Promise<DbProfile> {
  let p = profileCache.get(id);
  if (!p) {
    p = getJson<DbProfile>(`p/${id}.json`);
    profileCache.set(id, p);
  }
  return p;
}
export function loadTargetList(): Promise<{ id: string; name: string }[]> {
  targetListPromise ??= getJson('targets/index.json');
  return targetListPromise;
}
export function targetIdFromName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
export function loadTarget(id: string): Promise<DbTarget> {
  let p = targetCache.get(id);
  if (!p) {
    p = getJson<DbTarget>(`targets/${id}.json`);
    targetCache.set(id, p);
  }
  return p;
}
