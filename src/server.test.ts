// Tests for server.ts (spec section 6 HTTP API). Uses a MOCK-backed AppContext
// on an ephemeral port; the network is never touched. server.ts imports Agent
// B's ./ui/dashboard.js + ./ui/favicon.js, so this suite compiles/runs only once
// those modules exist at integration time (envelope + route contract otherwise
// mirror the reference app's createApiServer(ctx) pattern).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { EventLog } from './events.js';
import { JobRunner, JobStats, ModelStore } from './jobs.js';
import { PriceStore } from './priceStore.js';
import { HeightStore } from './heightStore.js';
import { createApiServer, type AppContext } from './server.js';
import { defaultSettings, SettingsStore } from './settings.js';
import { createMockSources, SourceRegistry, type PriceSource } from './sources/types.js';
import { SpotAggregator } from './spot.js';
import { PUBLISHED_POWER_LAW, PUBLISHED_REFRACTION, PUBLISHED_TRENDS, publishedRefractionFit } from './published.js';
import { liveTrendTables, TREND_KEYS } from './trends.js';
import { linePriceAt, percentileOf } from './refraction.js';
import { t as tDaysOf, trendUsdAt } from './model.js';

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(pred: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out');
    await delay(15);
  }
}

interface Harness {
  ctx: AppContext;
  cleanup: () => void;
}

function buildCtx(sources?: PriceSource[]): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'bpl-server-'));
  const settings = new SettingsStore(dir, defaultSettings());
  const getSettings = () => settings.get();
  const registry = new SourceRegistry(sources ?? createMockSources());
  const priceStore = new PriceStore();
  const heightStore = new HeightStore();
  const modelStore = new ModelStore();
  const jobStats = new JobStats();
  const events = new EventLog();
  const spot = new SpotAggregator(registry, getSettings);
  const jobRunner = new JobRunner({ registry, priceStore, heightStore, spot, getSettings, modelStore, jobStats, events });
  const ctx: AppContext = {
    settings,
    priceStore,
    heightStore,
    modelStore,
    spot,
    jobRunner,
    registry,
    events,
    mock: true,
    startedAt: new Date().toISOString(),
    version: '0.1.0',
    gitSha: 'test-sha',
  };
  return { ctx, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

async function withServer<T>(ctx: AppContext, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = createApiServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function getJSON(baseUrl: string, path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(baseUrl + path);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}
async function putJSON(baseUrl: string, path: string, payload: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(baseUrl + path, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}

async function runRefit(ctx: AppContext): Promise<void> {
  ctx.jobRunner.start('refit');
  await waitFor(() => ctx.jobRunner.last() !== null && ctx.jobRunner.last()!.state !== 'running');
}

// ---------------------------------------------------------------------------
// Static + health.
// ---------------------------------------------------------------------------

test('GET /healthz -> 200 ok', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const res = await fetch(baseUrl + '/healthz');
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'ok');
    });
  } finally {
    cleanup();
  }
});

test('GET / -> 200 HTML and /favicon.svg -> image/svg+xml', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const page = await fetch(baseUrl + '/');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type') ?? '', /text\/html/);
      const fav = await fetch(baseUrl + '/favicon.svg');
      assert.equal(fav.status, 200);
      assert.match(fav.headers.get('content-type') ?? '', /image\/svg\+xml/);
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// /api/heights (v0.2.0) + the two new sources in /api/status.
// ---------------------------------------------------------------------------

test('GET /api/heights: 404 envelope until a height is stored, then the dense payload', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const empty = await getJSON(baseUrl, '/api/heights');
      assert.equal(empty.status, 404);
      assert.equal(empty.body.ok, false);
      assert.equal(typeof empty.body.error, 'string');

      await runRefit(ctx);
      const { status, body } = await getJSON(baseUrl, '/api/heights');
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.deepEqual(Object.keys(body.data).sort(), ['count', 'end', 'heights', 'start', 'tip']);
      const d = body.data;
      assert.equal(d.start, '2009-01-03');
      assert.equal(d.count, d.heights.length);
      assert.equal(d.heights[0], 0);
      // Index i is start + i days: the last entry is `end`, and heights never decrease.
      const days = (Date.parse(d.end + 'T00:00:00Z') - Date.parse(d.start + 'T00:00:00Z')) / 86_400_000;
      assert.equal(d.count, days + 1);
      for (let i = 1; i < d.heights.length; i++) assert.ok(d.heights[i] >= d.heights[i - 1]);
      assert.ok(d.tip && d.tip.height >= d.heights[d.heights.length - 1] && typeof d.tip.at === 'string');
      assert.equal(d.heights[d.heights.length - 1], ctx.heightStore.series().at(-1)!.h);
    });
  } finally {
    cleanup();
  }
});

