/** Gerätedaten Moondrop Dawn Pro 2, native Variante (Contour `devices/moondrop-dawn-pro-2.json`, `PROTOCOL.md`). */
export const DAWN_PRO_2 = {
  vendorId: 0x35d8,
  productId: 0x011d,
  /** Exakter USB-Name. `DAWN PRO 2` (mit Leerzeichen) ist die WalkPlay-Variante und wird NICHT gematcht. */
  productName: 'DAWN PRO2',
  reportId: 0x4b,
  /** Payload ohne Report-ID, beide Richtungen (Deskriptor: 63 Byte). */
  payloadBytes: 63,
  bandCount: 8,
  /** Bank-Tag, den der Hub in Bandframes und im Index-Switch schreibt. */
  writableIndex: 7,
  /** EQ-Indizes, auf denen geschrieben werden darf (Custom-PEQ-Bänke). Testgerät steht auf 9. */
  writableIndexes: [7, 9] as readonly number[],
  minFreq: 20,
  maxFreq: 20000,
  minGain: -18,
  maxGain: 12,
  /** Register-Q-Bereich. Für Shelves gilt intended Q × √2 ∈ [minQ, maxQ]. */
  minQ: 0.1,
  maxQ: 10,
  shelfQScale: Math.SQRT2,
  preGainMin: -128,
  preGainMax: 0,
  globalGainMin: -18,
  globalGainMax: 0,
  /** Default-Frequenzen der neutralen Bänder (Bank 9 des Testgeräts). */
  defaultFreqs: [20, 60, 200, 600, 1400, 5400, 14000, 20000] as readonly number[],
  neutralQ: 0.707,
} as const;

/** Pausen nach jedem Frame: max(Contour-Modell, Hub-Mitschnitt) in ms. */
export const PACING = {
  select: 160,
  band: 35,
  commit: 60,
  gain: 65,
  save: 200,
  replyTimeout: 1000,
} as const;

export function isDawnPro2(vendorId: number, productId: number, productName: string | undefined): boolean {
  return vendorId === DAWN_PRO_2.vendorId && productId === DAWN_PRO_2.productId && productName === DAWN_PRO_2.productName;
}
