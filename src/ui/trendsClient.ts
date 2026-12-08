// Client-side power trends maths (v0.5.0 "Trends" mode), written ONCE as an ES5
// snippet and concatenated into BOTH browser scripts — CHART_JS (drawing) and APP_JS
// (readouts, captions, CSV) — right after the Refraction snippet, whose date/height
// helpers (RF.dayMs, RF.heightInfo) it reuses.
//
// It mirrors the evaluators of src/trends.ts (coinsAt, the two clocks, trendValueAt,
// the projected-height rule); src/ui.trends.test.ts runs them against the engine and
// asserts agreement to 1e-12 relative. Change one, change the other.
//
// Nothing here is a fitted number: A and B of every line arrive from /api/model
// (trends.fits for Live refit, published.trends.lines for Published). The constants
// are definitions: the clock origin, 144 blocks a day, the subsidy schedule.
//
// Heights: a day up to the fit's last observation uses the stored height of that
// day (the /api/heights map); a later day is the fit's last height plus 144 blocks
// per whole day after it — the same rule the server uses for the tables.
//
// LINES is the one list of the six trend lines (key, trend, quantity, label, style);
// the chart, the legend, the readouts and the help all derive from it.
//
// Template-literal safety: String.raw literal, ES5 only, NO backticks and NO
// dollar-brace runs.
//
// Marker: PLTRENDS_MATH

export const TRENDS_JS: string = String.raw`/* PLTRENDS_MATH */
var TR = (function () {
  var DAY = 86400000;
  var ORIGIN = Date.UTC(2009, 0, 3);   // calendar day 1
  var BLOCKS_PER_DAY = 144;
  var ERA = 210000, SUBSIDY = 50;
  // Calendar solid, blocktime dashed; price x coins lighter and dotted (dash-dot on
  // the blocktime clock). Blue = calendar, orange = blocktime, on both quantities.
  var LINES = [
    { key: "trPc", trend: "priceCalendar", q: "price", name: "Calendar trend", color: "#60A5FA", dash: [], w: 2, def: true },
    { key: "trPb", trend: "priceBlocktime", q: "price", name: "Blocktime trend", color: "#FF9F43", dash: [7, 4], w: 2, def: true },
    { key: "trMc", trend: "marketCapCalendar", q: "marketCap", name: "Market cap trend, calendar", color: "#60A5FA", dash: [], w: 2, def: true },
    { key: "trMb", trend: "marketCapBlocktime", q: "marketCap", name: "Market cap trend, blocktime", color: "#FF9F43", dash: [7, 4], w: 2, def: true },
    { key: "trXc", trend: "priceCoinsCalendar", q: "marketCap", name: "Price x coins, calendar", color: "#BFDBFE", dash: [2, 3], w: 1.4, def: true },
    { key: "trXb", trend: "priceCoinsBlocktime", q: "marketCap", name: "Price x coins, blocktime", color: "#FED7AA", dash: [6, 3, 1.5, 3], w: 1.4, def: true }
  ];
  var BY_KEY = {}, BY_TREND = {};
  (function () { for (var i = 0; i < LINES.length; i++) { BY_KEY[LINES[i].key] = LINES[i]; BY_TREND[LINES[i].trend] = LINES[i]; } })();
  var FIT_KEYS = ["priceCalendar", "priceBlocktime", "marketCapCalendar", "marketCapBlocktime"];

  function isNum(v) { return typeof v === "number" && isFinite(v); }
  // BTC issued by blocks 0..h (genesis included), closed form (src/trends.ts coinsAt).
  function coinsAt(h) {
    if (!isNum(h)) return NaN;
    var n = Math.floor(h) + 1;
    if (n <= 0) return 0;
    var k = Math.floor(n / ERA), r = n - k * ERA, half = Math.pow(2, -k);
    return ERA * 2 * SUBSIDY * (1 - half) + r * SUBSIDY * half;
  }
  // Calendar clock 1 + days since 2009-01-03 (continuous between midnights, so a
  // drawn line is smooth; exactly 1 + d at 00:00 UTC of a day).
  function calendarX(ms) { return 1 + (ms - ORIGIN) / DAY; }
  function blocktimeX(h) { return 1 + h / BLOCKS_PER_DAY; }
  function usesHeight(trend) { return trend !== "priceCalendar" && trend !== "marketCapCalendar"; }
  function pow(p, x) { return x > 0 ? p.A * Math.pow(x, p.B) : NaN; }
  // A trend's value at time ms and height h (h only for blocktime and x coins).
  function valueAt(set, trend, ms, h) {
    var P = set.params;
    switch (trend) {
      case "priceCalendar": return pow(P.priceCalendar, calendarX(ms));
      case "priceBlocktime": return pow(P.priceBlocktime, blocktimeX(h));
      case "priceCoinsCalendar": return pow(P.priceCalendar, calendarX(ms)) * coinsAt(h);
      case "priceCoinsBlocktime": return pow(P.priceBlocktime, blocktimeX(h)) * coinsAt(h);
      case "marketCapCalendar": return pow(P.marketCapCalendar, calendarX(ms));
      case "marketCapBlocktime": return pow(P.marketCapBlocktime, blocktimeX(h));
    }
    return NaN;
  }
  // Height for the UTC day containing ms: the stored one up to the fit's last day,
  // then lastH + 144 per whole day. NaN without one (before the stored series).
  function heightFor(set, hm, ms) {
    if (!isNum(ms)) return NaN;
    var d = Math.floor((ms - set.lastMs) / DAY);
    if (d > 0) return set.lastH + BLOCKS_PER_DAY * d;
    if (d === 0) return set.lastH;
    var hi = RF.heightInfo(hm, ms);
    return hi && !hi.est ? hi.h : NaN;
  }
  // A line's value at ms (looks the height up when the trend needs one).
  function lineAt(set, hm, key, ms) {
    var L = BY_KEY[key];
    if (!L) return NaN;
    return valueAt(set, L.trend, ms, usesHeight(L.trend) ? heightFor(set, hm, ms) : NaN);
  }
  // {A, B} pairs from a block whose entries carry A and B ({fits} for Live, {lines}
  // for Published); null unless all four are finite with A > 0.
  function readParams(src) {
    if (!src || typeof src !== "object") return null;
    var out = {};
    for (var i = 0; i < FIT_KEYS.length; i++) {
      var p = src[FIT_KEYS[i]];
      if (!p || !isNum(p.A) || !(p.A > 0) || !isNum(p.B)) return null;
      out[FIT_KEYS[i]] = { A: p.A, B: p.B };
    }
    return out;
  }
  // The set the chart and the page evaluate: params plus the anchor's last day.
  function makeSet(params, anchor) {
    if (!params || !anchor || !anchor.last) return null;
    var lastMs = RF.dayMs(anchor.last.date);
    if (!isNum(lastMs) || !isNum(anchor.last.h)) return null;
    return { params: params, lastMs: lastMs, lastDate: anchor.last.date, lastH: anchor.last.h };
  }

  return {
    LINES: LINES, BY_KEY: BY_KEY, BY_TREND: BY_TREND, FIT_KEYS: FIT_KEYS,
    coinsAt: coinsAt, calendarX: calendarX, blocktimeX: blocktimeX, usesHeight: usesHeight,
    valueAt: valueAt, heightFor: heightFor, lineAt: lineAt, readParams: readParams, makeSet: makeSet
  };
})();
`;