test('/api/model + /api/status: refraction blocks appear after a refit; existing keys untouched', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      // Before any fit: neither block, and the legacy status keys are all present.
      const before = (await getJSON(baseUrl, '/api/status')).body.data;
      assert.equal('refraction' in before, false);

      await runRefit(ctx);
      const model = (await getJSON(baseUrl, '/api/model')).body.data;
      const r = model.refraction;
      for (const k of ['b0', 'b1', 'c', 'alpha', 'gridPcts', 'gridOffsets', 'points', 'dataStart', 'dataEnd', 'lastHeight', 'priceSeries']) {
        assert.ok(k in r, `model.refraction.${k} missing`);
      }
      assert.equal(r.priceSeries, 'coinmetrics');
      assert.equal(model.history[0].refractionB1, r.b1);
      assert.equal(model.history[0].refractionC, r.c);
      for (const k of ['a', 'n', 'r2', 'sigma', 'bandMode', 'bandOffsets', 'sample', 'projection', 'falsifiability', 'milestones', 'history']) {
        assert.ok(k in model, `existing /api/model key ${k} lost`);
      }

      const status = (await getJSON(baseUrl, '/api/status')).body.data;
      const st = status.refraction;
      assert.deepEqual(
        Object.keys(st).sort(),
        // v0.4.0 adds recordLow / recordLowNow / stress / stressNow (additive)
        ['anchorNow', 'b1', 'c', 'dataEnd', 'deviationPct', 'fairValueNow', 'floorNow', 'heightIsLive', 'heightNow', 'lastClose', 'percentile', 'points', 'priceSeries', 'recordLow', 'recordLowNow', 'staleDays', 'stress', 'stressNow', 'topNow'],
      );
      assert.equal(st.b1, r.b1);
      assert.ok(st.floorNow < st.anchorNow && st.anchorNow < st.fairValueNow && st.fairValueNow < st.topNow);
      assert.equal(typeof st.percentile, 'number');
      assert.deepEqual(Object.keys(st.lastClose).sort(), ['date', 'fairValue', 'height', 'percentile', 'usd']);
      assert.equal(st.lastClose.date, r.dataEnd);
      assert.ok(st.lastClose.percentile > 0 && st.lastClose.percentile < 100 && st.lastClose.fairValue > 0);
      assert.equal(typeof st.deviationPct, 'number');
      // The mock tip was just observed, so the height is live and equals it.
      assert.equal(st.heightIsLive, true);
      assert.equal(st.heightNow, ctx.heightStore.tip()!.height);
      for (const k of ['fairValueNow', 'deviationPct', 'currentQuantile', 'model', 'spot', 'sources']) assert.ok(k in status);

      // A tip older than 3 h is not live: the height is projected from the last stored day.
      ctx.heightStore.setTip(1, Date.now() - 4 * 3_600_000);
      const stale = (await getJSON(baseUrl, '/api/status')).body.data.refraction;
      assert.equal(stale.heightIsLive, false);
      const last = ctx.heightStore.series().at(-1)!;
      assert.ok(stale.heightNow >= last.h);
    });
  } finally {
    cleanup();
  }
});

test('PUT /api/settings {model}: switches the displayed model without starting a refit; bad value is a 400', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const ok = await putJSON(baseUrl, '/api/settings', { model: 'refraction' });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data.model, 'refraction');
      assert.equal(ctx.jobRunner.current(), null);
      assert.equal(ctx.jobRunner.last(), null);
      const bad = await putJSON(baseUrl, '/api/settings', { model: 'eqm' });
      assert.equal(bad.status, 400);
      assert.ok(bad.body.errors.some((e: string) => e.includes('model')));
      assert.equal(ctx.settings.get().model, 'refraction');
    });
  } finally {
    cleanup();
  }
});

test('GET /api/status: lists coinmetrics and blockstream with the height kind', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const { body } = await getJSON(baseUrl, '/api/status');
      const rows = body.data.sources as Array<{ name: string; kinds: string[]; enabled: boolean }>;
      for (const name of ['coinmetrics', 'blockstream']) {
        const row = rows.find((r) => r.name === name);
        assert.ok(row, `${name} missing from /api/status sources`);
        assert.ok(row!.kinds.includes('height'));
        assert.equal(row!.enabled, true);
      }
      assert.deepEqual(
        rows.map((r) => r.name).sort(),
        ['binance', 'bitstamp', 'blockchainInfo', 'blockstream', 'coinbase', 'coingecko', 'coinmetrics', 'kraken', 'mempoolSpace'],
      );
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// /api/status envelope + fields (before and after a fit).
// ---------------------------------------------------------------------------

test('GET /api/status: section-6 envelope with the documented keys', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await getJSON(baseUrl, '/api/status');
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      for (const key of [
        'version',
        'gitSha',
        'startedAt',
        'initialSyncDone',
        'spot',
        'model',
        'fairValueNow',
        'deviationPct',
        'currentQuantile',
        'nextRefitAt',
        'refitIntervalHours',
        'lastDailyAppendAt',
        'sources',
      ]) {
        assert.ok(key in body.data, `missing status key ${key}`);
      }
      // Before any fit.
      assert.equal(body.data.initialSyncDone, false);
      assert.equal(body.data.model, null);
      assert.ok(Array.isArray(body.data.sources) && body.data.sources.length === 9);
    });
  } finally {
    cleanup();
  }
});

test('GET /api/status + /api/model: populated after a refit', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await runRefit(ctx);
    await withServer(ctx, async (baseUrl) => {
      const status = await getJSON(baseUrl, '/api/status');
      assert.equal(status.body.data.initialSyncDone, true);
      assert.ok(status.body.data.model);
      assert.ok(status.body.data.model.n >= 5.3 && status.body.data.model.n <= 6.1);
      assert.ok(status.body.data.spot && status.body.data.spot.quorum >= 2);
      assert.equal(typeof status.body.data.fairValueNow, 'number');

      const model = await getJSON(baseUrl, '/api/model');
      assert.equal(model.status, 200);
      assert.equal(model.body.data.epochDate, '2009-01-03');
      assert.ok('bandOffsets' in model.body.data);
      assert.ok('falsifiability' in model.body.data);
      assert.equal(model.body.data.milestones.crossings.length, 3);
      // A fresh v0.1.7 fit serves all thirteen band keys (the v0.1.2 eleven plus
      // the 0.01%/99.99% envelope pair), non-decreasing in p-order.
      const bo = model.body.data.bandOffsets;
      const inPOrder = [
        bo.p0001, bo.p005, bo.p025, bo.p10, bo.p165, bo.p25, bo.p50, bo.p75, bo.p835, bo.p90,
        bo.p975, bo.p995, bo.p9999,
      ];
      for (const v of inPOrder) assert.equal(typeof v, 'number');
      for (let i = 1; i < inPOrder.length; i++) assert.ok(inPOrder[i] >= inPOrder[i - 1]);
    });
  } finally {
    cleanup();
  }
});

