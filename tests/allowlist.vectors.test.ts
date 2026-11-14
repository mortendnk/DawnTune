/** Gemeinsame Vektoren für TS- und Kotlin-Allowlist (android/app/src/test/.../DawnAllowlistTest.kt). */
import { describe, expect, it } from 'vitest';
import { isSendable } from '../src/core/allowlist';
import { fromHex } from '../src/core/num';
import vectors from './vectors/allowlist.json';

describe('Allowlist-Vektoren (gemeinsam mit Kotlin)', () => {
  it.each(vectors.allowed)('erlaubt %s', (h) => {
    expect(isSendable(0x4b, fromHex(h))).toBe(true);
  });
  it.each(vectors.forbidden.map((f) => [f.why, f.reportId, f.hex] as const))('sperrt: %s', (_why, id, h) => {
    expect(isSendable(id, fromHex(h))).toBe(false);
  });
});
