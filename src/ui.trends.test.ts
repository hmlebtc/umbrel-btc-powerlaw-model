// Dashboard Trends mode (v0.5.0).
//
// 1. Cross-check: the client's ES5 evaluators (TRENDS_JS, concatenated into both
//    CHART_JS and APP_JS) against the engine (src/trends.ts) on a real fit.
// 2. The REAL APP_JS booted against a recording DOM and a routed fetch stub (the
//    harness pattern of ui.refraction.test.ts): readouts, both tables, captions,
//    Published labels, CSVs, the disabled pill without a trends block, and the
//    mode-switch matrix (every element of each mode shown only in that mode).
// 3. The REAL CHART_JS painting into a recording canvas: the lines of each view, no
//    bands / fills, and the power-law frame untouched after a Trends round trip.

import { test } from "node:test";
import assert from "node:assert/strict";

import { TRENDS_JS } from "./ui/trendsClient.js";
import { REFRACTION_JS } from "./ui/refractionClient.js";
import { CHART_JS } from "./ui/chart.js";
import { APP_JS } from "./ui/app.js";
import { DASHBOARD_HTML } from "./ui/dashboard.js";
import { fitRefraction, type RefractionObservation } from "./refraction.js";
import {
  coinsAt,
  fitTrends,
  paramsOf,
  trendValueAt,
  TREND_KEYS,
  type TrendKey,
} from "./trends.js";
import { apiTrendsBlock, buildTrendsStatus, liveTrendsStatus } from "./trendsView.js";
import { publishedModelBlock, PUBLISHED_TRENDS } from "./published.js";
import { publishedTrendParams, publishedTrendsBlock } from "./publishedView.js";
import { HISTORY_FIXTURE } from "./fixtures/history.js";
import { heightsFromSnapshot } from "./fixtures/heights.js";
import type { TrendsRecord } from "./types.js";

// ---------------------------------------------------------------------------
// Real inputs: fixture closes joined to the snapshot's true heights.
// ---------------------------------------------------------------------------

const HEIGHTS = heightsFromSnapshot();
const H_BY_DATE = new Map(HEIGHTS.map((o) => [o.date, o.h] as [string, number]));
const SAMPLE: RefractionObservation[] = [];
for (const o of HISTORY_FIXTURE) {
  const h = H_BY_DATE.get(o.date);
  if (h !== undefined && h > 0) SAMPLE.push({ date: o.date, usd: o.usd, h });
}
const HEIGHTS_API = {
  start: (HEIGHTS[0] as { date: string }).date,
  end: (HEIGHTS[HEIGHTS.length - 1] as { date: string }).date,
  count: HEIGHTS.length,
  heights: HEIGHTS.map((o) => o.h),
  tip: null,
};
const TR_REC: TrendsRecord = { ...fitTrends(SAMPLE), priceSeries: "coinmetrics", fitMs: 20 };
const TR_API = JSON.parse(JSON.stringify(apiTrendsBlock(TR_REC)));
const RF_RECORD = (() => {
  const { recordLow: _a, stress: _b, ...f } = fitRefraction(SAMPLE);
  return { ...f, priceSeries: "coinmetrics", fitMs: 300 };
})();
const NOW_MS = Date.UTC(2026, 10, 27, 13, 0, 0);
const TODAY = "2026-11-27";
const SPOT = 63000;

type TRApi = {
  LINES: Array<{ key: string; trend: TrendKey; q: string; name: string; color: string; def: boolean }>;
  coinsAt(h: number): number;
  valueAt(set: unknown, trend: string, ms: number, h: number): number;
  heightFor(set: unknown, hm: unknown, ms: number): number;
  lineAt(set: unknown, hm: unknown, key: string, ms: number): number;
  readParams(src: unknown): unknown;
  makeSet(p: unknown, anchor: unknown): { lastMs: number; lastH: number; lastDate: string } | null;
};
function loadTR(): { TR: TRApi; RF: { heightMap(a: unknown): unknown; dayMs(s: string): number } } {
  return new Function(REFRACTION_JS + TRENDS_JS + "\nreturn { TR: TR, RF: RF };")() as { TR: TRApi; RF: { heightMap(a: unknown): unknown; dayMs(s: string): number } };
}
const rel = (a: number, b: number): number => Math.abs(a / b - 1);

// ===========================================================================
//  1. Client evaluators vs the engine
// ===========================================================================

test("the trends snippet is in both scripts exactly once and is template-safe", () => {
  assert.equal(CHART_JS.split("PLTRENDS_MATH").length - 1, 1);
  assert.equal(APP_JS.split("PLTRENDS_MATH").length - 1, 1);
  assert.equal(DASHBOARD_HTML.split("PLTRENDS_MATH").length - 1, 2);
  const bt = String.fromCharCode(96);
  for (const src of [TRENDS_JS, APP_JS, CHART_JS, DASHBOARD_HTML]) {
    assert.ok(!src.includes(bt) && !src.includes("$" + "{"), "backtick or dollar-brace leaked");
  }
  // the six lines, in the engine's trend keys
  const { TR } = loadTR();
  assert.deepEqual(TR.LINES.map((l) => l.trend).sort(), TREND_KEYS.slice().sort());
});

