/**
 * Glue between the power trends engine (trends.ts, pure) and the API (v0.5.0): the
 * check that a stored record is usable, the `/api/model.trends` block with its two
 * tables, and the "now" block served by /api/status. It reads parameters only from the
 * record (or from what the caller passes in): it never imports published.ts, so the
 * Live path cannot pick up a published number.
 */

import {
  TREND_FIT_KEYS,
  TREND_KEYS,
  anchorHeightAt,
  coinsAt,
  liveTrendTables,
  paramsOf,
  trendValueAt,
  trendsAt,
  utcDayMs,
  type TrendAnchor,
  type TrendAnchorPoint,
  type TrendParamSet,
} from './trends.js';
import type { ApiTrends, StatusTrends, TrendsRecord } from './types.js';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isDate = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(utcDayMs(v));

function validPoint(p: unknown): p is TrendAnchorPoint {
  const o = p as Partial<TrendAnchorPoint> | null;
  return !!o && typeof o === 'object' && isDate(o.date) && isNum(o.h) && isNum(o.usd) && o.usd > 0 && o.h >= 0;
}

/** The anchor when well-formed, else null. */
export function validAnchor(a: unknown): TrendAnchor | null {
  const o = a as Partial<TrendAnchor> | null;
  if (!o || typeof o !== 'object' || !isNum(o.count)) return null;
  if (!validPoint(o.first) || !validPoint(o.last) || o.first.date > o.last.date) return null;
  const yb = o.yearBefore === null || o.yearBefore === undefined ? null : validPoint(o.yearBefore) ? o.yearBefore : undefined;
  if (yb === undefined) return null;
  const ya = o.yearAgo as { date?: unknown; h?: unknown } | null | undefined;
  const yearAgo = ya === null || ya === undefined ? null : isDate(ya.date) && isNum(ya.h) ? { date: ya.date, h: ya.h } : undefined;
  if (yearAgo === undefined) return null;
  return { count: o.count, first: o.first, last: o.last, yearBefore: yb, yearAgo };
}

/**
 * A stored trends record when it is complete enough to evaluate (four fits with finite
 * A > 0, B, R2, RMSE and a valid anchor), else null — a damaged or partial block never
 * reaches the evaluators. A model.json written before v0.5.0 has none.
 */
export function validTrendsRecord(rec: unknown): TrendsRecord | null {
  const r = rec as Partial<TrendsRecord> | null | undefined;
  if (!r || typeof r !== 'object' || !r.fits || typeof r.fits !== 'object') return null;
  for (const k of TREND_FIT_KEYS) {
    const f = (r.fits as Record<string, unknown>)[k] as Record<string, unknown> | undefined;
    if (!f || !isNum(f.A) || !(f.A > 0) || !isNum(f.B) || !isNum(f.r2) || !isNum(f.rmse)) return null;
  }
  if (!validAnchor(r.anchor)) return null;
  if (!r.dieboldMariano || typeof r.dieboldMariano !== 'object') return null;
  return r as TrendsRecord;
}

/** `/api/model.trends`: the record plus its live tables. */
export function apiTrendsBlock(rec: TrendsRecord): ApiTrends {
  return { ...rec, tables: liveTrendTables(rec) };
}

const finiteOrNull = (v: number): number | null => (Number.isFinite(v) ? v : null);

/**
 * The six trends on `todayUtc` (heights projected from the anchor's last observation)
 * and the last observation's data, for one parameter set. Null when today precedes the
 * last observation or the dates are malformed.
 */
export function buildTrendsStatus(params: TrendParamSet, anchor: TrendAnchor, todayUtc: string): StatusTrends | null {
  if (!isDate(todayUtc) || todayUtc < anchor.last.date) return null;
  const heightNow = anchorHeightAt(anchor, todayUtc);
  if (!isNum(heightNow)) return null;
  const last = anchor.last;
  const coins = coinsAt(last.h);
  const marketCap = last.usd * coins;
  const pc = trendValueAt(params, 'priceCalendar', last.date, last.h);
  const mc = trendValueAt(params, 'marketCapCalendar', last.date, last.h);
  const values = trendsAt(params, anchor, todayUtc);
  for (const k of TREND_KEYS) if (values[k] === undefined) values[k] = null;
  return {
    date: todayUtc,
    heightNow,
    values,
    data: { date: last.date, height: last.h, close: last.usd, coins, marketCap },
    multiples: {
      price: pc > 0 ? finiteOrNull(last.usd / pc) : null,
      marketCap: mc > 0 ? finiteOrNull(marketCap / mc) : null,
    },
  };
}

/** The live status block for a record. */
export function liveTrendsStatus(rec: TrendsRecord, todayUtc: string): StatusTrends | null {
  return buildTrendsStatus(paramsOf(rec), rec.anchor, todayUtc);
}
