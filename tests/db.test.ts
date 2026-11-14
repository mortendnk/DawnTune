/**
 * Prüft die erzeugte Profil-DB (public/db). Übersprungen, wenn die DB noch nicht gebaut wurde.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { planFor } from '../src/core/codec';
import type { DbIndexFile, DbMeta, DbProfile, DbTarget } from '../src/db/types';

const DB = join(__dirname, '..', 'public', 'db');
const have = existsSync(join(DB, 'index.json'));
const read = <T>(p: string): T => JSON.parse(readFileSync(join(DB, p), 'utf-8')) as T;

describe.skipIf(!have)('Profil-DB', () => {
  const index = have ? read<DbIndexFile>('index.json') : null;
  const meta = have ? read<DbMeta>('meta.json') : null;

  it('ist vollständig (alle AutoEq-Messungen)', () => {
    expect(index!.rows.length).toBeGreaterThan(8500);
    expect(meta!.grid).toHaveLength(128);
    expect(readdirSync(join(DB, 'p')).length).toBe(index!.rows.length);
  });

  it('„dt 700“: DT 700 Pro X mit drei Varianten, oratory1990 empfohlen', () => {
    const rows = index!.rows.filter((r) => `${r[1]} ${r[2]}`.toLowerCase().includes('dt 700 pro x') && r[3] === '');
    expect(rows.map((r) => r[5]).sort()).toEqual(['Kuulokenurkka', 'Rtings', 'oratory1990']);
    expect(rows.find((r) => r[7] === 1)?.[5]).toBe('oratory1990');
    expect(rows.every((r) => r[1] === 'Beyerdynamic')).toBe(true);
  });

  it('genau ein empfohlenes Profil pro Modell', () => {
    const rec = new Map<string, number>();
    for (const r of index!.rows) {
      const k = `${r[1]}|${r[2]}|${r[3]}`.toLowerCase();
      rec.set(k, (rec.get(k) ?? 0) + r[7]);
    }
    expect([...rec.values()].every((n) => n === 1)).toBe(true);
  });

  it('jedes Profil hat 8 Filter, die ohne Grenzverletzung ans Gerät gehen', () => {
    const bad: string[] = [];
    for (const r of index!.rows) {
      const p = read<DbProfile>(`p/${r[0]}.json`);
      const bands = p.filters.map((f) => ({ type: f.type, freq: f.fc, gain: f.gain, q: f.q }));
      const plan = planFor(bands, p.preamp);
      if (p.filters.length !== 8 || plan.issues.length || p.fr.length !== 128 || p.preamp > 0) bad.push(`${r[0]} ${p.sourceName}: ${plan.issues.join('; ')}`);
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });

  it('Targets: alle Einzel-Targets, gleich resampelt', () => {
    const list = read<{ id: string; name: string }[]>('targets/index.json');
    expect(list.length).toBeGreaterThanOrEqual(60);
    const t = read<DbTarget>(`targets/${list[0]!.id}.json`);
    expect(t.fr).toHaveLength(128);
  });
});
