/**
 * Published model constants (v0.3.0 "Values: Live refit | Published").
 *
 * WHAT THIS IS. The fixed numbers each model's AUTHOR has put out, so the dashboard
 * can show them side by side with the app's own fit. This file is the ONLY place in
 * the codebase where model coefficients are hard-coded; every other number the app
 * shows comes from its own refit. Live mode never reads anything here: the fitting
 * engines (model.ts, refraction.ts, trends.ts), the jobs and the live /api/status blocks
 * do not import this module. It is read only by the server's additive `published` blocks
 * (/api/model, /api/status) and by the tests; the dashboard receives these values
 * through /api/model.published and keeps no copy of its own.
 *
 * PROVENANCE
 *
 * Power law — Porkopolis Economics' calendar price power trend, from his "power trend"
 * page as shown on 8 Dec 2026 (since v0.5.0; it replaces the set shown by v0.3.0-v0.4.0):
 *     price = 2.56983581e-17 x (1 + days since 2009-01-03)^5.706917052
 * i.e. n = 5.706917052, a = log10(2.56983581e-17) and a clock offset tOffset = 1 (his calendar
 * clock counts 2009-01-03 as day 1), so the app's own convention reads
 * log10(price) = a + n * log10(t + tOffset), t = whole days since the genesis block. He
 * prints A = 2.57e-17 and B = 5.71; because the printed B is rounded, the line uses the
 * constants back-solved from his printed table (the same values as PUBLISHED_TRENDS'
 * priceCalendar line), which give $154.35K on 2026-12-08. It is a trend only: no
 * percentile bands are published with it, so none are defined here.
 *
 * Trends — Porkopolis Economics' six power trends as printed on 8 Dec 2026 (fit statistics
 * and trend projections tables). The PRINTED values (A, B, R2, RMSE, Diebold-Mariano) are
 * kept for display only. The LINES use constants back-solved to reproduce his printed
 * table, with the app's clocks (calendar x = 1 + days since 2009-01-03, blocktime
 * x = 1 + h/144):
 *     price calendar      A 2.56983581e-17  B 5.706917052
 *     price blocktime     A 8.5162e-17    B 5.529186
 *     market cap calendar A 3.009181e-12  B 6.310509
 *     market cap blocktime A 1.092202e-11 B 6.118487
 * Checked against every printed cell evaluated on his dates (price from 2026-12-08, market cap
 * from 2026-12-05, the app's heights: h = 979214 on 2026-12-07, 978943 on 2026-12-05, 144 blocks
 * a day after), the constants reproduce his table within its rounding except EXACTLY THREE cells,
 * each one unit off in the last printed digit: the 3-year blocktime price ($302.25K against his
 * $302.26K) and the 20-year and 31 Dec 2050 price x coins calendar cells ($232.91T / $416.56T
 * against his $232.92T / $416.57T). The calendar price constants are the solution of a linear
 * program over every printed calendar price cell (first value $0.07 on 2010-05-22 included).
 * The blocktime constants do NOT reproduce his printed
 * A (8.60e-17 / 1.10e-11) or his 2010 values: his block-height series is not published.
 * His price history starts 2010-05-22 while Coin Metrics' starts 2010-07-18, which is why
 * the app's Live refit lands near, not on, his numbers. His Diebold-Mariano method is not
 * published, and the bracketed second p-value he prints could not be identified.
 *
 * Refraction — Plan C's coefficients as published with his tables for the daily
 * close of 24 Nov 2026 (5,974 Coin Metrics daily closes, 2010-07-18 .. 2026-11-24):
 *     b0 = -29.445, b1 = 5.722, c = 0.1968, alpha = 5/4 (alpha is a model-definition
 *     constant, the same REFRACTION_ALPHA the engine uses).
 * He does NOT publish where each percentile line sits. The nine line offsets below
 * are back-solved from his published tables for the closes of 24 and 25 Nov 2026:
 *   - 0.1, 1, 25, 50, 75, 95, 99.9: the values re-solved with the coefficients PINNED
 *     at the published 3-4 decimal roundings above, so the set is self-consistent with
 *     those rounded coefficients (d_1 from the single 1% cell of the 24 Nov table);
 *   - 15: a single-row value (z_15 from that table's 15th-percentile row);
 *   - 5: exactly 0 — the 5% line IS the anchor.
 * With these rounded coefficients the lines reproduce his published tables to better
 * than 0.1%: worst cell 0.008% at the block heights his tables imply (re-solved
 * alongside the pinned values), 0.06-0.07% at nearby heights such as the golden
 * fixture's (see src/published.test.ts).
 * The set has the shape the engine's evaluators read (b0, b1, c, alpha and a grid of
 * percentiles with their offsets), but its grid is just the nine drawn ladder points,
 * so a percentile read between them (percentileOf) is a linear-in-offset estimate.
 */

