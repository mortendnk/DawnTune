/** Zahl- und Byte-Helfer, die exakt dem Verhalten von Contour (Kotlin) bzw. devicePEQ (JS) entsprechen. */

/** devicePEQ/Contour `jsRound`: `floor(x + 0.5)` (JS `Math.round` für positive und negative Hälften). */
export function jsRound(x: number): number {
  return Math.floor(x + 0.5);
}

/** JS ToInt32 bzw. Kotlin `toLong().toInt()`: abschneiden, dann modulo 2^32 als signed. */
export function toInt32(x: number): number {
  const t = Math.trunc(x);
  // Für |x| < 2^53 exakt: modulo 2^32, dann signed.
  const m = ((t % 4294967296) + 4294967296) % 4294967296;
  return m >= 2147483648 ? m - 4294967296 : m;
}

export function u8(p: Uint8Array, i: number): number {
  return p[i] ?? 0;
}
export function u16le(p: Uint8Array, i: number): number {
  return u8(p, i) | (u8(p, i + 1) << 8);
}
export function s16le(p: Uint8Array, i: number): number {
  const v = u16le(p, i);
  return v >= 0x8000 ? v - 0x10000 : v;
}
export function s32le(p: Uint8Array, i: number): number {
  return (u8(p, i) | (u8(p, i + 1) << 8) | (u8(p, i + 2) << 16) | (u8(p, i + 3) << 24)) | 0;
}

export function hex(p: Uint8Array | readonly number[]): string {
  return Array.from(p, (b) => (b & 0xff).toString(16).padStart(2, '0')).join(' ');
}

export function fromHex(s: string): Uint8Array {
  const parts = s.trim().split(/\s+/).filter(Boolean);
  return Uint8Array.from(parts.map((h) => {
    const v = parseInt(h, 16);
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new Error(`Ungültiges Hex-Byte "${h}"`);
    return v;
  }));
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