test("client coins, clocks and trend values match src/trends.ts to 1e-12 (past and projected days)", () => {
  const { TR, RF } = loadTR();
  for (const h of [0, 1, 57093, 209999, 210000, 420000, 978943, 979214, 1_500_000, 7e6]) assert.equal(TR.coinsAt(h), coinsAt(h), "coins " + h);
  const params = paramsOf(TR_REC);
  const set = TR.makeSet(TR.readParams(TR_API.fits), TR_API.anchor)!;
  assert.ok(set);
  const hm = RF.heightMap(HEIGHTS_API);
  const last = TR_REC.anchor.last;
  let n = 0;
  for (const date of ["2010-08-18", "2013-12-04", "2017-12-17", "2021-11-10", last.date, "2026-11-25", "2027-01-01", "2030-12-31", "2045-12-31"]) {
    const ms = RF.dayMs(date);
    const h = TR.heightFor(set, hm, ms);
    const want = date <= last.date ? (H_BY_DATE.get(date) as number) : last.h + 144 * Math.round((ms - RF.dayMs(last.date)) / 86400000);
    assert.equal(h, want, "height rule on " + date);
    for (const k of TREND_KEYS) {
      const a = TR.valueAt(set, k, ms, h);
      const b = trendValueAt(params, k, date, h);
      assert.ok(rel(a, b) < 1e-12, k + " " + date + ": " + a + " vs " + b);
      n++;
    }
  }
  assert.ok(n >= 54);
  assert.ok(Number.isNaN(TR.heightFor(set, hm, RF.dayMs("2008-12-01"))), "before the series: no height");
  assert.equal(TR.readParams({ priceCalendar: { A: 1, B: 2 } }), null, "incomplete params are rejected");
  assert.equal(TR.readParams({ ...TR_API.fits, priceBlocktime: { A: -1, B: 5 } }), null);
});

// ===========================================================================
//  2. App behaviour (recording DOM)
// ===========================================================================

type FakeEl = {
  id: string; textContent: string; innerHTML: string; value: string; checked: boolean; disabled: boolean;
  className: string; title: string; style: Record<string, string>; attrs: Record<string, string>;
  listeners: Record<string, Array<(ev: unknown) => void>>;
  setAttribute(k: string, v: string): void; getAttribute(k: string): string | null; removeAttribute(k: string): void;
  addEventListener(t: string, h: (ev: unknown) => void): void;
};
function makeEl(id: string): FakeEl {
  const el: FakeEl = {
    id, textContent: "", innerHTML: "", value: "", checked: false, disabled: false, className: "", title: "",
    style: {}, attrs: {}, listeners: {},
    setAttribute(k, v) { el.attrs[k] = String(v); },
    getAttribute(k) { return k in el.attrs ? (el.attrs[k] as string) : null; },
    removeAttribute(k) { delete el.attrs[k]; if (k === "title") el.title = ""; },
    addEventListener(t, h) { (el.listeners[t] ??= []).push(h); },
  };
  const extra = el as unknown as Record<string, unknown>;
  extra.classList = { add() {}, remove() {}, contains() { return false; } };
  extra.appendChild = () => {};
  extra.querySelectorAll = () => [];
  return el;
}

const PL_MODEL = {
  fittedAt: "2026-07-12T09:30:00.000Z", epochDate: "2009-01-03", a: -16.27, n: 5.62, r2: 0.96, sigma: 0.3,
  bandMode: "fullSample",
  bandOffsets: { p0001: -1.2, p005: -0.9, p025: -0.6, p10: -0.45, p165: -0.3, p25: -0.2, p50: 0, p75: 0.2, p835: 0.3, p90: 0.45, p975: 0.6, p995: 0.9, p9999: 1.2 },
  sample: { start: RF_RECORD.dataStart, end: RF_RECORD.dataEnd, count: RF_RECORD.points, includesProvisionalSpot: false },
  projection: { endYear: 2045, cautionAfterYear: 2040 },
  falsifiability: { exponentInRange: true, r2Healthy: true, aboveFloor: true },
  milestones: { crossings: [], janFirstValues: [] }, history: [],
};
const PRICE_ROWS: Array<[string, number, number]> = SAMPLE.map((o) => [o.date, o.usd, 0] as [string, number, number]);
const PUB_TRENDS = JSON.parse(JSON.stringify(publishedTrendsBlock(TR_REC.anchor)));
const PUB_BLOCK = { ...publishedModelBlock(), trends: PUB_TRENDS };
const ST_LIVE = liveTrendsStatus(TR_REC, TODAY)!;
const ST_PUB = buildTrendsStatus(publishedTrendParams(), TR_REC.anchor, TODAY)!;