import type { RefractionFit } from './refraction.js';

/** Fields every published set carries besides its coefficients. */
export interface PublishedProvenance {
  /** The model's author. */
  source: string;
  /** Date of the daily close the set belongs to (`YYYY-MM-DD`), or null when undated. */
  asOf: string | null;
  /** One-line plain-English note on where the numbers come from. */
  note: string;
}

/** Power-law trend only: log10(price) = a + n * log10(days since 2009-01-03 + tOffset). */
export interface PublishedPowerLaw extends PublishedProvenance {
  a: number;
  n: number;
  /**
   * Added to the app's whole-day t before the power (v0.5.0): 1 for a clock that counts
   * 2009-01-03 as day 1. Consumers that predate it read it as 0.
   */
  tOffset: number;
}

/** y = A * x^B on one clock. */
export interface PublishedTrendLine {
  A: number;
  B: number;
}

/** One fit as printed (display only). */
export interface PublishedTrendPrinted {
  A: number;
  B: number;
  r2: number;
  /** In-sample error, natural-log units. */
  rmse: number;
}

/** Diebold-Mariano as printed: the calendar-row statistic, its p-value and the bracketed one. */
export interface PublishedTrendDm {
  statistic: number;
  pValue: number;
  /** His second, bracketed p-value (method not identified). */
  bracketPValue: number;
}

/** The six power trends (v0.5.0). */
export interface PublishedTrends extends PublishedProvenance {
  asOf: string;
  /** First day of his price history. */
  dataStart: string;
  /** His fits' last dates ("Fit end"): price and price x coins trends, market cap trends. */
  fitEnd: { price: string; marketCap: string };
  /** Back-solved line constants (what the app draws and tabulates). */
  lines: Record<'priceCalendar' | 'priceBlocktime' | 'marketCapCalendar' | 'marketCapBlocktime', PublishedTrendLine>;
  /** His printed table values (display only). */
  printed: Record<'priceCalendar' | 'priceBlocktime' | 'marketCapCalendar' | 'marketCapBlocktime', PublishedTrendPrinted>;
  dieboldMariano: { price: PublishedTrendDm; marketCap: PublishedTrendDm };
}

/**
 * The Refraction set in the evaluators' shape (RefractionFit minus the fit-time
 * diagnostics, which do not exist for a published set). `gridPcts` is the nine-line
 * ladder; `points` / `dataStart` / `dataEnd` describe the author's sample.
 */
export interface PublishedRefraction
  extends Pick<RefractionFit, 'b0' | 'b1' | 'c' | 'alpha' | 'gridPcts' | 'gridOffsets' | 'points' | 'dataStart' | 'dataEnd'>,
    PublishedProvenance {
  asOf: string;
}

