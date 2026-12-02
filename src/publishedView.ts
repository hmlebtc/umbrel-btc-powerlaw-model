/**
 * `/api/status.published` (v0.3.0): the models' PUBLISHED constants (src/published.ts)
 * evaluated now. Kept beside refractionView.ts and built from the same rules as the
 * live blocks — the power-law trend at today's whole-day t (as buildStatus does), the
 * Refraction lines at the live tip or the projected stored height (storeHeightNow is
 * the height rule heightNow() itself uses), and the live spot for the deviation and
 * percentile — so Live and Published differ only in the numbers fed in.
 */

import type { HeightStore } from './heightStore.js';
import { t as tDays, trendUsdAt } from './model.js';
import { PUBLISHED_POWER_LAW, publishedRefractionFit } from './published.js';
import { linePriceAt, percentileOf } from './refraction.js';
import { storeHeightNow } from './refractionView.js';
import type { StatusPublished } from './types.js';

function devPct(spotUsd: number | null, fair: number): number | null {
  return spotUsd !== null && spotUsd > 0 && fair > 0 ? ((spotUsd - fair) / fair) * 100 : null;
}

/**
 * The published block for `todayUtc` / `nowMs`. The Refraction part is omitted when
 * the store knows no height (or the lines are not finite there); `percentile` comes
 * from the published set's nine-point grid and is therefore approximate.
 */
export function buildPublishedStatus(
  heightStore: HeightStore,
  spotUsd: number | null,
  todayUtc: string,
  nowMs: number,
): StatusPublished {
  const spot = spotUsd !== null && spotUsd > 0 ? spotUsd : null;
  const fair = trendUsdAt(PUBLISHED_POWER_LAW.a, PUBLISHED_POWER_LAW.n, tDays(todayUtc));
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
  return out;
}