test('GET /api/model: 404-style {ok:false} before the first fit', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await getJSON(baseUrl, '/api/model');
      assert.equal(status, 404);
      assert.equal(body.ok, false);
    });
  } finally {
    cleanup();
  }
});

test('GET /api/model: serves a pre-v0.1.1 4-key bandOffsets record as-is (backward-compat)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bpl-legacy-model-'));
  try {
    // A model.json written before the v0.1.1 band fan: bandOffsets carries only
    // the original four keys. ModelStore.load must not crash on the missing keys,
    // and /api/model must serve the record unchanged (no refit has happened yet).
    const legacyOffsets = { p025: -0.5, p165: -0.2, p835: 0.2, p975: 0.5 };
    const legacy = {
      current: {
        fittedAt: '2026-01-01T00:00:00.000Z',
        a: -16.8,
        n: 5.7,
        A: Math.pow(10, -16.8),
        r2: 0.95,
        sigma: 0.28,
        points: 5800,
        dataStart: '2010-07-18',
        dataEnd: '2025-12-31',
        bandMode: 'fullSample',
        bandOffsets: legacyOffsets,
        includesProvisionalSpot: false,
        durationMs: 1234,
      },
      history: [],
    };
    writeFileSync(join(dir, 'model.json'), JSON.stringify(legacy));

    const settings = new SettingsStore(dir, defaultSettings());
    const getSettings = () => settings.get();
    const registry = new SourceRegistry(createMockSources());
    const priceStore = new PriceStore();
    const modelStore = new ModelStore(dir); // loads the legacy record from disk
    const jobStats = new JobStats();
    const events = new EventLog();
    const spot = new SpotAggregator(registry, getSettings);
    const jobRunner = new JobRunner({ registry, priceStore, spot, getSettings, modelStore, jobStats, events });
    const ctx: AppContext = {
      settings,
      priceStore,
      heightStore: new HeightStore(),
      modelStore,
      spot,
      jobRunner,
      registry,
      events,
      mock: true,
      startedAt: new Date().toISOString(),
      version: '0.1.1',
      gitSha: 'test-sha',
    };

    // Loaded without throwing, keeping the four legacy keys verbatim.
    assert.deepEqual(modelStore.current()!.bandOffsets, legacyOffsets);

    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await getJSON(baseUrl, '/api/model');
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.deepEqual(body.data.bandOffsets, legacyOffsets);
      // Missing new keys are simply absent (those lines aren't drawn until a
      // refit) — the v0.1.1, v0.1.2 and v0.1.7 additions alike.
      for (const k of ['p0001', 'p005', 'p10', 'p25', 'p50', 'p75', 'p90', 'p995', 'p9999']) {
        assert.ok(!(k in body.data.bandOffsets), `unexpected ${k} served for a legacy record`);
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /api/model: serves a pre-v0.1.2 8-key bandOffsets record as-is (backward-compat)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bpl-legacy8-model-'));
  try {
    // A model.json written by v0.1.1: bandOffsets carries the eight-key band fan
    // but not the v0.1.2 p10/p50/p90 additions. ModelStore.load must not crash,
    // and /api/model must serve the record unchanged (no refit has happened yet)
    // so the UI renders p10/p50/p90 chips disabled until the next model update.
    const legacyOffsets = {
      p005: -0.72,
      p025: -0.5,
      p165: -0.2,
      p25: -0.12,
      p75: 0.12,
      p835: 0.2,
      p975: 0.5,
      p995: 0.72,
    };
    const legacy = {
      current: {
        fittedAt: '2026-04-01T00:00:00.000Z',
        a: -16.8,
        n: 5.7,
        A: Math.pow(10, -16.8),
        r2: 0.95,
        sigma: 0.28,
        points: 5850,
        dataStart: '2010-07-18',
        dataEnd: '2026-03-31',
        bandMode: 'pointInTime',
        bandOffsets: legacyOffsets,
        includesProvisionalSpot: false,
        durationMs: 1234,
      },
      history: [],
    };
    writeFileSync(join(dir, 'model.json'), JSON.stringify(legacy));

    const settings = new SettingsStore(dir, defaultSettings());
    const getSettings = () => settings.get();
    const registry = new SourceRegistry(createMockSources());
    const priceStore = new PriceStore();
    const modelStore = new ModelStore(dir); // loads the legacy record from disk
    const jobStats = new JobStats();
    const events = new EventLog();
    const spot = new SpotAggregator(registry, getSettings);
    const jobRunner = new JobRunner({ registry, priceStore, spot, getSettings, modelStore, jobStats, events });
    const ctx: AppContext = {
      settings,
      priceStore,
      heightStore: new HeightStore(),
      modelStore,
      spot,
      jobRunner,
      registry,
      events,
      mock: true,
      startedAt: new Date().toISOString(),
      version: '0.1.2',
      gitSha: 'test-sha',
    };

    // Loaded without throwing, keeping the eight v0.1.1 keys verbatim.
    assert.deepEqual(modelStore.current()!.bandOffsets, legacyOffsets);

    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await getJSON(baseUrl, '/api/model');
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.deepEqual(body.data.bandOffsets, legacyOffsets);
      // The three v0.1.2 additions and the v0.1.7 envelope pair are absent until
      // the next refit.
      for (const k of ['p10', 'p50', 'p90', 'p0001', 'p9999']) {
        assert.ok(!(k in body.data.bandOffsets), `unexpected ${k} served for a v0.1.1 record`);
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// v0.1.6 quantile-regression mode (spec 15.2): the ladder crosses the API and
// drives the quantile readout; records without one keep the old paths.
// ---------------------------------------------------------------------------

const LADDER_KEYS = [
  'p0001', 'p005', 'p025', 'p10', 'p165', 'p25', 'p50', 'p75', 'p835', 'p90', 'p975', 'p995', 'p9999',
];

test('bandMode=quantileRegression: /api/model carries the 13-line ladder, quantile stays sane', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      // Switch modes through the real HTTP surface, then refit.
      const put = await putJSON(baseUrl, '/api/settings', { bandMode: 'quantileRegression' });
      assert.equal(put.status, 200);
      assert.equal(ctx.settings.get().bandMode, 'quantileRegression');
      await runRefit(ctx);

      const { status, body } = await getJSON(baseUrl, '/api/model');
      assert.equal(status, 200);
      assert.equal(body.data.bandMode, 'quantileRegression');

      // Thirteen separately-sloped lines, keyed like bandOffsets.
      const lines = body.data.bandLines;
      assert.ok(lines, 'quantileRegression model must serve bandLines');
      assert.deepEqual(Object.keys(lines), LADDER_KEYS);
      for (const key of LADDER_KEYS) {
        assert.equal(typeof lines[key].a, 'number');
        assert.equal(typeof lines[key].n, 'number');
      }
      // Non-parallel: the upper line is flatter than the trend, the lower steeper.
      assert.ok(lines.p975.n < body.data.n);
      assert.ok(lines.p025.n > body.data.n);

      // The documented fallback survives: offsets are still served in full.
      for (const key of LADDER_KEYS) assert.equal(typeof body.data.bandOffsets[key], 'number');

      // currentQuantile now comes from the ladder — clamped to the ladder's own
      // outer levels, widened to [0.01, 99.99] by the v0.1.7 envelope pair.
      const status2 = await getJSON(baseUrl, '/api/status');
      const q = status2.body.data.currentQuantile;
      assert.equal(typeof q, 'number');
      assert.ok(q >= 0.01 && q <= 99.99, `currentQuantile=${q}`);
    });
  } finally {
    cleanup();
  }
});