interface BootOpts { model?: string; fitSource?: string; trends?: boolean; pubTrends?: boolean; events?: unknown[]; prefs?: Record<string, string> }
interface Boot {
  el(id: string): FakeEl; puts: unknown[]; app: Record<string, unknown>; settings: Record<string, unknown>;
  store: Record<string, string>; flush(): Promise<void>; downloads: Array<{ name: string; text: string }>;
}
async function boot(opts: BootOpts): Promise<Boot> {
  const els = new Map<string, FakeEl>();
  const el = (id: string): FakeEl => { let e = els.get(id); if (!e) { e = makeEl(id); els.set(id, e); } return e; };
  const settings: Record<string, unknown> = {
    refitIntervalHours: 12, spotPollMinutes: 5, projectionEndYear: 2045, bandMode: "fullSample",
    model: opts.model ?? "trends", sourceMode: "auto", enabledSources: {}, holdings: { enabled: false, globalBtc: 0, perYear: {} },
    fitSource: opts.fitSource ?? "live",
  };
  const withTr = opts.trends !== false;
  const pub = withTr && opts.pubTrends !== false ? PUB_BLOCK : { ...publishedModelBlock() };
  const model = { ...PL_MODEL, refraction: RF_RECORD, ...(withTr ? { trends: TR_API } : {}), published: pub };
  const status = {
    version: "0.5.0", initialSyncDone: true, spot: { usd: SPOT, at: new Date(NOW_MS).toISOString(), stale: false, quorum: 3 },
    model: { fittedAt: PL_MODEL.fittedAt, a: PL_MODEL.a, n: PL_MODEL.n, A: 1e-16, r2: 0.96, sigma: 0.3, points: 5806 },
    fairValueNow: 150000, deviationPct: -58, currentQuantile: 9.7, nextRefitAt: null, refitIntervalHours: 12, sources: [],
    ...(withTr ? { trends: ST_LIVE } : {}),
    published: { powerLaw: { fairValueNow: 150000, deviationPct: -58 }, ...(withTr ? { trends: ST_PUB } : {}) },
  };
  const puts: unknown[] = [];
  const downloads: Array<{ name: string; text: string }> = [];
  const reply = (st: number, body: unknown) => Promise.resolve({ ok: st < 400, status: st, json: () => Promise.resolve(body) });
  const fetchStub = (url: string, init?: { method?: string; body?: string }): Promise<unknown> => {
    const path = url.split("?")[0] as string;
    if (init && init.method === "PUT" && path === "/api/settings") {
      const patch = JSON.parse(init.body || "{}") as Record<string, unknown>;
      puts.push(patch);
      Object.assign(settings, patch);
      return reply(200, { ok: true, data: { ...settings } });
    }
    switch (path) {
      case "/api/settings": return reply(200, { ok: true, data: { ...settings } });
      case "/api/status": return reply(200, { ok: true, data: status });
      case "/api/model": return reply(200, { ok: true, data: model });
      case "/api/prices": return reply(200, { ok: true, data: { points: PRICE_ROWS } });
      case "/api/heights": return reply(200, { ok: true, data: HEIGHTS_API });
      case "/api/events": return reply(200, { ok: true, data: opts.events ?? [] });
      case "/api/job": return reply(200, { ok: true, data: { current: null, last: null } });
      default: return reply(404, { ok: false, error: "nope" });
    }
  };
  const store: Record<string, string> = { ...(opts.prefs ?? {}) };
  const noop = (): void => {};
  const RealDate = Date;
  class FixedDate extends RealDate {
    constructor(...a: unknown[]) { if (a.length === 0) super(NOW_MS); else super(...(a as [number])); }
    static override now(): number { return NOW_MS; }
  }
  class FakeBlob { parts: string[]; constructor(parts: string[]) { this.parts = parts; } }
  const anchors: FakeEl[] = [];
  const windowStub: Record<string, unknown> = {
    localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: noop },
    addEventListener: noop, removeEventListener: noop, innerWidth: 1440, innerHeight: 900,
  };
  const documentStub: Record<string, unknown> = {
    readyState: "complete", hidden: false, getElementById: el, querySelectorAll: () => [],
    createElement: () => { const a = makeEl("") as FakeEl & { click?: () => void; href?: string; download?: string; parentNode?: unknown }; anchors.push(a); a.click = () => { downloads.push({ name: String(a.download), text: blobs.get(String(a.href)) ?? "" }); }; return a; },
    addEventListener: noop, removeEventListener: noop, documentElement: { clientWidth: 1440, clientHeight: 900 },
    body: { appendChild: noop },
  };
  const blobs = new Map<string, string>();
  let nUrl = 0;
  const URLStub = { createObjectURL: (b: FakeBlob) => { const u = "blob:" + (++nUrl); blobs.set(u, b.parts.join("")); return u; }, revokeObjectURL: noop };
  const factory = new Function("window", "document", "fetch", "setInterval", "clearInterval", "setTimeout", "clearTimeout", "requestAnimationFrame", "Date", "Blob", "URL", APP_JS) as (...a: unknown[]) => void;
  factory(windowStub, documentStub, fetchStub, () => 1, noop, (fn: () => void) => { fn(); return 0; }, noop, () => 0, FixedDate, FakeBlob, URLStub);
  const flush = async (): Promise<void> => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  await flush();
  return { el, puts, app: windowStub.PLApp as Record<string, unknown>, settings, store, flush, downloads };
}
const modeOf = (b: Boot): string => (b.app.mode as () => string)();
const valuesOf = (b: Boot): string => (b.app.values as () => string)();
const click = (b: Boot, id: string): void => { for (const h of b.el(id).listeners.click ?? []) h({}); };
const shown = (b: Boot, id: string): boolean => b.el(id).style.display !== "none";
const rowsOf = (b: Boot, id: string): string[] => b.el(id).innerHTML.split("</tr>").filter((r) => r.includes("<t"));

// Every element applyTrLayout owns, by the mode it belongs to.
const TR_ONLY = ["trQtyCtl", "trLegendMain", "trReadouts", "trStatsCard", "trProjCard", "chartTitleTr"];
const NOT_TR = ["roMain", "tgBands", "tgOsc", "moreBandsToggle", "milestonesCard", "yearTableCard", "chartTitleMain", "oscWrap"];
function assertLayout(b: Boot, mode: string, what: string): void {
  const tr = mode === "trends";
  for (const id of TR_ONLY) assert.equal(shown(b, id), tr, what + ": " + id + " should be " + (tr ? "shown" : "hidden"));
  for (const id of NOT_TR) assert.equal(shown(b, id), !tr, what + ": " + id + " should be " + (tr ? "hidden" : "shown"));
  assert.equal(shown(b, "plLegendMain"), mode === "powerLaw", what + ": plLegendMain");
  assert.equal(shown(b, "rfLegendMain"), mode === "refraction", what + ": rfLegendMain");
  if (mode !== "refraction") {
    assert.equal(shown(b, "pctTableCard"), false, what + ": pctTableCard");
    assert.equal(shown(b, "rfExtraReadouts"), false, what + ": rfExtraReadouts");
    assert.equal(shown(b, "rfStaleChip"), false, what + ": rfStaleChip");
  } else {
    assert.equal(shown(b, "pctTableCard"), true, what + ": pctTableCard");
  }
  if (tr) assert.equal(shown(b, "pubBandsNote"), false, what + ": pubBandsNote");
  for (const p of ["powerLaw", "refraction", "trends"]) {
    assert.equal(b.el("model_" + p).getAttribute("aria-pressed"), p === mode ? "true" : "false", what + ": pill " + p);
  }
}

