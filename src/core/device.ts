/** Device data for the Moondrop Dawn Pro 2, native variant (Contour `devices/moondrop-dawn-pro-2.json`, `PROTOCOL.md`). */
export const DAWN_PRO_2 = {
  vendorId: 0x35d8,
  productId: 0x011d,
  /** Exact USB name. `DAWN PRO 2` (with a space) is the WalkPlay variant and is NOT matched. */
  productName: 'DAWN PRO2',
  reportId: 0x4b,
  /** Payload without report ID, both directions (descriptor: 63 bytes). */
  payloadBytes: 63,
  bandCount: 8,
  /** Bank tag that the Hub writes in band frames and in the index switch. */
  writableIndex: 7,
  /** EQ indexes that may be written (custom PEQ banks). The test device sits on 9. */
  writableIndexes: [7, 9] as readonly number[],
  minFreq: 20,
  maxFreq: 20000,
  minGain: -18,
  maxGain: 12,
  /** Register Q range. For shelves, intended Q × √2 ∈ [minQ, maxQ] applies. */
  minQ: 0.1,
  maxQ: 10,
  shelfQScale: Math.SQRT2,
  preGainMin: -128,
  preGainMax: 0,
  globalGainMin: -18,
  globalGainMax: 0,
  /** Default frequencies of the neutral bands (bank 9 of the test device). */
  defaultFreqs: [20, 60, 200, 600, 1400, 5400, 14000, 20000] as readonly number[],
  neutralQ: 0.707,
} as const;

/** Pauses after each frame: max(Contour model, Hub capture) in ms. */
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