test('GET /api/model: a record without bandLines is served as-is (legacy + stale QR)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bpl-nolines-model-'));
  try {
    // Two records that carry NO ladder: a v0.1.5 pointInTime fit, and a record
    // whose bandMode says quantileRegression but predates / lost its bandLines
    // (hand-edited model.json). Neither may crash, and neither may grow a
    // bandLines key on the way out.
    const offsets = {
      p005: -0.72, p025: -0.5, p10: -0.35, p165: -0.2, p25: -0.12, p50: 0,
      p75: 0.12, p835: 0.2, p90: 0.29, p975: 0.5, p995: 0.72,
    };
    for (const bandMode of ['pointInTime', 'quantileRegression']) {
      writeFileSync(
        join(dir, 'model.json'),
        JSON.stringify({
          current: {
            fittedAt: '2026-06-01T00:00:00.000Z',
            a: -16.8,
            n: 5.7,
            A: Math.pow(10, -16.8),
            r2: 0.95,
            sigma: 0.28,
            points: 5900,
            dataStart: '2010-07-18',
            dataEnd: '2026-05-31',
            bandMode,
            bandOffsets: offsets,
            includesProvisionalSpot: false,
            durationMs: 1234,
          },
          history: [],
        }),
      );

      const settings = new SettingsStore(dir, defaultSettings());
      const getSettings = () => settings.get();
      const registry = new SourceRegistry(createMockSources());
      const priceStore = new PriceStore();
      const modelStore = new ModelStore(dir); // loads the ladder-less record
      const jobStats = new JobStats();
      const events = new EventLog();
      const spot = new SpotAggregator(registry, getSettings);
      const jobRunner = new JobRunner({ registry, priceStore, spot, getSettings, modelStore, jobStats, events });
      const ctx: AppContext = {
        settings,
        priceStore,
        heightStore: new HeightStore(),
        modelStore,
        spot,
        jobRunner,
        registry,
        events,
        mock: true,
        startedAt: new Date().toISOString(),
        version: '0.1.6',
        gitSha: 'test-sha',
      };
      assert.equal(modelStore.current()!.bandLines, undefined);

      await withServer(ctx, async (baseUrl) => {
        const { status, body } = await getJSON(baseUrl, '/api/model');
        assert.equal(status, 200, bandMode);
        assert.equal(body.ok, true);
        assert.equal(body.data.bandMode, bandMode);
        assert.ok(!('bandLines' in body.data), `unexpected bandLines for a ${bandMode} record`);
        assert.deepEqual(body.data.bandOffsets, offsets);
        // The status readout falls back to the residual path without throwing.
        const st = await getJSON(baseUrl, '/api/status');
        assert.equal(st.status, 200);
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// /api/prices.
// ---------------------------------------------------------------------------

test('GET /api/prices: shape + provisional-today flag after a refit', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await runRefit(ctx);
    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await getJSON(baseUrl, '/api/prices?maxPoints=500');
      assert.equal(status, 200);
      const data = body.data;
      assert.ok(Array.isArray(data.points));
      assert.equal(data.decimated, true); // >500 fixture points
      assert.ok(data.points.length <= 500);
      const point = data.points[0];
      assert.equal(point.length, 3); // [date, usd, flag]
      // The last point is the provisional spot (flag 1).
      const lastPoint = data.points[data.points.length - 1];
      assert.equal(lastPoint[2], 1);
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// /api/settings PUT validation.
// ---------------------------------------------------------------------------

test('PUT /api/settings: rejects out-of-range with errors[]', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await putJSON(baseUrl, '/api/settings', { refitIntervalHours: 999 });
      assert.equal(status, 400);
      assert.equal(body.ok, false);
      assert.ok(Array.isArray(body.errors) && body.errors.length > 0);
    });
  } finally {
    cleanup();
  }
});

test('PUT /api/settings: a valid patch is applied', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await putJSON(baseUrl, '/api/settings', { bandMode: 'fullSample' });
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      assert.equal(ctx.settings.get().bandMode, 'fullSample');
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// /api/settings holdings (spec section 13.2) — round-trip + 400 on invalid,
// through the real HTTP router (not just SettingsStore).
// ---------------------------------------------------------------------------

test('PUT /api/settings: holdings round-trips (enable, globalBtc, perYear)', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const holdings = { enabled: true, globalBtc: 1.5, perYear: { '2025': 0.25, '2030': 3 } };
      const { status, body } = await putJSON(baseUrl, '/api/settings', { holdings });
      assert.equal(status, 200);
      assert.equal(body.ok, true);
      // The response echoes the persisted settings, holdings included.
      assert.deepEqual(body.data.holdings, holdings);
      assert.deepEqual(ctx.settings.get().holdings, holdings);

      // GET reflects it too.
      const got = await getJSON(baseUrl, '/api/settings');
      assert.deepEqual(got.body.data.holdings, holdings);

      // A follow-up PUT REPLACES perYear wholesale (spec 13.2), not a union.
      const replaced = await putJSON(baseUrl, '/api/settings', { holdings: { perYear: { '2040': 7 } } });
      assert.equal(replaced.status, 200);
      assert.deepEqual(ctx.settings.get().holdings.perYear, { '2040': 7 });
      assert.equal(ctx.settings.get().holdings.enabled, true); // sibling survives
    });
  } finally {
    cleanup();
  }
});

