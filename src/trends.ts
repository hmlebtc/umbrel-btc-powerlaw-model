/**
 * Power trends engine (v0.5.0 "Trends" mode). PURE — no I/O, no clock, no timers,
 * no globals, and NO hard-coded model coefficient: every A, B and statistic is
 * computed from the sample it is given (the published set lives in published.ts and
 * is passed in as plain parameters by the server; this module never imports it).
 *
 * After Porkopolis Economics' "power trend" page; an independent re-implementation.
 *
 * CLOCKS
 *   d(date)  = whole UTC days since 2009-01-03
 *   calendar : x = 1 + d                    (2009-01-03 is day 1)
 *   blocktime: x = 1 + h / 144              (h = true chain height at the END of that UTC day)
 *   For a date after the last observation, h = h_last + 144 * (days after the last date).
 *
 * COINS
 *   coins(h) = sum over blocks 0..h of 50 / 2^floor(i / 210000) (genesis included),
 *   closed form. Market cap data = close * coins(h).
 *
 * FITS (four): OLS of ln y on ln x over every observation with y > 0:
 *   price x calendar, price x blocktime, market cap x calendar, market cap x blocktime.
 *   y = A * x^B; R2 = 1 - SSE/SST; RMSE = sqrt(mean squared residual) and bias = mean
 *   residual, both in natural-log units, in sample.
 * TRENDS (six): the four fits, plus "price x coins" = price trend * coins(h) on each clock.
 *
 * DIEBOLD-MARIANO (calendar vs blocktime, same y, same days): d_i = e_cal,i^2 - e_blk,i^2
 *   (in-sample ln residuals); DM = mean(d) / sqrt(LRV / n), LRV a Bartlett-kernel
 *   (Newey-West) long-run variance with the Andrews (1991) AR(1) automatic bandwidth
 *   L = 1.1447 * (alpha1 * n)^(1/3), alpha1 = 4 rho^2 / ((1 - rho)^2 (1 + rho)^2), rho the
 *   lag-1 autocorrelation of d, L capped at n - 1; two-sided normal p-value. Porkopolis does
 *   not publish his method: this is a standard form, not a reproduction of his numbers.
 */

// ---------------------------------------------------------------------------
// Constants (definitions, not fitted values)
// ---------------------------------------------------------------------------

/** Clock origin: 2009-01-03 is calendar day 1. */
export const TRENDS_ORIGIN = '2009-01-03';
/** Blocks per day on the blocktime clock and in the height projection. */
export const TRENDS_BLOCKS_PER_DAY = 144;
/** Blocks per subsidy era. */
export const HALVING_INTERVAL = 210_000;
/** Subsidy of the first era, BTC per block. */
export const INITIAL_SUBSIDY = 50;
/** Bandwidth constant of the Andrews (1991) rule for the Bartlett kernel. */
export const ANDREWS_BARTLETT_CONSTANT = 1.1447;
/** Projection horizons in whole years after the last observation, then a fixed date. */
export const PROJECTION_YEARS: readonly number[] = Object.freeze([1, 2, 3, 4, 5, 10, 15, 20]);
export const PROJECTION_FIXED_DATE = '2050-12-31';
/** Fewest observations a fit accepts. */
export const TRENDS_MIN_POINTS = 3;
/**
 * Data-row TTM: when the observation used for "365 days earlier" is more than this many
 * days before that date (a gap in the series), the data rows' TTM is null.
 */
export const TTM_MAX_GAP_DAYS = 7;

const DAY_MS = 86_400_000;
const ORIGIN_MS = Date.UTC(2009, 0, 3);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** One daily close with the true chain height at the end of its UTC day. */
export interface TrendObservation {
  date: string;
  h: number;
  usd: number;
}

/** The four direct fits. */
export type TrendFitKey = 'priceCalendar' | 'priceBlocktime' | 'marketCapCalendar' | 'marketCapBlocktime';
/** The six trends (the four fits plus price x coins on each clock). */
export type TrendKey = TrendFitKey | 'priceCoinsCalendar' | 'priceCoinsBlocktime';
/** Rows of the statistics table. */
export type TrendStatKey = TrendKey | 'priceData' | 'marketCapData';

export const TREND_FIT_KEYS: readonly TrendFitKey[] = Object.freeze([
  'priceCalendar',
  'priceBlocktime',
  'marketCapCalendar',
  'marketCapBlocktime',
] as TrendFitKey[]);

