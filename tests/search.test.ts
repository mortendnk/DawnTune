import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupIndex } from '../src/db/db';
import { editDistance, groupByForm, SearchIndex } from '../src/db/search';
import type { DbIndexFile } from '../src/db/types';

const path = join(__dirname, '..', 'public', 'db', 'index.json');
const have = existsSync(path);

describe('editDistance', () => {
  it('zählt Vertauschung als 1', () => {
    expect(editDistance('sennheiser', 'sennhiesr', 3)).toBe(2);
    expect(editDistance('hd', 'hd', 1)).toBe(0);
    expect(editDistance('blessing', 'blesing', 1)).toBe(1);
  });
});

describe.skipIf(!have)('Suche über die echte DB', () => {
  const models = have ? groupIndex(JSON.parse(readFileSync(path, 'utf-8')) as DbIndexFile) : [];
  const idx = new SearchIndex(models);
  const top = (q: string, n = 5) => idx.search(q, n).map((m) => m.display);

  it('„dt 700“ findet DT 700 Pro X mit drei Varianten', () => {
    const r = idx.search('dt 700', 10);
    const m = r.find((x) => x.display === 'Beyerdynamic DT 700 Pro X');
    expect(m).toBeDefined();
    expect(m!.profiles).toHaveLength(3);
    expect(m!.profiles[0]!.source).toBe('oratory1990');
  });
  it('ohne Leerzeichen und mit Tippfehlern', () => {
    expect(top('hd650')).toContain('Sennheiser HD 650');
    expect(top('sennhaiser hd 650')).toContain('Sennheiser HD 650');
    expect(top('blesing 2')).toContain('Moondrop Blessing 2');
    expect(top('dt700pro')).toContain('Beyerdynamic DT 700 Pro X');
  });
  it('gruppiert nach Formfaktor', () => {
    const g = groupByForm(idx.search('moondrop', 40));
    expect(g.length).toBeGreaterThanOrEqual(1);
    expect(g.every((x) => x.items.every((i) => i.form === x.form))).toBe(true);
  });
  it('ist schnell genug für jeden Tastendruck', () => {
    const t = performance.now();
    for (const q of ['s', 'se', 'sen', 'senn', 'sennh', 'hd 6', 'hd 60', 'hd 600']) idx.search(q);
    expect((performance.now() - t) / 8).toBeLessThan(30);
  });
});