test('PUT /api/settings: invalid holdings is rejected 400 with errors[]', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      for (const holdings of [
        { globalBtc: -1 }, // negative
        { globalBtc: 21_000_001 }, // above the 21M supply
        { perYear: { '1999': 1 } }, // year key out of 2009..2060
        { perYear: { '2025': -2 } }, // negative per-year amount
        { perYear: 'nope' }, // non-object perYear
      ]) {
        const { status, body } = await putJSON(baseUrl, '/api/settings', { holdings });
        assert.equal(status, 400, JSON.stringify(holdings));
        assert.equal(body.ok, false);
        assert.ok(Array.isArray(body.errors) && body.errors.length > 0);
      }
      // A rejected PUT leaves holdings at its default.
      assert.deepEqual(ctx.settings.get().holdings, { enabled: false, globalBtc: 0, perYear: {} });
    });
  } finally {
    cleanup();
  }
});

test('server boots against a legacy settings.json without holdings (backward-compat)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bpl-legacy-settings-'));
  try {
    // Persist a pre-v0.1.3 settings.json (no holdings key), then let the store
    // load it from disk — the deep-merge-onto-defaults path supplies holdings.
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        refitIntervalHours: 12,
        spotPollMinutes: 5,
        projectionEndYear: 2045,
        bandMode: 'pointInTime',
        sourceMode: 'auto',
        enabledSources: defaultSettings().enabledSources,
      }),
      'utf8',
    );
    const settings = new SettingsStore(dir); // loads from disk (no `initial`)
    const getSettings = () => settings.get();
    const registry = new SourceRegistry(createMockSources());
    const priceStore = new PriceStore();
    const modelStore = new ModelStore();
    const jobStats = new JobStats();
    const events = new EventLog();
    const spot = new SpotAggregator(registry, getSettings);
    const jobRunner = new JobRunner({ registry, priceStore, spot, getSettings, modelStore, jobStats, events });
    const ctx: AppContext = {
      settings,
      priceStore,
      heightStore: new HeightStore(),
      modelStore,
      spot,
      jobRunner,
      registry,
      events,
      mock: true,
      startedAt: new Date().toISOString(),
      version: '0.1.3',
      gitSha: 'test-sha',
    };

    assert.deepEqual(settings.get().holdings, { enabled: false, globalBtc: 0, perYear: {} });

    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await getJSON(baseUrl, '/api/settings');
      assert.equal(status, 200);
      assert.deepEqual(body.data.holdings, { enabled: false, globalBtc: 0, perYear: {} });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// /api/refit single-flight: deterministic 202 then 409 via a gated source.
// ---------------------------------------------------------------------------