test("Trends / Live: readouts, both tables, captions and the corner note come from the live block", async () => {
  const b = await boot({});
  assert.equal(modeOf(b), "trends");
  assert.equal(valuesOf(b), "live");
  assertLayout(b, "trends", "boot");
  const fmt = b.app.tr as { fmtUsd(v: number): string };
  assert.equal(b.el("tr_close").textContent, fmt.fmtUsd(TR_REC.anchor.last.usd));
  assert.equal(b.el("tr_close_sub").textContent, TR_REC.anchor.last.date + " · Coin Metrics closes");
  assert.equal(b.el("tr_mcap").textContent, fmt.fmtUsd(ST_LIVE.data.marketCap));
  assert.equal(b.el("tr_v_trPc").textContent, fmt.fmtUsd(ST_LIVE.values.priceCalendar as number));
  assert.equal(b.el("tr_v_trPb").textContent, fmt.fmtUsd(ST_LIVE.values.priceBlocktime as number));
  assert.equal(b.el("tr_mult").textContent, (ST_LIVE.multiples.price as number).toFixed(2) + "x");
  for (const k of ["trPc", "trPb"]) assert.equal(shown(b, "tr_t_" + k), true, k);
  for (const k of ["trMc", "trMb", "trXc", "trXb"]) assert.equal(shown(b, "tr_t_" + k), false, k);
  assert.equal(b.el("bandModeNote").textContent, "Power trends · Coin Metrics closes · fit through " + TR_REC.anchor.last.date);
  // statistics: 8 rows in order, 18 columns
  const rows = rowsOf(b, "trStatsRows");
  assert.equal(rows.length, 8);
  const labels = ["Price (data)", "Price power trend, calendar", "Price power trend, blocktime", "Power price x coins, calendar",
    "Power price x coins, blocktime", "Market cap (data)", "Market cap power trend, calendar", "Market cap power trend, blocktime"];
  rows.forEach((r, i) => assert.ok(r.includes(labels[i] as string), "row " + i + ": " + r));
  assert.equal((b.el("trStatsHead").innerHTML.match(/<th/g) || []).length, 18);
  const pc = TR_API.tables.statistics[1];
  const r1 = rows[1] as string;
  for (const v of [pc.intercept.toExponential(2), pc.slope.toFixed(2), pc.r2.toFixed(4), pc.rmse.toFixed(3), "2 of 2", "vs blocktime"]) assert.ok(r1.includes(v), v + " missing: " + r1);
  assert.ok(r1.includes((pc.dm.statistic >= 0 ? "+" : "") + pc.dm.statistic.toFixed(3)), r1);
  assert.ok(!r1.includes("["), "Live shows no bracketed p-value");
  // bias in his style: signed, three decimals (full precision in the CSV and API)
  assert.ok(r1.includes("<td>" + (pc.bias < 0 ? "-" : "+") + Math.abs(pc.bias).toFixed(3) + "</td>"), r1);
  assert.ok(/<td>[+-]0\.000<\/td>/.test(r1), r1);
  assert.ok(!r1.includes("not published"));
  // captions in his style
  const caps = b.el("trCaptions").innerHTML;
  assert.ok(caps.includes("<b>Price power trend - calendar</b>: y = A x^B; A = " + pc.intercept.toExponential(2) + ", B = " + pc.slope.toFixed(2) +
    ", R² = " + pc.r2.toFixed(4) + "; the value doubles each time the time since the fit began grows by " + (pc.doublingTimeGrowth * 100).toFixed(1) + "%"), caps);
  assert.equal((caps.match(/<div>/g) || []).length, 6);
  // projections: 6 rows, 9 date columns with the target dates in the header
  const pr = rowsOf(b, "trProjRows");
  assert.equal(pr.length, 6);
  const head = b.el("trProjHead").innerHTML;
  for (const c of TR_API.tables.projections.columns) assert.ok(head.includes(c.date), "header lacks " + c.date);
  assert.ok(head.includes("In 1 year") && head.includes("In 20 years") && head.includes("31 Dec 2050"));
  assert.ok((pr[0] as string).includes(fmt.fmtUsd(TR_API.tables.projections.rows[0].values[0])));
});

test("formatting: his style for dollars, one-decimal percentages", async () => {
  const b = await boot({});
  const f = (b.app.tr as { fmtUsd(v: number): string }).fmtUsd;
  assert.equal(f(154349.95), "$154.35K");
  assert.equal(f(3.11e12), "$3.11T");
  assert.equal(f(19849583), "$19.85M");
  assert.equal(f(861.92e9), "$861.92B");
  assert.equal(f(12.5), "$12.50");
  assert.equal(f(0.0041), "$0.0041");
  assert.equal(f(NaN), "—");
});