/** Projection-table order. */
export const TREND_KEYS: readonly TrendKey[] = Object.freeze([
  'priceCalendar',
  'priceBlocktime',
  'priceCoinsCalendar',
  'priceCoinsBlocktime',
  'marketCapCalendar',
  'marketCapBlocktime',
] as TrendKey[]);

/** Statistics-table order. */
export const TREND_STAT_KEYS: readonly TrendStatKey[] = Object.freeze([
  'priceData',
  'priceCalendar',
  'priceBlocktime',
  'priceCoinsCalendar',
  'priceCoinsBlocktime',
  'marketCapData',
  'marketCapCalendar',
  'marketCapBlocktime',
] as TrendStatKey[]);

export const TREND_STAT_LABELS: Readonly<Record<TrendStatKey, string>> = Object.freeze({
  priceData: 'Price (data)',
  priceCalendar: 'Price power trend, calendar',
  priceBlocktime: 'Price power trend, blocktime',
  priceCoinsCalendar: 'Power price x coins, calendar',
  priceCoinsBlocktime: 'Power price x coins, blocktime',
  marketCapData: 'Market cap (data)',
  marketCapCalendar: 'Market cap power trend, calendar',
  marketCapBlocktime: 'Market cap power trend, blocktime',
});

export const TREND_PROJECTION_LABELS: Readonly<Record<TrendKey, string>> = Object.freeze({
  priceCalendar: 'Price trend, calendar',
  priceBlocktime: 'Price trend, blocktime',
  priceCoinsCalendar: 'Price x coins, calendar',
  priceCoinsBlocktime: 'Price x coins, blocktime',
  marketCapCalendar: 'Market cap trend, calendar',
  marketCapBlocktime: 'Market cap trend, blocktime',
});

/** y = A * x^B on one clock. */
export interface TrendParams {
  A: number;
  B: number;
}
export type TrendParamSet = Record<TrendFitKey, TrendParams>;

/** One OLS fit of ln y on ln x. */
export interface TrendPowerFit extends TrendParams {
  /** ln A (full precision; A = exp(lnA)). */
  lnA: number;
  r2: number;
  /** sqrt(mean squared residual), natural-log units, in sample. */
  rmse: number;
  /** Mean residual, natural-log units (zero up to rounding for OLS with an intercept). */
  bias: number;
  /** Observations used (y > 0). */
  n: number;
  /** First / last observation used. */
  dataStart: string;
  dataEnd: string;
}

/** One Diebold-Mariano comparison, calendar vs blocktime. null fields = not computable. */
export interface TrendDieboldMariano {
  /** mean(d) / sqrt(LRV / n), d = e_cal^2 - e_blk^2; positive = calendar errors larger. */
  statistic: number | null;
  /** Two-sided p-value from the standard normal. */
  pValue: number | null;
  /** Andrews AR(1) bandwidth used (after the cap). */
  bandwidth: number | null;
  /** Lag-1 autocorrelation of d. */
  rho: number | null;
  /** Mean loss differential. */
  meanLossDiff: number | null;
  n: number;
}

/** A dated observation the tables are anchored on. */
export interface TrendAnchorPoint {
  date: string;
  h: number;
  usd: number;
}

/** The sample facts the tables need (all from the fitted sample). */
export interface TrendAnchor {
  count: number;
  first: TrendAnchorPoint;
  last: TrendAnchorPoint;
  /** The observation exactly 365 days before `last`, else the nearest earlier one; null when none. */
  yearBefore: TrendAnchorPoint | null;
  /** The date exactly 365 days before `last` and the height there (stored, else interpolated between the neighbouring observations); null before the sample. */
  yearAgo: { date: string; h: number } | null;
}

/** What fitTrends returns (persisted, with provenance, as FitRecord.trends). */
export interface TrendsFit {
  conventions: {
    origin: string;
    calendarClock: string;
    blocktimeClock: string;
    blocksPerDay: number;
    coins: string;
    marketCap: string;
    regression: string;
    dieboldMariano: string;
  };
  fits: Record<TrendFitKey, TrendPowerFit>;
  dieboldMariano: { price: TrendDieboldMariano; marketCap: TrendDieboldMariano };
  anchor: TrendAnchor;
}

/** Per-row statistics shown beside the values (null = not applicable / not published). */
export interface TrendRowStats {
  intercept: number | null;
  slope: number | null;
  r2: number | null;
  rmse: number | null;
  bias: number | null;
}

export interface TrendDmCell {
  statistic: number | null;
  pValue: number | null;
  /** Porkopolis' second, bracketed p-value: published set only (method unidentified). */
  bracketPValue?: number | null;
  vs: 'calendar' | 'blocktime';
}

