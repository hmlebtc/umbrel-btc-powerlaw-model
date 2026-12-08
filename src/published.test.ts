// Published model constants (v0.3.0, src/published.ts): shape, provenance, the
// Refraction set reproducing the author's published tables through the engine's
// own evaluators, how those evaluators behave on a nine-point grid, and the rule
// that no other runtime module hard-codes a model coefficient.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PUBLISHED_POWER_LAW,
  PUBLISHED_REFRACTION,
  PUBLISHED_TRENDS,
  publishedModelBlock,
  publishedRefractionFit,
} from './published.js';
import { buildPublishedStatus, publishedTrendParams, publishedTrendTables, publishedTrendsBlock } from './publishedView.js';
import { HeightStore } from './heightStore.js';
import { addYearsSameDay, trendValueAt, type TrendAnchor, type TrendKey } from './trends.js';
import { t as tDays, trendUsdAt } from './model.js';
import {
  REFRACTION_ALPHA,
  REFRACTION_LADDER,
  linePriceAt,
  offsetAt,
  percentileOf,
} from './refraction.js';
import { PINNED_Q4B, PUBLISHED_EVALUATOR, REPLICA_24NOV, type PctRows } from './fixtures/refractionGolden.js';

function rel(a: number, b: number): number {
  return Math.abs(a - b) / Math.abs(b);
}
function worstOver(rows: PctRows, heights: ReadonlyArray<number>, only?: number[]): { worst: number; cells: number } {
  const fit = publishedRefractionFit();
  let worst = 0;
  let cells = 0;
  for (const [q, row] of rows) {
    if (only && !only.includes(q)) continue;
    row.forEach((v, j) => {
      if (v === null) return;
      worst = Math.max(worst, rel(linePriceAt(fit, q, heights[j] as number), v));
      cells++;
    });
  }
  return { worst, cells };
}

// ---------------------------------------------------------------------------
// Shape and provenance
// ---------------------------------------------------------------------------

test("power law: Porkopolis Economics' calendar price trend, x = 1 + days, trend only, dated 8 Dec 2026", () => {
  const p = PUBLISHED_POWER_LAW;
  assert.equal(p.n, 5.706917052);
  assert.equal(p.a, Math.log10(2.56983581e-17));
  assert.equal(p.tOffset, 1);
  assert.equal(p.source, 'Porkopolis Economics');
  assert.equal(p.asOf, '2026-12-08');
  assert.ok(p.note.length > 20);
  assert.deepEqual(Object.keys(p).sort(), ['a', 'asOf', 'n', 'note', 'source', 'tOffset'], 'no bands or other fields');
  // the formula: 2.56983581e-17 x (1 + t)^5.706917052, t = whole days since 2009-01-03
  for (const d of ['2015-06-01', '2026-12-01', '2035-01-01']) {
    const t = tDays(d);
    assert.ok(rel(trendUsdAt(p.a, p.n, t + p.tOffset), 2.56983581e-17 * Math.pow(1 + t, 5.706917052)) < 1e-12, d);
  }
  // his printed $154.35K on 2026-12-08 (t = 6548), and it is the same line as the trends set's
  assert.equal(tDays('2026-12-08'), 6548);
  assert.equal(Math.round(trendUsdAt(p.a, p.n, 6548 + p.tOffset) / 10), 15435);
  assert.ok(rel(10 ** p.a, PUBLISHED_TRENDS.lines.priceCalendar.A) < 1e-14 && p.n === PUBLISHED_TRENDS.lines.priceCalendar.B);
});

// ---------------------------------------------------------------------------
// v0.5.0: the published power trends reproduce the printed values
// ---------------------------------------------------------------------------

