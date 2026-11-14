/**
 * Tippfehler-tolerante Suche über Hersteller + Modell (+ Variante).
 * Je Suchwort der beste Treffer unter den Namenswörtern: exakt > Präfix > Teilstring > Edit-Distanz ≤ 1 (≤ 2 ab 7 Zeichen).
 * Zusätzlich werden Leerzeichen ignoriert („hd650“ = „HD 650“, „dt700“ = „DT 700“).
 */
import type { FormFactor } from './types';

export interface Searchable {
  display: string;
  form: FormFactor;
  /** Anzahl Messquellen; verbreitete Modelle werden leicht bevorzugt. */
  profiles?: readonly unknown[];
}

interface Prepared<T> {
  item: T;
  words: string[];
  compact: string;
  bonus: number;
}

const norm = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Damerau-Levenshtein (optimal string alignment) mit Abbruch über `max`. */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2 = new Array<number>(b.length + 1).fill(0);
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev2[j - 2] as number) + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j] as number;
    prev = cur;
  }
  return prev[b.length] as number;
}

export class SearchIndex<T extends Searchable> {
  private readonly items: Prepared<T>[];
  constructor(items: readonly T[]) {
    this.items = items.map((item) => {
      const n = norm(item.display);
      return { item, words: n.split(' '), compact: n.replace(/ /g, ''), bonus: 0.4 * Math.log2(item.profiles?.length ?? 1) };
    });
  }

  private tokenScore(tok: string, p: Prepared<T>): number {
    let best = 0;
    for (const w of p.words) {
      if (w === tok) return 10;
      if (w.startsWith(tok)) best = Math.max(best, 7);
      else if (tok.length >= 2 && w.includes(tok)) best = Math.max(best, 4);
      else if (tok.length >= 4) {
        const max = tok.length >= 7 ? 2 : 1;
        // Präfix-tolerant: Wortanfang in Tokenlänge vergleichen
        const d = Math.min(editDistance(tok, w, max), editDistance(tok, w.slice(0, tok.length), max));
        if (d <= max) best = Math.max(best, d === 1 ? 5 : 3);
      }
    }
    // Exakter Treffer ohne Leerzeichen („hd65“ in „hd650“) schlägt Tippfehler-Treffer, aber nicht ganze Wörter
    if (best < 8 && tok.length >= 3 && p.compact.includes(tok)) best = Math.max(best, 8);
    else if (best === 0 && tok.length >= 2 && p.compact.includes(tok)) best = 4;
    return best;
  }

  search(query: string, limit = 40): T[] {
    const q = norm(query);
    if (!q) return [];
    const tokens = q.split(' ');
    const qCompact = q.replace(/ /g, '');
    const scored: { p: Prepared<T>; s: number }[] = [];
    for (const p of this.items) {
      let s = 0;
      let ok = true;
      for (const t of tokens) {
        const ts = this.tokenScore(t, p);
        if (ts === 0) { ok = false; break; }
        s += ts;
      }
      if (!ok) {
        // ganze Anfrage ohne Leerzeichen als Teil des Namens ohne Leerzeichen („dt700pro“)
        if (qCompact.length >= 3 && p.compact.includes(qCompact)) s = 6 * tokens.length;
        else continue;
      }
      if (p.compact.startsWith(qCompact)) s += 3;
      // kürzere Namen leicht bevorzugen (Grundmodell vor Sondervarianten)
      s -= p.words.length * 0.05;
      s += p.bonus;
      scored.push({ p, s });
    }
    scored.sort((a, b) => b.s - a.s || a.p.item.display.localeCompare(b.p.item.display));
    return scored.slice(0, limit).map((x) => x.p.item);
  }
}

export const FORM_LABEL: Record<FormFactor, string> = { 'over-ear': 'Over-Ear', 'in-ear': 'In-Ear', earbud: 'Earbud' };

/** Gruppiert nach Formfaktor, Reihenfolge der Gruppen nach bestem Treffer. */
export function groupByForm<T extends Searchable>(results: readonly T[]): { form: FormFactor; items: T[] }[] {
  const groups: { form: FormFactor; items: T[] }[] = [];
  for (const r of results) {
    let g = groups.find((x) => x.form === r.form);
    if (!g) groups.push((g = { form: r.form, items: [] }));
    g.items.push(r);
  }
  return groups;
}
