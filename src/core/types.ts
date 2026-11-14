/** Filtertypen mit den nativen Codes des Dawn Pro 2 (Contour `MoondropCatalog.TYPES`). */
export const FilterType = {
  LS: 1,
  PK: 2,
  HS: 3,
  LP: 4,
  HP: 5,
} as const;
export type FilterTypeName = keyof typeof FilterType;
export type FilterCode = (typeof FilterType)[FilterTypeName];

export const FILTER_NAMES: Record<FilterCode, FilterTypeName> = { 1: 'LS', 2: 'PK', 3: 'HS', 4: 'LP', 5: 'HP' };

export function isShelf(t: FilterTypeName): boolean {
  return t === 'LS' || t === 'HS';
}
export function isPass(t: FilterTypeName): boolean {
  return t === 'LP' || t === 'HP';
}

/**
 * Ein Band in der Absicht des Nutzers ("intended domain"): Q ist das gespielte Q.
 * Bei Shelves ist Q die Slope S der RBJ-Slope-Form; das Register erhält Q × √2.
 */
export interface Band {
  type: FilterTypeName;
  freq: number;
  gain: number;
  q: number;
  enabled?: boolean;
}

export interface EqProfile {
  bands: Band[];
  preampDb: number;
}