function gatedSources(gate: Promise<void>, onEnter: () => void): PriceSource[] {
  return createMockSources().map((s) => {
    if (s.name === 'blockchainInfo' && s.fetchDailyHistory) {
      const orig = s.fetchDailyHistory.bind(s);
      let tripped = false;
      return {
        ...s,
        fetchDailyHistory: async (from?: string) => {
          if (!tripped) {
            tripped = true;
            onEnter();
            await gate;
          }
          return orig(from);
        },
      };
    }
    return s;
  });
}

test('POST /api/refit: 202 with jobId, then 409 while it runs', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let entered!: () => void;
  const enteredP = new Promise<void>((r) => {
    entered = r;
  });
  const { ctx, cleanup } = buildCtx(gatedSources(gate, () => entered()));
  try {
    await withServer(ctx, async (baseUrl) => {
      const first = await fetch(baseUrl + '/api/refit', { method: 'POST' });
      assert.equal(first.status, 202);
      const firstBody = (await first.json()) as any;
      assert.equal(firstBody.ok, true);
      assert.equal(typeof firstBody.data.jobId, 'string');

      // The job is parked in fetch-history on the gate: provably in-flight.
      await enteredP;
      const second = await fetch(baseUrl + '/api/refit', { method: 'POST' });
      assert.equal(second.status, 409);
      const secondBody = (await second.json()) as any;
      assert.equal(secondBody.ok, false);

      release();
      await waitFor(() => ctx.jobRunner.last() !== null && ctx.jobRunner.last()!.state !== 'running');
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// /api/job + /api/events.
// ---------------------------------------------------------------------------

test('GET /api/job: {current,last} shape', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const { status, body } = await getJSON(baseUrl, '/api/job');
      assert.equal(status, 200);
      assert.ok('current' in body.data && 'last' in body.data);
    });
  } finally {
    cleanup();
  }
});

test('GET /api/events: array, honours limit', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    ctx.events.add('a', 'one');
    ctx.events.add('b', 'two');
    ctx.events.add('c', 'three');
    await withServer(ctx, async (baseUrl) => {
      const { body } = await getJSON(baseUrl, '/api/events?limit=2');
      assert.ok(Array.isArray(body.data));
      assert.equal(body.data.length, 2);
      assert.equal(body.data[0].msg, 'three'); // newest first
    });
  } finally {
    cleanup();
  }
});

test('PUT /api/settings: a model-only change is quiet; other changes (alone or with model) and no-ops log as before', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const count = () => ctx.events.list().filter((e) => e.msg === 'settings updated via API').length;
      assert.equal(count(), 0);
      await putJSON(baseUrl, '/api/settings', { model: 'refraction' });
      assert.equal(count(), 0, 'model-only change must not log');
      await putJSON(baseUrl, '/api/settings', { model: 'powerLaw' });
      assert.equal(count(), 0);
      await putJSON(baseUrl, '/api/settings', { refitIntervalHours: 24 });
      assert.equal(count(), 1);
      await putJSON(baseUrl, '/api/settings', { model: 'refraction', spotPollMinutes: 7 });
      assert.equal(count(), 2, 'model together with another change logs');
      await putJSON(baseUrl, '/api/settings', { refitIntervalHours: 24 }); // no effective change, as in v0.1.8
      assert.equal(count(), 3);
      await putJSON(baseUrl, '/api/settings', { model: 'refraction' }); // model unchanged too: a no-op
      assert.equal(count(), 4);
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// v0.3.0: the published blocks and the fitSource setting.
// ---------------------------------------------------------------------------

test('/api/model.published: the static published sets; existing keys untouched', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await runRefit(ctx);
    await withServer(ctx, async (baseUrl) => {
      const model = (await getJSON(baseUrl, '/api/model')).body.data;
      for (const k of ['a', 'n', 'r2', 'sigma', 'bandMode', 'bandOffsets', 'sample', 'projection', 'falsifiability', 'milestones', 'history', 'refraction']) {
        assert.ok(k in model, `existing /api/model key ${k} lost`);
      }
      const pub = model.published;
      // v0.5.0 adds the trends set (additive)
      assert.deepEqual(Object.keys(pub).sort(), ['powerLaw', 'refraction', 'trends']);
      assert.deepEqual(Object.keys(pub.powerLaw).sort(), ['a', 'asOf', 'n', 'note', 'source', 'tOffset']);
      assert.deepEqual(pub.powerLaw, { ...PUBLISHED_POWER_LAW });
      assert.deepEqual(Object.keys(pub.refraction).sort(), [
        'alpha', 'asOf', 'b0', 'b1', 'c', 'dataEnd', 'dataStart', 'gridOffsets', 'gridPcts', 'note', 'points', 'source',
      ]);
      assert.deepEqual(pub.refraction, JSON.parse(JSON.stringify(PUBLISHED_REFRACTION)));
      assert.equal(pub.refraction.asOf, '2026-11-24');
      assert.equal(pub.powerLaw.asOf, '2026-12-08');
      assert.equal(pub.powerLaw.source, 'Porkopolis Economics');
      // the live numbers are not the published ones (nothing was overwritten)
      assert.notEqual(model.n, pub.powerLaw.n);
      assert.notEqual(model.refraction.b1, pub.refraction.b1);
    });
  } finally {
    cleanup();
  }
});