function deepFreeze<T>(o: T): T {
  for (const v of Object.values(o as object)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

/** Porkopolis Economics' calendar price trend, 8 Dec 2026 (constants back-solved; see the header). */
export const PUBLISHED_POWER_LAW: Readonly<PublishedPowerLaw> = deepFreeze({
  a: Math.log10(2.56983581e-17),
  n: 5.706917052,
  tOffset: 1,
  source: 'Porkopolis Economics',
  asOf: '2026-12-08',
  note:
    "The calendar price power trend from Porkopolis Economics' power trend page as shown on 8 Dec 2026, price = A x (1 + days since 2009-01-03)^B. " +
    'He prints A = 2.57e-17 and B = 5.71; because the printed B is rounded, the line uses A = 2.56983581e-17 and B = 5.706917052, back-solved so that it ' +
    'reproduces his printed values and projections ($154.35K on 8 Dec 2026). It is a trend only: no percentile bands come with it.',
});

/** Porkopolis Economics' six power trends, 8 Dec 2026 (see the header). */
export const PUBLISHED_TRENDS: Readonly<PublishedTrends> = deepFreeze({
  source: 'Porkopolis Economics',
  asOf: '2026-12-08',
  dataStart: '2010-05-22',
  fitEnd: { price: '2026-12-08', marketCap: '2026-12-05' },
  lines: {
    priceCalendar: { A: 2.56983581e-17, B: 5.706917052 },
    priceBlocktime: { A: 8.5162e-17, B: 5.529186 },
    marketCapCalendar: { A: 3.009181e-12, B: 6.310509 },
    marketCapBlocktime: { A: 1.092202e-11, B: 6.118487 },
  },
  printed: {
    priceCalendar: { A: 2.57e-17, B: 5.71, r2: 0.9613, rmse: 0.729 },
    priceBlocktime: { A: 8.6e-17, B: 5.53, r2: 0.9672, rmse: 0.672 },
    marketCapCalendar: { A: 3.01e-12, B: 6.31, r2: 0.9644, rmse: 0.773 },
    marketCapBlocktime: { A: 1.1e-11, B: 6.12, r2: 0.9718, rmse: 0.687 },
  },
  dieboldMariano: {
    price: { statistic: 1.484, pValue: 0.138, bracketPValue: 0.142 },
    marketCap: { statistic: 1.665, pValue: 0.096, bracketPValue: 0.062 },
  },
  note:
    "Porkopolis Economics' power trend page as shown on 8 Dec 2026. A, B, R2, error and the Diebold-Mariano figures are shown as he prints them. " +
    'His printed B values are rounded, so the lines use constants back-solved to reproduce his printed table, with the app\'s clocks ' +
    '(calendar x = 1 + days since 2009-01-03, blocktime x = 1 + h/144). Evaluated on his dates (8 Dec 2026 for price, 5 Dec 2026 for market cap) ' +
    'with the app\'s block heights, they reproduce his printed values and projections within their rounding except exactly three cells, each one unit ' +
    'off in the last printed digit: the 3-year blocktime price ($302.25K against $302.26K) and the 20-year and 31 Dec 2050 price x coins calendar cells ' +
    '($232.91T and $416.56T against $232.92T and $416.57T). The blocktime lines do not reproduce his printed A (8.60e-17 for price, ' +
    '1.10e-11 for market cap) or his 2010 values, because his block-height series is not published. His price history starts on 22 May 2010, ' +
    "Coin Metrics' daily closes (the app's data) on 18 July 2010, which is one reason the app's Live refit lands near his numbers but not on them. " +
    'He does not publish how his Diebold-Mariano statistic is computed, and his bracketed second p-value could not be identified.',
});

/** Plan C's Refraction set for the 24 Nov 2026 close (offsets back-solved; see the header). */
export const PUBLISHED_REFRACTION: Readonly<PublishedRefraction> = deepFreeze({
  b0: -29.445,
  b1: 5.722,
  c: 0.1968,
  alpha: 1.25,
  gridPcts: [0.1, 1, 5, 15, 25, 50, 75, 95, 99.9],
  //            d_0.1      d_1     anchor  z_15     z_25      z_50      z_75      z_95      z_99.9
  gridOffsets: [-0.088311, -0.05665, 0, 0.1141, 0.213687, 0.530684, 0.966844, 1.441771, 1.783144],
  points: 5974,
  dataStart: '2010-07-18',
  dataEnd: '2026-11-24',
  source: 'Plan C',
  asOf: '2026-11-24',
  note:
    'Coefficients as published with his tables for the 24 Nov 2026 close. The positions of the nine lines are not ' +
    'published: the app infers them from those tables, which the lines then reproduce to better than 0.1%.',
});

/**
 * The published Refraction set as a full RefractionFit for the engine's evaluators
 * (linePriceAt, percentileOf, offsetAt). The fit-time fields a published set does
 * not have — the projection origin and the loss / coverage diagnostics — are NaN:
 * no evaluator reads them, and they are never served.
 */
export function publishedRefractionFit(): RefractionFit {
  const p = PUBLISHED_REFRACTION;
  return {
    b0: p.b0,
    b1: p.b1,
    c: p.c,
    alpha: p.alpha,
    gridPcts: p.gridPcts.slice(),
    gridOffsets: p.gridOffsets.slice(),
    points: p.points,
    dataStart: p.dataStart,
    dataEnd: p.dataEnd,
    lastHeight: NaN,
    anchorLoss: NaN,
    decayLoss: NaN,
    shareBelowAnchor: NaN,
  };
}

/** The static `/api/model.published` block (plain JSON copies; `trends` since v0.5.0). */
export function publishedModelBlock(): { powerLaw: PublishedPowerLaw; refraction: PublishedRefraction; trends: PublishedTrends } {
  return JSON.parse(
    JSON.stringify({ powerLaw: PUBLISHED_POWER_LAW, refraction: PUBLISHED_REFRACTION, trends: PUBLISHED_TRENDS }),
  ) as {
    powerLaw: PublishedPowerLaw;
    refraction: PublishedRefraction;
    trends: PublishedTrends;
  };
}