/** His printed form: 2 decimals of K / M / B / T. */
function printed(v: number): string {
  const a = Math.abs(v);
  const [d, u] = a >= 1e12 ? [1e12, 'T'] : a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : [1e3, 'K'];
  return '$' + (v / d).toFixed(2) + u;
}
/** Parse "$154.35K" -> [value, half a unit of the last printed digit]. */
function parsePrinted(s: string): [number, number] {
  const m = /^\$([0-9.]+)([KMBT])$/.exec(s) as RegExpExecArray;
  const unit = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[m[2] as 'K' | 'M' | 'B' | 'T'];
  return [Number(m[1]) * unit, 0.005 * unit];
}
const CAL_TODAY = '2026-12-08';
const H_0712 = 979214;
/** The app's anchor on the day his page was read: h(2026-12-07) = 979214, 144 blocks a day after it. */
const anchorAt = (lastDate: string): TrendAnchor => ({
  count: 1,
  first: { date: '2010-07-18', h: 68951, usd: 0.08584 },
  last: { date: lastDate, h: H_0712 + 144 * Math.round((Date.parse(lastDate) - Date.parse('2026-12-07')) / 86400000), usd: 47682.12 },
  yearBefore: null,
  yearAgo: null,
});
const LABELS = ['latest', '1y', '2y', '3y', '4y', '5y', '10y', '15y', '20y', '2050-12-31'];
/**
 * Every printed cell against the value the published constants give, within the
 * printed rounding (half a unit of the last digit). Cells outside it are returned
 * (label, printed, computed) so the test can name them instead of loosening.
 */
function checkPrinted(key: TrendKey, from: string, expected: string[], skipFirst = false): Array<[string, string, string]> {
  const p = publishedTrendParams();
  const hFor = (d: string): number => H_0712 + 144 * Math.round((Date.parse(d) - Date.parse('2026-12-07')) / 86400000);
  const dates = [from, ...[1, 2, 3, 4, 5, 10, 15, 20].map((y) => addYearsSameDay(from, y)), '2050-12-31'];
  const misses: Array<[string, string, string]> = [];
  dates.forEach((d, i) => {
    if (skipFirst && i === 0) return;
    const want = expected[skipFirst ? i - 1 : i] as string;
    const v = trendValueAt(p, key, d, hFor(d));
    const [pv, half] = parsePrinted(want);
    if (Math.abs(v - pv) > half) {
      // a miss must still be within one unit of the last printed digit
      assert.ok(Math.abs(v - pv) <= 3 * half, key + ' ' + LABELS[i] + ': ' + printed(v) + ' vs printed ' + want);
      misses.push([LABELS[i] as string, want, printed(v)]);
    }
  });
  return misses;
}

// The calendar price constants are a linear-program solution over every printed calendar price
// cell: ALL of them must be within the printed rounding, with no exceptions. A cell that misses
// elsewhere is named (never hidden behind a looser tolerance) and must be within one unit.
test('published trends: calendar price reproduces every printed cell (first value, latest, projections)', () => {
  const misses = checkPrinted('priceCalendar', CAL_TODAY, [
    '$154.35K', '$210.34K', '$282.34K', '$373.27K', '$487.09K', '$628.14K', '$1.94M', '$4.96M', '$11.11M', '$19.85M',
  ]);
  assert.deepEqual(misses, []);
  // his first value, $0.07 on 2010-05-22 (x = 1 + 504)
  const first = trendValueAt(publishedTrendParams(), 'priceCalendar', '2010-05-22', 0);
  assert.ok(Math.abs(first - 0.07) <= 0.005, 'first value ' + first);
});

test('published trends: price x coins on the calendar clock vs his printed cells (coins at the app heights)', () => {
  const p = publishedTrendParams();
  // first value $196.30K at h = 57093 on 2010-05-22
  const first = trendValueAt(p, 'priceCoinsCalendar', '2010-05-22', 57093);
  assert.equal(printed(first), '$196.30K');
  const misses = checkPrinted('priceCoinsCalendar', CAL_TODAY, [
    '$3.11T', '$4.27T', '$5.76T', '$7.64T', '$10.02T', '$12.97T', '$40.39T', '$103.78T', '$232.92T', '$416.57T',
  ]);
  // Two far cells miss by one unit with the app's projected heights (979214 on 2026-12-07 +144/day);
  // his coins there depend on heights he does not publish. Named, not loosened.
  assert.deepEqual(misses, [['20y', '$232.92T', '$232.91T'], ['2050-12-31', '$416.57T', '$416.56T']]);
});

