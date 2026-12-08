/**
 * `/api/status.published` (v0.3.0): the models' PUBLISHED constants (src/published.ts)
 * evaluated now. Kept beside refractionView.ts and built from the same rules as the
 * live blocks — the power-law trend at today's whole-day t (as buildStatus does, plus the
 * published set's clock offset: v0.5.0's set counts 2009-01-03 as day 1), the
 * Refraction lines at the live tip or the projected stored height (storeHeightNow is
 * the height rule heightNow() itself uses), and the live spot for the deviation and
 * percentile — so Live and Published differ only in the numbers fed in.
 */

import type { HeightStore } from './heightStore.js';
import { t as tDays, trendUsdAt } from './model.js';
import { PUBLISHED_POWER_LAW, PUBLISHED_TRENDS, publishedRefractionFit, type PublishedTrends } from './published.js';
import { linePriceAt, percentileOf } from './refraction.js';
import { storeHeightNow } from './refractionView.js';
import { buildTrendTables, TREND_FIT_KEYS, type TrendAnchor, type TrendParamSet, type TrendRowStats, type TrendTables } from './trends.js';
import { buildTrendsStatus } from './trendsView.js';
import type { StatusPublished } from './types.js';

/** The published trends' line constants in the engine's shape (v0.5.0). */
export function publishedTrendParams(): TrendParamSet {
  const l = PUBLISHED_TRENDS.lines;
  return {
    priceCalendar: { A: l.priceCalendar.A, B: l.priceCalendar.B },
    priceBlocktime: { A: l.priceBlocktime.A, B: l.priceBlocktime.B },
    marketCapCalendar: { A: l.marketCapCalendar.A, B: l.marketCapCalendar.B },
    marketCapBlocktime: { A: l.marketCapBlocktime.A, B: l.marketCapBlocktime.B },
  };
}

/**
 * The published trends' two tables, anchored on the live fit's dates and heights (so
 * "last value" is at the app's last observation). The value columns come from the
 * back-solved line constants; Intercept / Slope / R2 / Error and the Diebold-Mariano
 * cells carry his PRINTED figures; bias, which he does not print, is null.
 */
export function publishedTrendTables(anchor: TrendAnchor): TrendTables {
  const stats = {} as Record<(typeof TREND_FIT_KEYS)[number], TrendRowStats>;
  for (const k of TREND_FIT_KEYS) {
    const p = PUBLISHED_TRENDS.printed[k];
    stats[k] = { intercept: p.A, slope: p.B, r2: p.r2, rmse: p.rmse, bias: null };
  }
  const dm = PUBLISHED_TRENDS.dieboldMariano;
  return buildTrendTables(publishedTrendParams(), anchor, stats, {
    price: { statistic: dm.price.statistic, pValue: dm.price.pValue, bracketPValue: dm.price.bracketPValue },
    marketCap: { statistic: dm.marketCap.statistic, pValue: dm.marketCap.pValue, bracketPValue: dm.marketCap.bracketPValue },
  }, { fitEnd: { price: PUBLISHED_TRENDS.fitEnd.price, marketCap: PUBLISHED_TRENDS.fitEnd.marketCap } });
}

/** `/api/model.published.trends`: the static set, plus its tables when the live fit supplies an anchor. */
export function publishedTrendsBlock(anchor: TrendAnchor | null): PublishedTrends & { tables?: TrendTables } {
  const set = JSON.parse(JSON.stringify(PUBLISHED_TRENDS)) as PublishedTrends;
  return anchor ? { ...set, tables: publishedTrendTables(anchor) } : set;
}

function devPct(spotUsd: number | null, fair: number): number | null {
  return spotUsd !== null && spotUsd > 0 && fair > 0 ? ((spotUsd - fair) / fair) * 100 : null;
}

/**
 * The published block for `todayUtc` / `nowMs`. The Refraction part is omitted when
 * the store knows no height (or the lines are not finite there); `percentile` comes
 * from the published set's nine-point grid and is therefore approximate. The trends
 * part (v0.5.0) needs the live fit's anchor (its last date and height) and is omitted
 * without one.
 */
export function buildPublishedStatus(
  heightStore: HeightStore,
  spotUsd: number | null,
  todayUtc: string,
  nowMs: number,
  trendsAnchor: TrendAnchor | null = null,
): StatusPublished {
  const spot = spotUsd !== null && spotUsd > 0 ? spotUsd : null;
  const fair = trendUsdAt(PUBLISHED_POWER_LAW.a, PUBLISHED_POWER_LAW.n, tDays(todayUtc) + PUBLISHED_POWER_LAW.tOffset);
  const out: StatusPublished = { powerLaw: { fairValueNow: fair, deviationPct: devPct(spot, fair) } };

  const hn = storeHeightNow(heightStore, nowMs);
  if (hn) {
    const fit = publishedRefractionFit();
    const h = hn.height;
    const fairValueNow = linePriceAt(fit, 50, h);
    const floorNow = linePriceAt(fit, 0.1, h);
    const anchorNow = linePriceAt(fit, 5, h);
    const topNow = linePriceAt(fit, 99.9, h);
    if ([fairValueNow, floorNow, anchorNow, topNow].every((v) => Number.isFinite(v))) {
      const pct = spot !== null ? percentileOf(fit, h, spot) : NaN;
      out.refraction = {
        heightNow: h,
        heightIsLive: hn.live,
        fairValueNow,
        floorNow,
        anchorNow,
        topNow,
        deviationPct: devPct(spot, fairValueNow),
        percentile: Number.isFinite(pct) ? pct : null,
      };
    }
  }
  if (trendsAnchor) {
    const tr = buildTrendsStatus(publishedTrendParams(), trendsAnchor, todayUtc);
    if (tr) out.trends = tr;
  }
  return out;
}
