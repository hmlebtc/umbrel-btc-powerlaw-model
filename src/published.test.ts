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
  publishedModelBlock,
  publishedRefractionFit,
} from './published.js';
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

test('power law: Santostasi trend a = log10(1.0117e-17), n = 5.82, trend only, undated', () => {
  const p = PUBLISHED_POWER_LAW;
  assert.equal(p.n, 5.82);
  assert.equal(p.a, Math.log10(1.0117e-17));
  assert.equal(p.source, 'Giovanni Santostasi');
  assert.equal(p.asOf, null);
  assert.ok(p.note.length > 20);
  assert.deepEqual(Object.keys(p).sort(), ['a', 'asOf', 'n', 'note', 'source'], 'no bands or other fields');
  // the formula as quoted: 1.0117e-17 x t^5.82, t = days since 2009-01-03
  for (const d of ['2015-06-01', '2026-12-01', '2035-01-01']) {
    const t = tDays(d);
    assert.ok(rel(trendUsdAt(p.a, p.n, t), 1.0117e-17 * Math.pow(t, 5.82)) < 1e-12, d);
  }
  // sanity: the trend on 2026-12-01 (t = 6541) is ~$163k
  assert.ok(Math.abs(trendUsdAt(p.a, p.n, 6541) - 162967.39) < 0.01);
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
  assert.ok(PUBLISHED_POWER_LAW.note.includes('secondary sources'));
});

test('the sets are frozen; the API block is a plain copy with the documented keys', () => {
  assert.ok(Object.isFrozen(PUBLISHED_POWER_LAW) && Object.isFrozen(PUBLISHED_REFRACTION));
  assert.ok(Object.isFrozen(PUBLISHED_REFRACTION.gridOffsets));
  const b = publishedModelBlock();
  assert.deepEqual(Object.keys(b).sort(), ['powerLaw', 'refraction']);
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
  const needles = ['1.0117e-17', '5.82,', '-29.445', '5.722', '0.1968', '1.783144', '0.530684',
    'Santostasi', '24 Nov 2026', '2026-11-24', 'better than 0.1%', '0.05%', '0.07%'];
  for (const f of files) {
    if (f.endsWith(join('', 'published.js')) && dirname(f) === root) continue;
    const src = readFileSync(f, 'utf8');
    for (const n of needles) assert.ok(!src.includes(n), f + ' contains ' + n);
  }
});