test('published trends: calendar market cap vs his printed projections from 2026-12-05', () => {
  const misses = checkPrinted('marketCapCalendar', '2026-12-05', [
    '$5.10T', '$7.07T', '$9.63T', '$12.92T', '$17.12T', '$59.50T', '$168.21T', '$410.49T', '$781.23T',
  ], true);
  assert.deepEqual(misses, []);
});

test('published trends: market cap blocktime from 2026-12-05 (h = 978943, +144/day) reproduces all nine printed cells', () => {
  const p = publishedTrendParams();
  const from = '2026-12-05';
  const hFor = (d: string): number => 978943 + 144 * Math.round((Date.parse(d) - Date.parse(from)) / 86400000);
  const dates = [...[1, 2, 3, 4, 5, 10, 15, 20].map((y) => addYearsSameDay(from, y)), '2050-12-31'];
  const want = ['$4.23T', '$5.73T', '$7.66T', '$10.10T', '$13.16T', '$42.64T', '$114.19T', '$266.71T', '$492.48T'];
  dates.forEach((d, i) => {
    const v = trendValueAt(p, 'marketCapBlocktime', d, hFor(d));
    const [pv, half] = parsePrinted(want[i] as string);
    assert.ok(Math.abs(v - pv) <= half, d + ': ' + printed(v) + ' vs printed ' + want[i]);
  });
});

test('published trends: blocktime price with the app heights (979214 on 2026-12-07, +144/day) vs the expected values', () => {
  const misses = checkPrinted('priceBlocktime', CAL_TODAY, [
    '$132.32K', '$176.67K', '$232.68K', '$302.26K', '$388.02K', '$492.78K', '$1.43M', '$3.47M', '$7.47M', '$12.98M',
  ]);
  assert.deepEqual(misses, [['3y', '$302.26K', '$302.25K']]);
});

test('published trends: the set, its printed values and its note are what was decided', () => {
  const t = PUBLISHED_TRENDS;
  assert.equal(t.source, 'Porkopolis Economics');
  assert.equal(t.asOf, '2026-12-08');
  assert.equal(t.dataStart, '2010-05-22');
  assert.deepEqual(t.lines, {
    priceCalendar: { A: 2.56983581e-17, B: 5.706917052 },
    priceBlocktime: { A: 8.5162e-17, B: 5.529186 },
    marketCapCalendar: { A: 3.009181e-12, B: 6.310509 },
    marketCapBlocktime: { A: 1.092202e-11, B: 6.118487 },
  });
  assert.deepEqual(t.printed, {
    priceCalendar: { A: 2.57e-17, B: 5.71, r2: 0.9613, rmse: 0.729 },
    priceBlocktime: { A: 8.6e-17, B: 5.53, r2: 0.9672, rmse: 0.672 },
    marketCapCalendar: { A: 3.01e-12, B: 6.31, r2: 0.9644, rmse: 0.773 },
    marketCapBlocktime: { A: 1.1e-11, B: 6.12, r2: 0.9718, rmse: 0.687 },
  });
  assert.deepEqual(t.dieboldMariano, {
    price: { statistic: 1.484, pValue: 0.138, bracketPValue: 0.142 },
    marketCap: { statistic: 1.665, pValue: 0.096, bracketPValue: 0.062 },
  });
  // printed rounding is consistent with the back-solved line constants
  for (const k of ['priceCalendar', 'priceBlocktime', 'marketCapCalendar', 'marketCapBlocktime'] as const) {
    assert.equal(t.lines[k].B.toFixed(2), t.printed[k].B.toFixed(2), k + ' B');
  }
  assert.equal(t.lines.priceCalendar.A.toExponential(2), '2.57e-17');
  assert.equal(t.lines.marketCapCalendar.A.toExponential(2), '3.01e-12');
  // the note is honest about what the blocktime constants do and do not reproduce
  for (const n of ['back-solved', 'do not reproduce his printed A', 'block-height series is not published', '22 May 2010', '18 July 2010',
    'exactly three cells', '$302.25K against $302.26K', '$232.91T and $416.56T against $232.92T and $416.57T',
    'does not publish how his Diebold-Mariano', 'could not be identified']) {
    assert.ok(t.note.includes(n), 'note lacks: ' + n);
  }
  assert.ok(Object.isFrozen(t) && Object.isFrozen(t.lines.priceCalendar));
});