test("Quantity: Market cap shows its four lines (chips, tiles, multiple); the choice is remembered", async () => {
  const b = await boot({});
  click(b, "trQty_marketCap"); await b.flush();
  assert.equal(b.el("trQty_marketCap").getAttribute("aria-pressed"), "true");
  assert.equal(b.el("lgTrData").textContent, "Market cap");
  for (const k of ["trPc", "trPb"]) { assert.equal(shown(b, "lg_" + k), false); assert.equal(shown(b, "tr_t_" + k), false); }
  for (const k of ["trMc", "trMb", "trXc", "trXb"]) { assert.equal(shown(b, "lg_" + k), true); assert.equal(shown(b, "tr_t_" + k), true); }
  assert.equal(b.el("tr_mult_l").textContent, "Market cap multiple");
  assert.equal(b.el("tr_mult").textContent, (ST_LIVE.multiples.marketCap as number).toFixed(2) + "x");
  assert.equal(JSON.parse(b.store["bpl.trprefs.v1"] as string).q, "marketCap");
  // a chip toggles its line and its tile
  click(b, "lg_trXb"); await b.flush();
  assert.equal(b.el("lg_trXb").getAttribute("aria-pressed"), "false");
  assert.equal(shown(b, "tr_t_trXb"), false);
  assert.equal(JSON.parse(b.store["bpl.trprefs.v1"] as string).lines.trXb, false);
  assert.equal(b.puts.length, 0, "a view toggle never writes settings");
  // a new page load restores the quantity
  const b2 = await boot({ prefs: { "bpl.trprefs.v1": b.store["bpl.trprefs.v1"] as string } });
  assert.equal(b2.el("lgTrData").textContent, "Market cap");
  assert.equal(shown(b2, "tr_t_trXb"), false);
  assert.equal(shown(b2, "tr_t_trXc"), true);
});

test("Trends / Published: his printed figures labelled 'as printed', bias not published, bracketed p-value", async () => {
  const b = await boot({ fitSource: "published" });
  assert.equal(modeOf(b), "trends");
  assert.equal(valuesOf(b), "published");
  assertLayout(b, "trends", "published boot");
  const head = b.el("trStatsHead").innerHTML;
  assert.equal((head.match(/as printed 8 Dec 2026/g) || []).length, 6, "intercept, slope, R², error, rank, DM: " + head);
  const rows = rowsOf(b, "trStatsRows");
  const r1 = rows[1] as string;
  for (const v of ["2.57e-17", "5.71", "0.9613", "0.729", "not published", "+1.484 vs blocktime (p 0.138 [0.142])"]) assert.ok(r1.includes(v), v + ": " + r1);
  assert.ok((rows[2] as string).includes("-1.484 vs calendar (p 0.138 [0.142])"));
  assert.ok((rows[7] as string).includes("-1.665 vs calendar (p 0.096 [0.062])"));
  assert.ok((rows[6] as string).includes("3.01e-12") && (rows[7] as string).includes("1.10e-11"));
  // the data rows are the app's own data in both modes
  const liveRow0 = rowsOf(await boot({}), "trStatsRows")[0] as string;
  assert.equal(rows[0], liveRow0.replace(/<td>0\.\d\d<\/td>/, (rows[0] as string).match(/<td>0\.\d\d<\/td>/)![0]), "only the multiple (vs the published calendar trend) differs");
  assert.ok((b.el("trCaptions").innerHTML).includes("A = 2.57e-17, B = 5.71, R² = 0.9613; the value doubles each time the time since the fit began grows by 12.9%"));
  assert.equal(b.el("bandModeNote").textContent, "Power trends · published (Porkopolis Economics, 8 Dec 2026) · lines back-solved from his table");
  const fmt = (b.app.tr as { fmtUsd(v: number): string }).fmtUsd;
  assert.equal(b.el("tr_v_trPc").textContent, fmt(ST_PUB.values.priceCalendar as number));
  assert.ok(b.el("trExplainValues").textContent.includes("do not reproduce his printed A"), "the note is shown");
  assert.ok(b.el("trExplainValues").textContent.includes("anniversaries of that last close, so they differ from his printed cells, which are anchored on his own dates (8 Dec 2026 for price, 5 Dec 2026 for market cap)"));
  assert.ok(b.el("trProjFoot").textContent.includes("projected from the app's last close, so these columns differ from his printed cells"));
  // Fit end shows his dates; the CSV carries them too
  assert.ok((rows[1] as string).includes("<td>2026-12-08</td>") && (rows[6] as string).includes("<td>2026-12-05</td>"));
  click(b, "trStatsCsvBtn");
  const csv = b.downloads[0]!.text.slice(1).split("\r\n");
  assert.ok((csv[2] as string).startsWith('"Price power trend, calendar",2009-01-03,2026-12-08,'), String(csv[2]));
  assert.ok((csv[7] as string).startsWith('"Market cap power trend, calendar",2009-01-03,2026-12-05,'), String(csv[7]));
  assert.ok(b.el("trStatsFoot").textContent.includes("method not identified"));
});

