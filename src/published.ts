/**
 * Published model constants (v0.3.0 "Values: Live refit | Published").
 *
 * WHAT THIS IS. The fixed numbers each model's AUTHOR has put out, so the dashboard
 * can show them side by side with the app's own fit. This file is the ONLY place in
 * the codebase where model coefficients are hard-coded; every other number the app
 * shows comes from its own refit. Live mode never reads anything here: the fitting
 * engine (model.ts, refraction.ts), the jobs and the live /api/status blocks do not
 * import this module. It is read only by the server's additive `published` blocks
 * (/api/model, /api/status) and by the tests; the dashboard receives these values
 * through /api/model.published and keeps no copy of its own.
 *
 * PROVENANCE
 *
 * Power law — Giovanni Santostasi's fixed trend formula as it is widely quoted:
 *     price = 1.0117e-17 x (days since 2009-01-03)^5.82
 * i.e. n = 5.82 and a = log10(1.0117e-17), in the app's own convention
 * log10(price) = a + n * log10(t), t = whole days since the genesis block. This is
 * the commonly quoted form, taken from secondary sources; it was NOT confirmed
 * against the author's own page. It is a trend only: no percentile bands are
 * published with it, so none are defined here.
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

/** Power-law trend only: log10(price) = a + n * log10(days since 2009-01-03). */
export interface PublishedPowerLaw extends PublishedProvenance {
  a: number;
  n: number;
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

/** Santostasi's trend as commonly quoted (secondary sources; see the header). */
export const PUBLISHED_POWER_LAW: Readonly<PublishedPowerLaw> = deepFreeze({
  a: Math.log10(1.0117e-17),
  n: 5.82,
  source: 'Giovanni Santostasi',
  asOf: null,
  note:
    'The trend formula commonly attributed to Giovanni Santostasi, price = 1.0117e-17 x (days since 2009-01-03)^5.82, ' +
    'as quoted in secondary sources (not confirmed on his own page). It is a trend only: no percentile bands come with it.',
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

/** The static `/api/model.published` block (plain JSON copies). */
export function publishedModelBlock(): { powerLaw: PublishedPowerLaw; refraction: PublishedRefraction } {
  return JSON.parse(JSON.stringify({ powerLaw: PUBLISHED_POWER_LAW, refraction: PUBLISHED_REFRACTION })) as {
    powerLaw: PublishedPowerLaw;
    refraction: PublishedRefraction;
  };
}