test('published trends: tables carry his printed statistics, values from the line constants, no bias', () => {
  const anchor = anchorAt('2026-12-07');
  const tab = publishedTrendTables(anchor);
  const row = (k: string) => tab.statistics.find((r) => r.key === k)!;
  assert.equal(row('priceCalendar').intercept, 2.57e-17);
  assert.equal(row('priceCalendar').slope, 5.71);
  assert.equal(row('priceCalendar').r2, 0.9613);
  assert.equal(row('priceCalendar').rmse, 0.729);
  assert.equal(row('priceCalendar').bias, null, 'bias is not published');
  assert.deepEqual(row('priceCalendar').dm, { statistic: 1.484, pValue: 0.138, bracketPValue: 0.142, vs: 'blocktime' });
  assert.deepEqual(row('priceBlocktime').dm, { statistic: -1.484, pValue: 0.138, bracketPValue: 0.142, vs: 'calendar' });
  assert.deepEqual(row('marketCapBlocktime').dm, { statistic: -1.665, pValue: 0.096, bracketPValue: 0.062, vs: 'calendar' });
  assert.equal(row('priceBlocktime').errorRank, 1, 'his printed errors rank blocktime first');
  // "Fit end" is his date, not the app's last close (which would drift forward daily)
  for (const k of ['priceCalendar', 'priceBlocktime', 'priceCoinsCalendar', 'priceCoinsBlocktime']) assert.equal(row(k).fitEnd, '2026-12-08', k);
  for (const k of ['marketCapCalendar', 'marketCapBlocktime']) assert.equal(row(k).fitEnd, '2026-12-05', k);
  assert.equal(publishedTrendTables(anchorAt('2027-03-01')).statistics[1]?.fitEnd, '2026-12-08', 'does not move with the app');
  assert.equal(row('priceData').fitEnd, null);
  assert.equal(row('priceCoinsBlocktime').r2, 0.9672, 'carries its price fit');
  assert.equal(row('priceCoinsBlocktime').rmse, null);
  // the last value is at the app's last observation date, from the line constants
  assert.ok(rel(row('priceCalendar').lastValue as number, 2.56983581e-17 * Math.pow(1 + tDays('2026-12-07'), 5.706917052)) < 1e-12);
  const block = publishedTrendsBlock(anchor);
  assert.ok(block.tables && block.tables.projections.rows.length === 6);
  assert.equal(publishedTrendsBlock(null).tables, undefined, 'no anchor, no tables');
  assert.ok(!/NaN|Infinity/.test(JSON.stringify(block)));
});

test('published status: the power law uses the +1 clock; trends need the live anchor', () => {
  const store = new HeightStore();
  const s = buildPublishedStatus(store, 50000, CAL_TODAY, Date.parse(CAL_TODAY + 'T12:00:00Z'));
  assert.equal(Math.round(s.powerLaw.fairValueNow / 10), 15435);
  assert.equal(s.trends, undefined);
  const s2 = buildPublishedStatus(store, 50000, CAL_TODAY, Date.parse(CAL_TODAY + 'T12:00:00Z'), anchorAt('2026-12-07'));
  assert.equal(printed(s2.trends!.values.priceCalendar as number), '$154.35K');
  assert.equal(printed(s2.trends!.values.priceBlocktime as number), '$132.32K');
  assert.equal(s2.trends!.heightNow, H_0712 + 144);
});