test('/api/status.published: power law always; Refraction only once a height is known; null-safe without spot', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      // Before any fit: no heights, no spot.
      const before = (await getJSON(baseUrl, '/api/status')).body.data;
      assert.deepEqual(Object.keys(before.published), ['powerLaw']);
      assert.deepEqual(Object.keys(before.published.powerLaw).sort(), ['deviationPct', 'fairValueNow']);
      const today = new Date().toISOString().slice(0, 10);
      // (v0.5.0) the published set counts 2009-01-03 as day 1
      const fair = trendUsdAt(PUBLISHED_POWER_LAW.a, PUBLISHED_POWER_LAW.n, tDaysOf(today) + PUBLISHED_POWER_LAW.tOffset);
      assert.equal(before.published.powerLaw.fairValueNow, fair);
      if (before.spot === null) assert.equal(before.published.powerLaw.deviationPct, null);

      await runRefit(ctx);
      const st = (await getJSON(baseUrl, '/api/status')).body.data;
      // (v0.5.0) the published trends join once the live fit supplies its anchor
      assert.deepEqual(Object.keys(st.published).sort(), ['powerLaw', 'refraction', 'trends']);
      const pr = st.published.refraction;
      assert.deepEqual(Object.keys(pr).sort(), ['anchorNow', 'deviationPct', 'fairValueNow', 'floorNow', 'heightIsLive', 'heightNow', 'percentile', 'topNow']);
      // the same height rule as the live block
      assert.equal(pr.heightNow, st.refraction.heightNow);
      assert.equal(pr.heightIsLive, st.refraction.heightIsLive);
      const fit = publishedRefractionFit();
      assert.equal(pr.fairValueNow, linePriceAt(fit, 50, pr.heightNow));
      assert.equal(pr.floorNow, linePriceAt(fit, 0.1, pr.heightNow));
      assert.equal(pr.anchorNow, linePriceAt(fit, 5, pr.heightNow));
      assert.equal(pr.topNow, linePriceAt(fit, 99.9, pr.heightNow));
      assert.ok(pr.floorNow < pr.anchorNow && pr.anchorNow < pr.fairValueNow && pr.fairValueNow < pr.topNow);
      const spot = st.spot.usd as number;
      assert.equal(pr.percentile, percentileOf(fit, pr.heightNow, spot), 'grid percentile');
      assert.ok(Math.abs(pr.deviationPct - ((spot - pr.fairValueNow) / pr.fairValueNow) * 100) < 1e-9);
      assert.ok(Math.abs(st.published.powerLaw.deviationPct - ((spot - fair) / fair) * 100) < 1e-9);
      // the live blocks are untouched by the published one
      assert.notEqual(st.refraction.fairValueNow, pr.fairValueNow);
      assert.equal(st.fairValueNow, trendUsdAt(st.model.a, st.model.n, tDaysOf(today)));
    });
  } finally {
    cleanup();
  }
});

test('PUT /api/settings {fitSource}: no refit, bad value is a 400; fitSource/model-only changes are quiet', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const count = () => ctx.events.list().filter((e) => e.msg === 'settings updated via API').length;
      const ok = await putJSON(baseUrl, '/api/settings', { fitSource: 'published' });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data.fitSource, 'published');
      assert.equal(ctx.jobRunner.current(), null);
      assert.equal(ctx.jobRunner.last(), null, 'a values switch must not start a refit');
      assert.equal(count(), 0, 'fitSource-only change must not log');
      await putJSON(baseUrl, '/api/settings', { fitSource: 'live', model: 'refraction' });
      assert.equal(count(), 0, 'fitSource + model together is still only a view change');
      await putJSON(baseUrl, '/api/settings', { fitSource: 'published', refitIntervalHours: 6 });
      assert.equal(count(), 1, 'together with a real change it logs');
      await putJSON(baseUrl, '/api/settings', { fitSource: 'published' });
      assert.equal(count(), 2, 'a no-op logs as before');
      const bad = await putJSON(baseUrl, '/api/settings', { fitSource: 'frozen' });
      assert.equal(bad.status, 400);
      assert.ok(bad.body.errors.some((e: string) => e.includes('fitSource')));
      assert.equal(ctx.settings.get().fitSource, 'published');
      assert.equal(ctx.jobRunner.last(), null);
    });
  } finally {
    cleanup();
  }
});

test('v0.4.0: /api/model.refraction and /api/status.refraction carry the record-low and stress lines (additive)', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      await runRefit(ctx);
      const model = (await getJSON(baseUrl, '/api/model')).body.data;
      const r = model.refraction;
      assert.deepEqual(Object.keys(r.recordLow).sort(), ['date', 'offset', 'usd']);
      assert.deepEqual(Object.keys(r.stress).sort(), [
        'checkpointDate', 'checkpoints', 'horizonDays', 'margin', 'minShortfall', 'minTrainingDays', 'offset', 'spacingDays', 'worstDate', 'worstUsd',
      ]);
      // the published block gets no such fields (they are this app's own lines)
      assert.equal('recordLow' in model.published.refraction, false);
      assert.equal('stress' in model.published.refraction, false);
      const status = (await getJSON(baseUrl, '/api/status')).body.data;
      const st = status.refraction;
      assert.equal(typeof st.recordLowNow, 'number');
      assert.equal(typeof st.stressNow, 'number');
      assert.ok(st.stressNow < st.floorNow && st.recordLowNow < st.floorNow);
      assert.deepEqual(st.recordLow, r.recordLow);
      assert.deepEqual(st.stress, r.stress);
      // floorNow and the new lines share one height: their log gap is the offset gap
      assert.ok(Math.abs(Math.log10(st.stressNow / st.floorNow) - r.stress.margin) < 1e-9);
      if (status.published && status.published.refraction) {
        assert.equal('recordLowNow' in status.published.refraction, false);
        assert.equal('stressNow' in status.published.refraction, false);
      }
    });
  } finally {
    cleanup();
  }
});