test("CSV exports: full precision, BOM + CRLF, file names for Live and Published", async () => {
  const b = await boot({});
  click(b, "trStatsCsvBtn");
  click(b, "trProjCsvBtn");
  assert.deepEqual(b.downloads.map((d) => d.name), ["btc-trends-statistics_2026-07-12.csv", "btc-trends-projections_2026-07-12.csv"]);
  const st = b.downloads[0]!.text;
  assert.ok(st.startsWith("﻿Series,Fit from,Fit end,First date,First value,Last date,Last value,Multiple,CAGR,TTM,Doubling years,Intercept A,Slope B,R2,Error RMSE ln,Bias ln,Error rank,Diebold-Mariano,DM versus,DM p-value\r\n"), st.slice(0, 300));
  const lines = st.slice(1).split("\r\n");
  assert.equal(lines.length, 9);
  const pc = TR_API.tables.statistics[1];
  assert.ok((lines[2] as string).startsWith('"Price power trend, calendar",2009-01-03,'));
  assert.ok((lines[2] as string).includes("," + String(pc.intercept) + "," + String(pc.slope) + "," + String(pc.r2) + "," + String(pc.rmse) + ","), String(lines[2]));
  assert.ok((lines[2] as string).endsWith("," + String(pc.dm.statistic) + ",blocktime," + String(pc.dm.pValue)));
  const pj = b.downloads[1]!.text.slice(1).split("\r\n");
  assert.equal(pj.length, 8, "header, heights, six trends");
  assert.ok((pj[0] as string).startsWith("Trend,In 1 year (" + TR_API.tables.projections.columns[0].date + "),In 2 years ("));
  assert.ok((pj[0] as string).endsWith(",2050-12-31"));
  assert.ok((pj[1] as string).startsWith("Block height (projected)," + String(TR_API.tables.projections.columns[0].h)));
  assert.equal(pj[2], '"Price trend, calendar",' + TR_API.tables.projections.rows[0].values.map(String).join(","));
  const p = await boot({ fitSource: "published" });
  click(p, "trStatsCsvBtn"); click(p, "trProjCsvBtn");
  assert.deepEqual(p.downloads.map((d) => d.name), ["btc-trends-statistics_published_2026-12-08.csv", "btc-trends-projections_published_2026-12-08.csv"]);
  const ps = p.downloads[0]!.text.slice(1).split("\r\n");
  assert.ok((ps[0] as string).endsWith(",DM p-value,DM bracketed p-value,Line A (back-solved),Line B (back-solved)"));
  assert.ok((ps[2] as string).endsWith(",1.484,blocktime,0.138,0.142,2.56983581e-17,5.706917052"), String(ps[2]));
  assert.ok((ps[1] as string).endsWith(",,,,"), "data rows have no test or line constants: " + ps[1]);
  assert.ok(!/NaN|Infinity|undefined/.test(st + p.downloads[0]!.text + p.downloads[1]!.text));
});

test("without a trends block (old model.json): the pill is disabled with the reason, the page stays on the power law", async () => {
  const b = await boot({ trends: false });
  assert.equal(modeOf(b), "powerLaw");
  assert.equal(b.el("model_trends").disabled, true);
  assert.match(b.el("model_trends").title, /^Not available yet: the power trends appear after the next model update/);
  assert.equal(shown(b, "trNotReadyChip"), true);
  assert.equal(b.el("trNotReadyChip").textContent, "Trends: available after the next refit");
  assertLayout(b, "powerLaw", "old record");
  assert.equal(b.el("err_model").textContent, "Trends are not available yet - the page shows the power law until they are.");
  const help = b.app.help as (k: string) => string[];
  assert.ok(help("modelSwitch").some((l) => l.startsWith("Trends: Not available yet")));
  // a failed fit says so
  const f = await boot({ trends: false, events: [{ at: "2026-07-12T09:29:00.000Z", kind: "refit", msg: "trends fit failed (trends omitted): boom" }] });
  assert.match(f.el("model_trends").title, /could not fit the power trends/);
  // with the model on Power law, no chip
  const p = await boot({ trends: false, model: "powerLaw" });
  assert.equal(shown(p, "trNotReadyChip"), false);
});

test("Published without published trends (older server block): Trends is not available there; Live still is", async () => {
  const b = await boot({ fitSource: "published", pubTrends: false });
  assert.equal(modeOf(b), "powerLaw");
  assert.match(b.el("model_trends").title, /Published power trends are not available/);
  click(b, "values_live"); await b.flush();
  assert.equal(modeOf(b), "trends");
  assert.equal(b.el("model_trends").disabled, false);
});

test("mode-switch matrix: every path between the three modes and both values shows only the active mode's parts", async () => {
  const pills: Array<[string, string]> = [["model_powerLaw", "powerLaw"], ["model_refraction", "refraction"], ["model_trends", "trends"]];
  for (const start of ["powerLaw", "refraction", "trends"]) {
    for (const fitSource of ["live", "published"]) {
      const b = await boot({ model: start, fitSource });
      assert.equal(modeOf(b), start, start + "/" + fitSource);
      assertLayout(b, start, "boot " + start + "/" + fitSource);
      for (const [pill, target] of pills) {
        for (const [pill2, target2] of pills) {
          click(b, pill); await b.flush();
          assertLayout(b, target, start + "/" + fitSource + " -> " + target);
          click(b, pill2); await b.flush();
          assertLayout(b, target2, start + "/" + fitSource + " -> " + target + " -> " + target2);
          // flip Values and back on the way: the layout follows the model, not the values
          click(b, fitSource === "live" ? "values_published" : "values_live"); await b.flush();
          assertLayout(b, target2, "values flipped in " + target2);
          click(b, "values_" + fitSource); await b.flush();
          assertLayout(b, target2, "values restored in " + target2);
        }
      }
    }
  }
});

