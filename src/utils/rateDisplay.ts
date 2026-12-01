// ============================================================================
// HOW A RATE IS SHOWN — per $100 on WC and GL, per $100,000 of TIV on Property.
//
// DISPLAY ONLY. The engine prices, charges and stores every line's rate per
// $100 of exposure, and nothing that reads a rate — premiums, results, the %
// rate changes, the market's comparisons (ratios, so the unit cancels) — is
// touched. Property's rate per $100 is a small number ($0.39) for a large
// insured value, so it is shown per $100,000 of total insured value: the
// engine's figure x 1,000 ($390), labelled with its unit everywhere it
// appears. Every screen and download that shows a rate converts through here,
// so the factor and the label live in one place.
// ============================================================================
import type { CoverageLine } from '../types/simulation';

/** What a line's per-$100 rate is multiplied by to be shown in its own unit. */
export const RATE_DISPLAY_FACTOR: Readonly<Record<CoverageLine, number>> = { WC: 1, GL: 1, Property: 1000 };

/** The engine's per-$100 rate in the line's display unit. */
export const displayRate = (line: CoverageLine, ratePer100: number): number => ratePer100 * RATE_DISPLAY_FACTOR[line];

/** The unit in words: "per $100" or "per $100,000 of TIV". */
export const rateUnitLabel = (line: CoverageLine): string => (line === 'Property' ? 'per $100,000 of TIV' : 'per $100');

/** The unit for a column heading or a label's tail: "/ $100" or "/ $100,000 TIV". */
export const rateUnitShort = (line: CoverageLine): string => (line === 'Property' ? '/ $100,000 TIV' : '/ $100');