// ---------------------------------------------------------------------------
// v0.5.0: power trends on /api/model and /api/status (additive).
// ---------------------------------------------------------------------------

test('v0.5.0: /api/model.trends and /api/status.trends appear after a refit; published trends anchored on them', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const before = (await getJSON(baseUrl, '/api/status')).body.data;
      assert.equal('trends' in before, false);
      await runRefit(ctx);
      const rec = ctx.modelStore.current()!;
      assert.ok(rec.trends, 'the refit stored a trends block');
      assert.equal(rec.trends!.priceSeries, rec.refraction!.priceSeries, 'same sample as the Refraction fit');
      assert.equal(rec.trends!.anchor.count, rec.refraction!.points);
      assert.equal(rec.trends!.anchor.last.date, rec.refraction!.dataEnd);
      const model = (await getJSON(baseUrl, '/api/model')).body.data;
      const t = model.trends;
      assert.deepEqual(Object.keys(t).sort(), ['anchor', 'conventions', 'dieboldMariano', 'fitMs', 'fits', 'priceSeries', 'tables']);
      assert.deepEqual(Object.keys(t.fits).sort(), ['marketCapBlocktime', 'marketCapCalendar', 'priceBlocktime', 'priceCalendar']);
      assert.deepEqual(Object.keys(t.fits.priceCalendar).sort(), ['A', 'B', 'bias', 'dataEnd', 'dataStart', 'lnA', 'n', 'r2', 'rmse']);
      assert.deepEqual(Object.keys(t.dieboldMariano).sort(), ['marketCap', 'price']);
      assert.deepEqual(t.tables, JSON.parse(JSON.stringify(liveTrendTables(rec.trends!))));
      assert.equal(t.tables.statistics.length, 8);
      assert.equal(t.tables.projections.rows.length, 6);
      assert.equal(t.tables.projections.columns.length, 9);
      // the published set is anchored on the live dates and heights, with his printed statistics
      const pt = model.published.trends;
      assert.equal(pt.source, 'Porkopolis Economics');
      assert.equal(pt.tables.statistics[0].lastDate, t.anchor.last.date);
      assert.equal(pt.tables.statistics[1].r2, PUBLISHED_TRENDS.printed.priceCalendar.r2);
      assert.equal(pt.tables.statistics[1].bias, null);
      // no NaN / Infinity anywhere in the payloads
      const raw = await (await fetch(baseUrl + '/api/model')).text();
      assert.ok(!/NaN|Infinity/.test(raw));

      const st = (await getJSON(baseUrl, '/api/status')).body.data;
      const today = new Date().toISOString().slice(0, 10);
      assert.deepEqual(Object.keys(st.trends).sort(), ['data', 'date', 'heightNow', 'multiples', 'values']);
      assert.equal(st.trends.date, today);
      assert.deepEqual(Object.keys(st.trends.values).sort(), TREND_KEYS.slice().sort());
      assert.equal(st.trends.data.date, t.anchor.last.date);
      assert.equal(st.trends.data.close, t.anchor.last.usd);
      assert.ok(st.trends.values.priceCalendar > 0 && st.trends.multiples.price > 0);
      assert.equal(st.trends.heightNow, t.anchor.last.h + 144 * Math.round((Date.parse(today) - Date.parse(t.anchor.last.date)) / 86400000));
      assert.deepEqual(Object.keys(st.published.trends).sort(), ['data', 'date', 'heightNow', 'multiples', 'values']);
      assert.equal(st.published.trends.heightNow, st.trends.heightNow, 'same height rule');
      assert.notEqual(st.published.trends.values.priceCalendar, st.trends.values.priceCalendar);
    });
  } finally {
    cleanup();
  }
});

test('v0.5.0: an old record (no trends) and a damaged trends block are served without one; nothing breaks', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      await runRefit(ctx);
      const cur = ctx.modelStore.current()!;
      const { trends: _t, ...old } = cur;
      ctx.modelStore.record({ ...old });
      let model = (await getJSON(baseUrl, '/api/model')).body.data;
      assert.equal('trends' in model, false);
      assert.equal('tables' in model.published.trends, false, 'no live anchor, no published tables');
      let st = (await getJSON(baseUrl, '/api/status')).body.data;
      assert.equal('trends' in st, false);
      assert.equal('trends' in st.published, false);
      assert.ok(st.refraction, 'the Refraction block is unaffected');
      // a damaged block (e.g. a hand-edited model.json) is treated as absent
      ctx.modelStore.record({ ...old, trends: { fits: { priceCalendar: { A: 'x' } } } as never });
      model = (await getJSON(baseUrl, '/api/model')).body.data;
      assert.equal('trends' in model, false);
      st = (await getJSON(baseUrl, '/api/status')).body.data;
      assert.equal('trends' in st, false);
    });
  } finally {
    cleanup();
  }
});

test('v0.5.0: PUT /api/settings {model: trends} is a quiet view change without a refit', async () => {
  const { ctx, cleanup } = buildCtx();
  try {
    await withServer(ctx, async (baseUrl) => {
      const ok = await putJSON(baseUrl, '/api/settings', { model: 'trends' });
      assert.equal(ok.status, 200);
      assert.equal(ok.body.data.model, 'trends');
      assert.equal(ctx.jobRunner.last(), null);
      assert.equal(ctx.events.list().filter((e) => e.msg === 'settings updated via API').length, 0);
    });
  } finally {
    cleanup();
  }
});