test("leaving Trends restores the power-law and Refraction pages exactly (Live and Published)", async () => {
  const SNAP_IDS = ["ro_fairValue", "ro_deviation", "ro_quantile", "ro_n", "ro_n_sub", "ro_A", "ro_A_sub", "ro_r2", "ro_r2_sub", "ro_sigma", "ro_days", "bandModeNote", "ms_2030", "ms_1m"];
  const snap = (b: Boot): string => JSON.stringify([SNAP_IDS.map((id) => b.el(id).textContent), b.el("yearTableRows").innerHTML, b.el("pctTableRows").innerHTML,
    b.el("falsifiability").innerHTML, ["tgBands", "moreBandsToggle"].map((id) => b.el(id).disabled),
    // hidden in the shell until shown: an untouched recording element counts as hidden
    b.el("pubBandsNote").style.display === ""]);
  for (const model of ["powerLaw", "refraction"]) {
    for (const fitSource of ["live", "published"]) {
      const b = await boot({ model, fitSource });
      const before = snap(b);
      click(b, "model_trends"); await b.flush();
      assert.equal(modeOf(b), "trends");
      click(b, "model_" + model); await b.flush();
      assert.equal(snap(b), before, model + "/" + fitSource + ": the page differs after a Trends round trip");
      // and the trends block's presence never changes those pages
      const without = await boot({ model, fitSource, trends: false });
      assert.equal(snap(without), before, model + "/" + fitSource + ": the trends block changed the page");
    }
  }
});

test("settings: the Model select offers Trends, fills it and validates it", async () => {
  assert.ok(DASHBOARD_HTML.includes('<option value="trends">Trends (power trends)</option>'));
  const b = await boot({});
  assert.equal(b.el("cfg_model").value, "trends");
  click(b, "model_powerLaw"); await b.flush();
  assert.equal(b.el("cfg_model").value, "powerLaw");
  assert.deepEqual(b.puts, [{ model: "powerLaw" }]);
});

test("help and explainer: clocks, statistics, the Diebold-Mariano caveat, data start, credit, not advice", async () => {
  for (const p of ["after Porkopolis Economics' power trend page; an independent re-implementation", "x = 1 + days since 3 January 2009",
    "x = 1 + h / 144", "price x coins", "CAGR = (last / first)^(365.25 / days between) - 1", "Doubling = ln 2 / ln(1 + TTM)",
    "p = 2^(1/B) - 1", "Porkopolis Economics does not publish how he computes it", "Andrews (1991)", "lands near his figures but not on them",
    "second p-value in brackets whose method could not be identified, so Live shows no bracketed value", "not forecasts or targets, and not financial advice"]) {
    assert.ok(DASHBOARD_HTML.includes(p), "explainer lacks: " + p);
  }
  const b = await boot({});
  assert.ok(b.el("trExplainValues").textContent.includes("Porkopolis Economics' price history starts on 22 May 2010, earlier than this series"), b.el("trExplainValues").textContent);
  const help = b.app.help as (k: string) => string | string[];
  assert.ok((help("trStats") as string[]).join(" ").includes("His second, bracketed p-value could not be identified, so Live shows none"));
  assert.match(String(help("bandMode")), /power trends have no bands/);
  assert.ok(String(help("trMcap")).includes("halving every 210,000 blocks"));
  assert.equal(shown(b, "explainPanelTr"), false, "collapsed by default");
  click(b, "explainToggle"); await b.flush();
  assert.equal(shown(b, "explainPanelTr"), true);
  assert.equal(shown(b, "explainPanel"), false);
  assert.equal(shown(b, "explainPanelRf"), false);
  click(b, "model_refraction"); await b.flush();
  assert.equal(shown(b, "explainPanelTr"), false);
  assert.equal(shown(b, "explainPanelRf"), true);
});

test("the shell carries every Trends id, hidden by default; no published number in the client", () => {
  for (const id of ["model_trends", "trNotReadyChip", "trQtyCtl", "trQty_price", "trQty_marketCap", "trLegendMain", "lg_trPc", "lg_trPb", "lg_trMc",
    "lg_trMb", "lg_trXc", "lg_trXb", "trReadouts", "trStatsCard", "trProjCard", "trStatsCsvBtn", "trProjCsvBtn", "trCaptions", "explainPanelTr",
    "chartTitleTr", "roMain"]) {
    assert.ok(DASHBOARD_HTML.includes('id="' + id + '"'), "missing #" + id);
  }
  for (const id of ["trQtyCtl", "trLegendMain", "trReadouts", "trStatsCard", "trProjCard", "explainPanelTr", "chartTitleTr"]) {
    assert.ok(new RegExp('id="' + id + '"[^>]*style="display:none"').test(DASHBOARD_HTML), "#" + id + " not hidden by default");
  }
  for (const n of ["2.56983581", "5.706917052", "8.5162", "1.092202e-11", "3.009181", "1.484", "1.665", "0.9613", "8 Dec 2026", "2010-05-22"]) {
    assert.ok(!APP_JS.includes(n) && !CHART_JS.includes(n), "client carries " + n);
  }
});

// ===========================================================================
//  3. Chart
// ===========================================================================