test('refraction: published coefficients, nine ladder points, provenance', () => {
  const r = PUBLISHED_REFRACTION;
  assert.equal(r.b0, -29.445);
  assert.equal(r.b1, 5.722);
  assert.equal(r.c, 0.1968);
  assert.equal(r.alpha, REFRACTION_ALPHA);
  assert.equal(r.alpha, 5 / 4);
  assert.deepEqual(r.gridPcts, REFRACTION_LADDER.slice(), 'grid = the nine drawn lines');
  assert.equal(r.gridOffsets.length, 9);
  assert.equal(r.gridOffsets[2], 0, 'the 5% line is the anchor: offset exactly 0');
  assert.deepEqual(r.gridOffsets, [-0.088311, -0.05665, 0, 0.1141, 0.213687, 0.530684, 0.966844, 1.441771, 1.783144]);
  for (let i = 1; i < r.gridOffsets.length; i++) {
    assert.ok((r.gridOffsets[i] as number) > (r.gridOffsets[i - 1] as number), 'offsets strictly increasing at ' + i);
  }
  assert.equal(r.source, 'Plan C');
  assert.equal(r.asOf, '2026-11-24');
  assert.equal(r.points, 5974);
  assert.equal(r.dataStart, '2010-07-18');
  assert.equal(r.dataEnd, '2026-11-24');
  assert.ok(r.note.includes('infers') && r.note.includes('better than 0.1%'));
  assert.ok(PUBLISHED_POWER_LAW.note.includes('back-solved') && PUBLISHED_POWER_LAW.note.includes('$154.35K'));
});

test('the sets are frozen; the API block is a plain copy with the documented keys', () => {
  assert.ok(Object.isFrozen(PUBLISHED_POWER_LAW) && Object.isFrozen(PUBLISHED_REFRACTION) && Object.isFrozen(PUBLISHED_TRENDS));
  assert.ok(Object.isFrozen(PUBLISHED_REFRACTION.gridOffsets));
  const b = publishedModelBlock();
  assert.deepEqual(Object.keys(b).sort(), ['powerLaw', 'refraction', 'trends']);
  assert.deepEqual(Object.keys(b.trends).sort(), ['asOf', 'dataStart', 'dieboldMariano', 'fitEnd', 'lines', 'note', 'printed', 'source']);
  assert.deepEqual(b.trends.fitEnd, { price: '2026-12-08', marketCap: '2026-12-05' });
  b.trends.lines.priceCalendar.A = 1;
  assert.equal(PUBLISHED_TRENDS.lines.priceCalendar.A, 2.56983581e-17, 'the block must not alias the constants');
  assert.deepEqual(Object.keys(b.refraction).sort(), [
    'alpha', 'asOf', 'b0', 'b1', 'c', 'dataEnd', 'dataStart', 'gridOffsets', 'gridPcts', 'note', 'points', 'source',
  ]);
  b.refraction.gridOffsets[0] = 99;
  assert.equal(PUBLISHED_REFRACTION.gridOffsets[0], -0.088311, 'the block must not alias the constants');
  // the engine-shaped view carries no invented diagnostics
  const f = publishedRefractionFit();
  assert.ok(Number.isNaN(f.lastHeight) && Number.isNaN(f.anchorLoss) && Number.isNaN(f.decayLoss));
});

// ---------------------------------------------------------------------------
// Reproducing the author's tables through the engine's evaluators
// ---------------------------------------------------------------------------

test("refraction: reproduces the author's published 25 Nov table within 0.07% at the golden heights", () => {
  // Same data and heights as refraction.test.ts's published-evaluator test.
  const { worst, cells } = worstOver(PUBLISHED_EVALUATOR.published, PUBLISHED_EVALUATOR.heights);
  assert.equal(cells, 28);
  assert.ok(worst <= 7e-4, 'worst ' + worst);
});

test('refraction: with the heights re-solved alongside the pinned values (Q4B) every cell is within 0.01%', () => {
  const { worst, cells } = worstOver(PINNED_Q4B.published, PINNED_Q4B.heights);
  assert.equal(cells, 28);
  assert.ok(worst <= 1e-4, 'worst ' + worst);
});

test('refraction: the single-cell 1% and 15% offsets reproduce the 24 Nov table cells within 0.07%', () => {
  const { worst, cells } = worstOver(REPLICA_24NOV.published, REPLICA_24NOV.heights, [1, 15]);
  assert.equal(cells, 3, '1% today, 15% today and 15% +5Y');
  assert.ok(worst <= 7e-4, 'worst ' + worst);
});

// ---------------------------------------------------------------------------
// The evaluators on a nine-point grid
// ---------------------------------------------------------------------------