export interface TrendStatRow extends TrendRowStats {
  key: TrendStatKey;
  label: string;
  kind: 'data' | 'trend' | 'trendCoins';
  /** Clock origin for trend rows; null for data rows. */
  fitFrom: string | null;
  /** Last observation date for trend rows; null for data rows. */
  fitEnd: string | null;
  firstDate: string;
  firstValue: number | null;
  lastDate: string;
  lastValue: number | null;
  /** Data rows: last value / the calendar trend of the same quantity on the last date. */
  multiple: number | null;
  cagr: number | null;
  ttm: number | null;
  /** Trend rows: ln 2 / ln(1 + TTM), years. */
  doublingYears: number | null;
  /** Trend fits: p = 2^(1/B) - 1, the growth in time-since-origin per doubling. */
  doublingTimeGrowth: number | null;
  errorRank: 1 | 2 | null;
  dm: TrendDmCell | null;
}

export interface TrendProjectionColumn {
  /** Whole years after the last observation, or null for the fixed date. */
  years: number | null;
  date: string;
  /** Projected height at that date (h_last + 144 * days). */
  h: number;
}

export interface TrendProjectionRow {
  key: TrendKey;
  label: string;
  values: Array<number | null>;
}

export interface TrendTables {
  statistics: TrendStatRow[];
  projections: { from: string; columns: TrendProjectionColumn[]; rows: TrendProjectionRow[] };
}

// ---------------------------------------------------------------------------
// Dates and clocks
// ---------------------------------------------------------------------------

/** ms of 00:00 UTC on a strict `YYYY-MM-DD` date (round-trip checked), else NaN. */
export function utcDayMs(date: string): number {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const y = Number(date.slice(0, 4));
  const mo = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return NaN;
  return ms;
}

function isoOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Whole UTC days since 2009-01-03 (0 on that day); NaN for a malformed date. */
export function dayIndex(date: string): number {
  const ms = utcDayMs(date);
  return Number.isFinite(ms) ? Math.round((ms - ORIGIN_MS) / DAY_MS) : NaN;
}

/** Whole days from `a` to `b` (negative when b is earlier). */
export function daysBetween(a: string, b: string): number {
  const x = utcDayMs(a);
  const y = utcDayMs(b);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / DAY_MS) : NaN;
}

/** `date` plus n whole days. */
export function addDaysIso(date: string, n: number): string {
  return isoOf(utcDayMs(date) + n * DAY_MS);
}

/** The same month and day `n` years later; 29 February falls back to 28 February. */
export function addYearsSameDay(date: string, n: number): string {
  const ms = utcDayMs(date);
  if (!Number.isFinite(ms)) return '';
  const d0 = new Date(ms);
  const y = d0.getUTCFullYear() + n;
  const m = d0.getUTCMonth();
  let day = d0.getUTCDate();
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  if (day > last) day = last;
  return isoOf(Date.UTC(y, m, day));
}

/** Calendar clock x = 1 + d. */
export function calendarClock(date: string): number {
  return 1 + dayIndex(date);
}

/** Blocktime clock x = 1 + h / 144. */
export function blocktimeClock(h: number): number {
  return 1 + h / TRENDS_BLOCKS_PER_DAY;
}

/** Height on a date after the anchor's last observation: h_last + 144 per whole day. */
export function projectedHeight(lastH: number, lastDate: string, date: string): number {
  return lastH + TRENDS_BLOCKS_PER_DAY * daysBetween(lastDate, date);
}

// ---------------------------------------------------------------------------
// Coins outstanding (protocol schedule, closed form)
// ---------------------------------------------------------------------------

/**
 * BTC issued by blocks 0..h inclusive: sum of 50 / 2^floor(i / 210000), genesis
 * included. With n = h + 1 blocks, k = floor(n / 210000) complete eras and r the rest:
 * 210000 * 100 * (1 - 2^-k) + r * 50 / 2^k. A fractional h is floored; h < 0 gives 0;
 * NaN for a non-finite h.
 */
export function coinsAt(h: number): number {
  if (!Number.isFinite(h)) return NaN;
  const n = Math.floor(h) + 1;
  if (n <= 0) return 0;
  const k = Math.floor(n / HALVING_INTERVAL);
  const r = n - k * HALVING_INTERVAL;
  const half = Math.pow(2, -k);
  return HALVING_INTERVAL * 2 * INITIAL_SUBSIDY * (1 - half) + r * INITIAL_SUBSIDY * half;
}

// ---------------------------------------------------------------------------
// OLS on logs
// ---------------------------------------------------------------------------