function recCtx(): { proxy: Record<string, unknown>; seq: Array<{ k: string; n: string; v: unknown }> } {
  const seq: Array<{ k: string; n: string; v: unknown }> = [];
  const store: Record<string, unknown> = {};
  const proxy = new Proxy(store, {
    get(_t, p) {
      if (typeof p === "symbol") return undefined;
      if (Object.prototype.hasOwnProperty.call(store, p)) return store[p];
      return (...a: unknown[]) => { seq.push({ k: "call", n: p, v: a }); return undefined; };
    },
    set(_t, p, v) { if (typeof p === "string") { store[p] = v; seq.push({ k: "set", n: p, v }); } return true; },
  });
  return { proxy, seq };
}
function strokesIn(seq: Array<{ k: string; n: string; v: unknown }>, colors: string[]): number {
  let cur = ""; let n = 0;
  for (const e of seq) {
    if (e.k === "set" && e.n === "strokeStyle") cur = String(e.v);
    else if (e.k === "call" && e.n === "stroke" && colors.includes(cur)) n++;
  }
  return n;
}
type Chart = Record<string, (x?: unknown) => void>;
function paint(setup: (c: Chart, TRc: TRApi) => void): Array<{ k: string; n: string; v: unknown }> {
  const main = recCtx(); const osc = recCtx();
  const canvas = (w: number, h: number, ctx: unknown) => ({ clientWidth: w, clientHeight: h, width: 0, height: 0, style: {}, getContext: () => ctx, addEventListener() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: w, height: h }) });
  const win: Record<string, unknown> = { devicePixelRatio: 1, requestAnimationFrame: (cb: () => void) => { cb(); return 1; }, addEventListener() {} };
  (new Function("window", "ResizeObserver", CHART_JS) as (w: unknown, r: unknown) => void)(win, undefined);
  const c = win.PLChart as Chart;
  c.mount!({ canvas: canvas(900, 460, main.proxy), osc: canvas(900, 126, osc.proxy), tip: { style: {}, innerHTML: "" }, wrap: { clientWidth: 900, clientHeight: 460 }, oscWrap: { clientWidth: 900, clientHeight: 126, offsetParent: {} } });
  c.setModel!({ ...PL_MODEL, refraction: RF_RECORD });
  c.setPrices!({ points: PRICE_ROWS });
  c.setHeights!(HEIGHTS_API);
  setup(c, loadTR().TR);
  main.seq.length = 0;
  c.redraw!();
  return main.seq;
}
const TR_LIVE_SET = (): unknown => { const { TR } = loadTR(); return TR.makeSet(TR.readParams(TR_API.fits), TR_API.anchor); };
const PRICE_COLORS = ["#60A5FA", "#FF9F43"];
const MC_COLORS = ["#60A5FA", "#FF9F43", "#BFDBFE", "#FED7AA"];
const PL_BAND_COLORS = ["#E91E63", "#AB47BC", "#F44336", "#FF9800", "#03A9F4", "#26A69A", "#9E9E9E"];

test("chart: Trends / Price draws the two price trends and the price; no bands, fills or hatch", () => {
  const seq = paint((c) => { c.setTrends!({ set: TR_LIVE_SET(), q: "price" }); c.setMode!("trends"); });
  assert.equal(strokesIn(seq, ["#60A5FA"]), 1, "calendar trend");
  assert.equal(strokesIn(seq, ["#FF9F43"]), 1, "blocktime trend");
  assert.equal(strokesIn(seq, ["#BFDBFE", "#FED7AA"]), 0, "no price x coins in the price view");
  assert.equal(strokesIn(seq, PL_BAND_COLORS), 0, "no power-law bands");
  assert.equal(strokesIn(seq, ["#42A04C"]), 1, "the price line");
  assert.equal(seq.filter((e) => e.k === "call" && e.n === "fill").length, 0, "no fills");
  assert.ok(!seq.some((e) => e.k === "call" && e.n === "fillText" && String((e.v as unknown[])[0]).includes("validity")), "no caution hatch caption");
  // the blocktime line is dashed, the calendar solid
  const dashes = seq.filter((e) => e.k === "call" && e.n === "setLineDash").map((e) => JSON.stringify((e.v as unknown[])[0]));
  assert.ok(dashes.includes("[7,4]") && dashes.includes("[]"));
});

test("chart: Trends / Market cap draws four lines over the market cap; chips hide lines", () => {
  const seq = paint((c) => { c.setTrends!({ set: TR_LIVE_SET(), q: "marketCap" }); c.setMode!("trends"); });
  assert.equal(strokesIn(seq, MC_COLORS), 4);
  assert.equal(strokesIn(seq, ["#42A04C"]), 1, "the market cap line");
  // the data line is close x coins: its first y is far above the price's
  const off = paint((c) => { c.setPrefs!({ trLines: { trXb: false, trMb: false } }); c.setTrends!({ set: TR_LIVE_SET(), q: "marketCap" }); c.setMode!("trends"); });
  assert.equal(strokesIn(off, MC_COLORS), 2);
});

test("chart: without a trends set or heights the power-law drawing stays; leaving Trends restores it exactly", () => {
  const pl = JSON.stringify(paint(() => {}));
  const noSet = JSON.stringify(paint((c) => { c.setTrends!(null); c.setMode!("trends"); }));
  assert.equal(noSet, pl, "trends mode without a set draws the power law");
  const roundTrip = JSON.stringify(paint((c) => { c.setTrends!({ set: TR_LIVE_SET(), q: "marketCap" }); c.setMode!("trends"); c.redraw!(); c.setMode!("powerLaw"); c.setTrends!(null); }));
  assert.equal(roundTrip, pl, "the power-law frame differs after a Trends round trip");
  assert.equal(strokesIn(paint(() => {}), PL_BAND_COLORS), 4, "the four default bands");
});

test("Published trend values on the status block and the client agree (no published number in the client)", () => {
  const { TR } = loadTR();
  const set = TR.makeSet(TR.readParams(PUB_TRENDS.lines), TR_API.anchor)!;
  const ms = Date.UTC(2026, 11, 8);
  const h = TR_REC.anchor.last.h + 144 * Math.round((ms - Date.parse(TR_REC.anchor.last.date + "T00:00:00Z")) / 86400000);
  assert.ok(rel(TR.valueAt(set, "priceCalendar", ms, h), PUBLISHED_TRENDS.lines.priceCalendar.A * Math.pow(1 + 6548, PUBLISHED_TRENDS.lines.priceCalendar.B)) < 1e-12);
  assert.equal(ST_PUB.data.close, ST_LIVE.data.close, "the data are the app's own in both modes");
});