test('offsetAt on the 9-point grid: exact at grid points, linear between, clamped at the ends', () => {
  const fit = publishedRefractionFit();
  const ps = PUBLISHED_REFRACTION.gridPcts;
  const os = PUBLISHED_REFRACTION.gridOffsets;
  ps.forEach((p, i) => assert.equal(offsetAt(fit, p), os[i], 'grid point ' + p));
  // halfway between 50 and 75 -> mean of z_50 and z_75; 2% -> a quarter of the way from 1 to 5
  assert.ok(Math.abs(offsetAt(fit, 62.5) - (0.530684 + 0.966844) / 2) < 1e-15);
  assert.ok(Math.abs(offsetAt(fit, 2) - (-0.05665 + 0.25 * 0.05665)) < 1e-15);
  assert.equal(offsetAt(fit, 0.01), os[0], 'clamped below 0.1');
  assert.equal(offsetAt(fit, 99.99), os[8], 'clamped above 99.9');
});

test('percentileOf on the 9-point grid inverts linePriceAt, splits at the anchor, clamps, and rejects bad input', () => {
  const fit = publishedRefractionFit();
  for (const h of [500000, 977620, 1240564, 3e6]) {
    for (const p of [0.1, 0.5, 1, 3, 5, 10, 15, 20, 25, 40, 50, 62.5, 75, 90, 95, 99, 99.9]) {
      const got = percentileOf(fit, h, linePriceAt(fit, p, h));
      assert.ok(Math.abs(got - p) < 1e-9, 'round trip p=' + p + ' h=' + h + ' got ' + got);
    }
    assert.equal(percentileOf(fit, h, linePriceAt(fit, 0.1, h) * 0.5), 0.1, 'below the floor clamps to 0.1');
    assert.equal(percentileOf(fit, h, linePriceAt(fit, 99.9, h) * 2), 99.9, 'above the top clamps to 99.9');
  }
  // between two grid lines the answer is linear in the offset, not exact: midway in
  // log-price between the 50% and 75% lines reads 62.5
  const h = 977620;
  const mid = Math.sqrt(linePriceAt(fit, 50, h) * linePriceAt(fit, 75, h));
  assert.ok(Math.abs(percentileOf(fit, h, mid) - 62.5) < 1e-9);
  assert.ok(Number.isNaN(percentileOf(fit, 0, 1000)) && Number.isNaN(percentileOf(fit, h, -1)));
});

// ---------------------------------------------------------------------------
// "The ONLY place in the codebase where model coefficients are hard-coded"
// ---------------------------------------------------------------------------

test('no other runtime module carries a published coefficient', () => {
  const root = dirname(fileURLToPath(import.meta.url));
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) {
        if (name !== 'fixtures') walk(p);
      } else if (name.endsWith('.js') && !name.endsWith('.test.js')) files.push(p);
    }
  };
  walk(root);
  assert.ok(files.some((f) => f.endsWith('published.js')), 'published.js not found next to the tests');
  // coefficients, and (v0.3.0 review 4) the sets' authors, dates and accuracy wording:
  // the dashboard fills those from the served block
  const needles = ['-29.445', '5.722', '0.1968', '1.783144', '0.530684',
    '24 Nov 2026', '2026-11-24', 'better than 0.1%', '0.05%', '0.07%',
    // v0.5.0: Porkopolis' power-trend constants, printed values, date and data start
    '2.56983581e-17', '5.706917052', '8.5162e-17', '5.529186', '3.009181e-12', '6.310509', '1.092202e-11', '6.118487',
    '2.57e-17', '8.6e-17', '3.01e-12', '1.1e-11', '0.9613', '0.9672', '0.9644', '0.9718', '1.484', '1.665', '0.142', '0.062',
    '2026-12-08', '2026-12-05', '8 Dec 2026', '2010-05-22', '22 May 2010', '154.35',
    // the set v0.5.0 replaced must not come back anywhere
    '1.0117e-17', 'Santostasi'];
  for (const f of files) {
    if (f.endsWith(join('', 'published.js')) && dirname(f) === root) continue;
    const src = readFileSync(f, 'utf8');
    for (const n of needles) assert.ok(!src.includes(n), f + ' contains ' + n);
  }
});