export interface LogOls {
  lnA: number;
  B: number;
  r2: number;
  rmse: number;
  bias: number;
  n: number;
  /** ln y - (lnA + B ln x), in input order. */
  residuals: number[];
}

/**
 * OLS of ln y on ln x (centred sums). Every pair must be finite and positive (the
 * caller filters). Throws below TRENDS_MIN_POINTS points or for a degenerate x or y.
 */
export function olsLogLog(x: readonly number[], y: readonly number[]): LogOls {
  const n = x.length;
  if (n !== y.length) throw new Error('x and y differ in length');
  if (n < TRENDS_MIN_POINTS) throw new Error(`need at least ${TRENDS_MIN_POINTS} points, got ${n}`);
  const lx = new Array<number>(n);
  const ly = new Array<number>(n);
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    const xi = x[i] as number;
    const yi = y[i] as number;
    if (!(xi > 0) || !(yi > 0) || !Number.isFinite(xi) || !Number.isFinite(yi)) throw new Error(`invalid point ${i}`);
    lx[i] = Math.log(xi);
    ly[i] = Math.log(yi);
    sx += lx[i] as number;
    sy += ly[i] as number;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (lx[i] as number) - mx;
    const dy = (ly[i] as number) - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (!(sxx > 0)) throw new Error('degenerate x (all equal)');
  if (!(syy > 0)) throw new Error('degenerate y (all equal)');
  const B = sxy / sxx;
  const lnA = my - B * mx;
  const residuals = new Array<number>(n);
  let sse = 0;
  let se = 0;
  for (let i = 0; i < n; i++) {
    const e = (ly[i] as number) - (lnA + B * (lx[i] as number));
    residuals[i] = e;
    sse += e * e;
    se += e;
  }
  return { lnA, B, r2: 1 - sse / syy, rmse: Math.sqrt(sse / n), bias: se / n, n, residuals };
}

// ---------------------------------------------------------------------------
// Diebold-Mariano
// ---------------------------------------------------------------------------

/** Upper tail of the standard normal, Q(z) = P(Z > z), to ~1e-15 relative. */
export function normalSf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  if (z < 0) return 1 - normalSf(-z);
  const x = z / Math.SQRT2;
  return 0.5 * erfcPos(x);
}

/** erfc(x) for x >= 0. */
function erfcPos(x: number): number {
  if (x === Infinity) return 0;
  if (x < 2) {
    // erf(x) = 2/sqrt(pi) * exp(-x^2) * sum_n 2^n x^(2n+1) / (1*3*...*(2n+1)): all terms positive
    let term = x;
    let sum = x;
    const x2 = x * x;
    for (let k = 1; k < 200; k++) {
      term *= (2 * x2) / (2 * k + 1);
      sum += term;
      if (term < sum * 1e-17) break;
    }
    return 1 - (2 / Math.sqrt(Math.PI)) * Math.exp(-x2) * sum;
  }
  // continued fraction (modified Lentz): erfc(x) = exp(-x^2)/sqrt(pi) * 1/(x + (1/2)/(x + 1/(x + (3/2)/(x + ...))))
  const tiny = 1e-300;
  let f = x;
  let C = x;
  let D = 0;
  for (let k = 1; k < 500; k++) {
    const a = k / 2;
    D = x + a * D;
    D = D === 0 ? tiny : D;
    C = x + a / C;
    C = C === 0 ? tiny : C;
    D = 1 / D;
    const delta = C * D;
    f *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.exp(-x * x) / Math.sqrt(Math.PI) / f;
}

/**
 * Diebold-Mariano test of equal squared-error loss, calendar (e1) vs blocktime (e2),
 * on aligned in-sample residuals. Bartlett long-run variance with the Andrews AR(1)
 * bandwidth (capped at n - 1; an autocorrelation at or near +-1 takes the cap). Every
 * field is null when it cannot be computed (n < 3, a constant differential, a
 * non-positive variance): no NaN or Infinity is ever returned.
 */
export function dieboldMariano(e1: readonly number[], e2: readonly number[]): TrendDieboldMariano {
  const n = Math.min(e1.length, e2.length);
  const none: TrendDieboldMariano = { statistic: null, pValue: null, bandwidth: null, rho: null, meanLossDiff: null, n };
  if (e1.length !== e2.length || n < 3) return none;
  const d = new Array<number>(n);
  let s = 0;
  for (let i = 0; i < n; i++) {
    const a = e1[i] as number;
    const b = e2[i] as number;
    const v = a * a - b * b;
    if (!Number.isFinite(v)) return none;
    d[i] = v;
    s += v;
  }
  const mean = s / n;
  const u = d.map((v) => v - mean);
  let den = 0;
  let num = 0;
  for (let i = 0; i < n - 1; i++) den += (u[i] as number) * (u[i] as number);
  for (let i = 1; i < n; i++) num += (u[i] as number) * (u[i - 1] as number);
  const out: TrendDieboldMariano = { ...none, meanLossDiff: finiteOrNull(mean) };
  if (!(den > 0)) return out; // constant differential: no variance, no test
  const rho = num / den;
  out.rho = finiteOrNull(rho);
  const cap = n - 1;
  let L: number;
  const alpha1 = (4 * rho * rho) / ((1 - rho) * (1 - rho) * (1 + rho) * (1 + rho));
  if (!Number.isFinite(rho) || Math.abs(rho) >= 1 - 1e-12 || !Number.isFinite(alpha1)) L = cap;
  else L = Math.min(cap, ANDREWS_BARTLETT_CONSTANT * Math.cbrt(alpha1 * n));
  out.bandwidth = L;
  let v = 0;
  for (let i = 0; i < n; i++) v += (u[i] as number) * (u[i] as number);
  v /= n;
  const kMax = Math.floor(L);
  for (let k = 1; k <= kMax; k++) {
    let g = 0;
    for (let i = k; i < n; i++) g += (u[i] as number) * (u[i - k] as number);
    v += 2 * (1 - k / (L + 1)) * (g / n);
  }
  if (!(v > 0) || !Number.isFinite(v)) return out;
  const stat = mean / Math.sqrt(v / n);
  if (!Number.isFinite(stat)) return out;
  out.statistic = stat;
  out.pValue = finiteOrNull(Math.min(1, 2 * normalSf(Math.abs(stat))));
  return out;
}

function finiteOrNull(v: number): number | null {
  return Number.isFinite(v) ? v : null;
}

// ---------------------------------------------------------------------------
// Fitting the six trends
// ---------------------------------------------------------------------------

/** Clean a sample: valid dates, finite h >= 0, usd > 0; ascending; one row per date (the last wins). */
export function cleanTrendSample(sample: readonly TrendObservation[]): TrendObservation[] {
  const byDate = new Map<string, TrendObservation>();
  for (const o of sample) {
    if (!o || !Number.isFinite(utcDayMs(o.date))) continue;
    if (!Number.isFinite(o.h) || o.h < 0 || !(o.usd > 0) || !Number.isFinite(o.usd)) continue;
    byDate.set(o.date, { date: o.date, h: o.h, usd: o.usd });
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Height on a past date: stored when observed, else linear in days between the neighbours; null outside the sample. */
export function heightOnPastDate(sample: readonly TrendObservation[], date: string): number | null {
  const t = utcDayMs(date);
  if (!Number.isFinite(t) || sample.length === 0) return null;
  let lo = 0;
  let hi = sample.length - 1;
  if (date < (sample[0] as TrendObservation).date || date > (sample[hi] as TrendObservation).date) return null;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((sample[mid] as TrendObservation).date < date) lo = mid + 1;
    else hi = mid;
  }
  const at = sample[lo] as TrendObservation;
  if (at.date === date) return at.h;
  const prev = sample[lo - 1] as TrendObservation;
  const span = daysBetween(prev.date, at.date);
  const w = daysBetween(prev.date, date) / span;
  return prev.h + w * (at.h - prev.h);
}

/** The sample facts the tables are built from. */
export function trendAnchorOf(sample: readonly TrendObservation[]): TrendAnchor {
  if (sample.length === 0) throw new Error('empty sample');
  const first = sample[0] as TrendObservation;
  const last = sample[sample.length - 1] as TrendObservation;
  const target = addDaysIso(last.date, -365);
  let yearBefore: TrendAnchorPoint | null = null;
  for (let i = sample.length - 1; i >= 0; i--) {
    const o = sample[i] as TrendObservation;
    if (o.date <= target) {
      yearBefore = { date: o.date, h: o.h, usd: o.usd };
      break;
    }
  }
  const hAgo = heightOnPastDate(sample, target);
  return {
    count: sample.length,
    first: { date: first.date, h: first.h, usd: first.usd },
    last: { date: last.date, h: last.h, usd: last.usd },
    yearBefore,
    yearAgo: hAgo === null ? null : { date: target, h: hAgo },
  };
}

/**
 * Fit the four direct trends and the two Diebold-Mariano comparisons on one sample
 * (date, true height at the end of the day, close). Throws when the sample is too thin.
 */
export function fitTrends(input: readonly TrendObservation[]): TrendsFit {
  const sample = cleanTrendSample(input);
  if (sample.length < TRENDS_MIN_POINTS) throw new Error(`trends need at least ${TRENDS_MIN_POINTS} closes, got ${sample.length}`);
  const xc: number[] = [];
  const xb: number[] = [];
  const pr: number[] = [];
  const mc: number[] = [];
  const dates: string[] = [];
  for (const o of sample) {
    xc.push(calendarClock(o.date));
    xb.push(blocktimeClock(o.h));
    pr.push(o.usd);
    mc.push(o.usd * coinsAt(o.h));
    dates.push(o.date);
  }
  const fitOn = (x: number[], y: number[]): { fit: TrendPowerFit; residuals: number[] } => {
    const xs: number[] = [];
    const ys: number[] = [];
    const ds: string[] = [];
    for (let i = 0; i < x.length; i++) {
      if ((y[i] as number) > 0 && (x[i] as number) > 0) {
        xs.push(x[i] as number);
        ys.push(y[i] as number);
        ds.push(dates[i] as string);
      }
    }
    const o = olsLogLog(xs, ys);
    return {
      fit: {
        A: Math.exp(o.lnA),
        B: o.B,
        lnA: o.lnA,
        r2: o.r2,
        rmse: o.rmse,
        bias: o.bias,
        n: o.n,
        dataStart: ds[0] as string,
        dataEnd: ds[ds.length - 1] as string,
      },
      residuals: o.residuals,
    };
  };
  const pc = fitOn(xc, pr);
  const pb = fitOn(xb, pr);
  const mcc = fitOn(xc, mc);
  const mcb = fitOn(xb, mc);
  return {
    conventions: {
      origin: TRENDS_ORIGIN,
      calendarClock: 'x = 1 + whole UTC days since 2009-01-03',
      blocktimeClock: 'x = 1 + h / 144, h = true chain height at the end of the UTC day',
      blocksPerDay: TRENDS_BLOCKS_PER_DAY,
      coins: 'sum over blocks 0..h of 50 / 2^floor(i / 210000), genesis included',
      marketCap: 'close * coins(h)',
      regression: 'OLS of ln y on ln x over every observation with y > 0; RMSE and bias in natural-log units, in sample',
      dieboldMariano:
        'squared-error loss differential of the in-sample ln residuals (calendar minus blocktime); Bartlett long-run variance, Andrews (1991) AR(1) bandwidth capped at n - 1; two-sided normal p-value',
    },
    fits: { priceCalendar: pc.fit, priceBlocktime: pb.fit, marketCapCalendar: mcc.fit, marketCapBlocktime: mcb.fit },
    dieboldMariano: {
      price: dieboldMariano(pc.residuals, pb.residuals),
      marketCap: dieboldMariano(mcc.residuals, mcb.residuals),
    },
    anchor: trendAnchorOf(sample),
  };
}

// ---------------------------------------------------------------------------
// Evaluating trends and building the two tables
// ---------------------------------------------------------------------------

/** The four (A, B) pairs of a fit. */
export function paramsOf(fit: Pick<TrendsFit, 'fits'>): TrendParamSet {
  const p = (k: TrendFitKey): TrendParams => ({ A: fit.fits[k].A, B: fit.fits[k].B });
  return {
    priceCalendar: p('priceCalendar'),
    priceBlocktime: p('priceBlocktime'),
    marketCapCalendar: p('marketCapCalendar'),
    marketCapBlocktime: p('marketCapBlocktime'),
  };
}

function power(p: TrendParams, x: number): number {
  return x > 0 ? p.A * Math.pow(x, p.B) : NaN;
}

/** A trend's value on `date` at height `h` (h = the true or projected height that day). */
export function trendValueAt(params: TrendParamSet, key: TrendKey, date: string, h: number): number {
  switch (key) {
    case 'priceCalendar':
      return power(params.priceCalendar, calendarClock(date));
    case 'priceBlocktime':
      return power(params.priceBlocktime, blocktimeClock(h));
    case 'priceCoinsCalendar':
      return power(params.priceCalendar, calendarClock(date)) * coinsAt(h);
    case 'priceCoinsBlocktime':
      return power(params.priceBlocktime, blocktimeClock(h)) * coinsAt(h);
    case 'marketCapCalendar':
      return power(params.marketCapCalendar, calendarClock(date));
    case 'marketCapBlocktime':
      return power(params.marketCapBlocktime, blocktimeClock(h));
    default:
      return NaN;
  }
}

/** Height for a date from the anchor: the last observation's own, or projected after it. */
export function anchorHeightAt(anchor: TrendAnchor, date: string): number {
  return date >= anchor.last.date ? projectedHeight(anchor.last.h, anchor.last.date, date) : NaN;
}

/** All six trends on a date on or after the last observation. */
export function trendsAt(params: TrendParamSet, anchor: TrendAnchor, date: string): Record<TrendKey, number | null> {
  const h = anchorHeightAt(anchor, date);
  const out = {} as Record<TrendKey, number | null>;
  for (const k of TREND_KEYS) out[k] = finiteOrNull(trendValueAt(params, k, date, h));
  return out;
}

function cagrOf(first: number | null, last: number | null, days: number): number | null {
  if (first === null || last === null || !(first > 0) || !(last > 0) || !(days > 0)) return null;
  return finiteOrNull(Math.pow(last / first, 365.25 / days) - 1);
}

function ratioLessOne(a: number | null, b: number | null): number | null {
  return a !== null && b !== null && b > 0 ? finiteOrNull(a / b - 1) : null;
}

function doublingOf(ttm: number | null): number | null {
  return ttm !== null && ttm > 0 ? finiteOrNull(Math.LN2 / Math.log(1 + ttm)) : null;
}

/** p = 2^(1/B) - 1: the growth in time since the clock origin over which the trend doubles. */
export function doublingTimeGrowth(B: number): number | null {
  return B > 0 ? finiteOrNull(Math.pow(2, 1 / B) - 1) : null;
}

/** The comparison the tables show for one quantity (calendar vs blocktime). */
export interface TrendDmInput {
  statistic: number | null;
  pValue: number | null;
  bracketPValue?: number | null;
}

/** Optional overrides of buildTrendTables (the published set's own fit-end dates). */
export interface TrendTableOptions {
  /** "Fit end" of the trend rows: price and price x coins rows, and market cap rows. */
  fitEnd?: { price?: string; marketCap?: string };
}

/**
 * The statistics table (eight rows) and the projections table (six rows) for one
 * parameter set anchored on one sample. `stats` carries the per-fit numbers shown in
 * the Intercept / Slope / R2 / Error / Bias columns (the live fit's, or the published
 * printed ones); `dm` the two comparisons. Pure; every number is finite or null.
 */
export function buildTrendTables(
  params: TrendParamSet,
  anchor: TrendAnchor,
  stats: Record<TrendFitKey, TrendRowStats>,
  dm: { price: TrendDmInput | null; marketCap: TrendDmInput | null },
  options: TrendTableOptions = {},
): TrendTables {
  const { first, last, yearAgo } = anchor;
  // the observation 365 days earlier, or the nearest earlier one within TTM_MAX_GAP_DAYS
  const target = addDaysIso(last.date, -365);
  const yearBefore =
    anchor.yearBefore && daysBetween(anchor.yearBefore.date, target) <= TTM_MAX_GAP_DAYS ? anchor.yearBefore : null;
  const spanDays = daysBetween(first.date, last.date);
  const val = (k: TrendKey, date: string, h: number): number | null => finiteOrNull(trendValueAt(params, k, date, h));
  const mcData = (p: TrendAnchorPoint | null): number | null => (p ? finiteOrNull(p.usd * coinsAt(p.h)) : null);

  const rmse = (k: TrendFitKey): number | null => stats[k].rmse;
  const rank = (self: TrendFitKey, other: TrendFitKey): 1 | 2 | null => {
    const a = rmse(self);
    const b = rmse(other);
    if (a === null || b === null) return null;
    return a <= b ? 1 : 2;
  };
  const dmCell = (q: TrendDmInput | null, cal: boolean): TrendDmCell | null => {
    if (!q) return null;
    const s = q.statistic;
    return {
      statistic: s === null ? null : cal ? s : -s,
      pValue: q.pValue,
      ...(q.bracketPValue !== undefined ? { bracketPValue: q.bracketPValue } : {}),
      vs: cal ? 'blocktime' : 'calendar',
    };
  };

  const dataRow = (key: 'priceData' | 'marketCapData'): TrendStatRow => {
    const isPrice = key === 'priceData';
    const fv = isPrice ? first.usd : mcData(first);
    const lv = isPrice ? last.usd : mcData(last);
    const yb = yearBefore ? (isPrice ? yearBefore.usd : mcData(yearBefore)) : null;
    const calTrend = val(isPrice ? 'priceCalendar' : 'marketCapCalendar', last.date, last.h);
    return {
      key,
      label: TREND_STAT_LABELS[key],
      kind: 'data',
      fitFrom: null,
      fitEnd: null,
      firstDate: first.date,
      firstValue: fv,
      lastDate: last.date,
      lastValue: lv,
      multiple: lv !== null && calTrend !== null && calTrend > 0 ? finiteOrNull(lv / calTrend) : null,
      cagr: cagrOf(fv, lv, spanDays),
      ttm: ratioLessOne(lv, yb),
      doublingYears: null,
      doublingTimeGrowth: null,
      intercept: null,
      slope: null,
      r2: null,
      rmse: null,
      bias: null,
      errorRank: null,
      dm: null,
    };
  };

  const trendRow = (key: TrendKey): TrendStatRow => {
    const coins = key === 'priceCoinsCalendar' || key === 'priceCoinsBlocktime';
    const fitKey: TrendFitKey = key === 'priceCoinsCalendar' ? 'priceCalendar' : key === 'priceCoinsBlocktime' ? 'priceBlocktime' : key;
    const fv = val(key, first.date, first.h);
    const lv = val(key, last.date, last.h);
    const ago = yearAgo ? val(key, yearAgo.date, yearAgo.h) : null;
    const ttm = ratioLessOne(lv, ago);
    const st = stats[fitKey];
    const isCal = fitKey === 'priceCalendar' || fitKey === 'marketCapCalendar';
    const other: TrendFitKey =
      fitKey === 'priceCalendar' ? 'priceBlocktime' : fitKey === 'priceBlocktime' ? 'priceCalendar' : fitKey === 'marketCapCalendar' ? 'marketCapBlocktime' : 'marketCapCalendar';
    const isPrice = fitKey === 'priceCalendar' || fitKey === 'priceBlocktime';
    return {
      key,
      label: TREND_STAT_LABELS[key],
      kind: coins ? 'trendCoins' : 'trend',
      fitFrom: TRENDS_ORIGIN,
      fitEnd: (isPrice ? options.fitEnd?.price : options.fitEnd?.marketCap) ?? last.date,
      firstDate: first.date,
      firstValue: fv,
      lastDate: last.date,
      lastValue: lv,
      multiple: null,
      cagr: cagrOf(fv, lv, spanDays),
      ttm,
      doublingYears: doublingOf(ttm),
      doublingTimeGrowth: coins || st.slope === null ? null : doublingTimeGrowth(st.slope),
      intercept: st.intercept,
      slope: st.slope,
      r2: st.r2,
      rmse: coins ? null : st.rmse,
      bias: coins ? null : st.bias,
      errorRank: coins ? null : rank(fitKey, other),
      dm: coins ? null : dmCell(isPrice ? dm.price : dm.marketCap, isCal),
    };
  };

  const statistics: TrendStatRow[] = TREND_STAT_KEYS.map((k) =>
    k === 'priceData' || k === 'marketCapData' ? dataRow(k) : trendRow(k),
  );

  const columns: TrendProjectionColumn[] = [];
  for (const y of PROJECTION_YEARS) {
    const date = addYearsSameDay(last.date, y);
    columns.push({ years: y, date, h: projectedHeight(last.h, last.date, date) });
  }
  columns.push({ years: null, date: PROJECTION_FIXED_DATE, h: projectedHeight(last.h, last.date, PROJECTION_FIXED_DATE) });
  const rows: TrendProjectionRow[] = TREND_KEYS.map((k) => ({
    key: k,
    label: TREND_PROJECTION_LABELS[k],
    values: columns.map((c) => val(k, c.date, c.h)),
  }));
  return { statistics, projections: { from: last.date, columns, rows } };
}

/** The per-fit statistics of a live fit, in buildTrendTables' shape. */
export function liveRowStats(fit: Pick<TrendsFit, 'fits'>): Record<TrendFitKey, TrendRowStats> {
  const out = {} as Record<TrendFitKey, TrendRowStats>;
  for (const k of TREND_FIT_KEYS) {
    const f = fit.fits[k];
    out[k] = { intercept: f.A, slope: f.B, r2: f.r2, rmse: f.rmse, bias: f.bias };
  }
  return out;
}

/** The live tables of a fit (its own parameters, statistics and Diebold-Mariano results). */
export function liveTrendTables(fit: TrendsFit): TrendTables {
  return buildTrendTables(paramsOf(fit), fit.anchor, liveRowStats(fit), {
    price: { statistic: fit.dieboldMariano.price.statistic, pValue: fit.dieboldMariano.price.pValue },
    marketCap: { statistic: fit.dieboldMariano.marketCap.statistic, pValue: fit.dieboldMariano.marketCap.pValue },
  });
}
