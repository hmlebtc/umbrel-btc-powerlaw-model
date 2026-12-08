"""Generate src/fixtures/trendsGolden.ts from the trends reference's golden JSON.

Usage:
  python3 -I scripts/reference/trends_reference.py fixture . trends_golden.json
  python3 -I scripts/gen_trends_golden_ts.py trends_golden.json src/fixtures/trendsGolden.ts

INPUT: the JSON written by scripts/reference/trends_reference.py (numpy/scipy) on the
fixture-era input (the app's HISTORY_FIXTURE prices joined with the bundled block-count
snapshot, h = running sum - 5). The JSON is not stored in the repo; its sha256 is recorded
in the generated header. Only EXPECTED values are written (not the 5,806-row input: the
test rebuilds it from the app's own fixtures and checks the `input` checksum first).

Floats are emitted with Python repr (shortest round-trip), so every number in the TS file
parses to the identical IEEE double the reference produced.
"""
import hashlib
import json
import sys


def js(v):
    return json.dumps(v, allow_nan=False)


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    raw = open(sys.argv[1], "rb").read()
    sha = hashlib.sha256(raw).hexdigest()
    G = json.loads(raw)
    out = []
    w = out.append
    w("/**")
    w(" * Golden expected values for the power trends engine tests (src/trends.test.ts).")
    w(" *")
    w(" * SOURCE   : trends_golden.json (sha256 %s)," % sha)
    w(" *            produced by scripts/reference/trends_reference.py (numpy/scipy) on the fixture-era input.")
    w(" * GENERATED: by scripts/gen_trends_golden_ts.py. Do not edit by hand.")
    w(" *")
    w(" * TEST DATA ONLY. The 5,806-row input is not copied here: the test rebuilds it from")
    w(" * HISTORY_FIXTURE + blockCountsFromSnapshot() (h = running sum - 5) and checks `input` first.")
    w(" * Floats are Python repr (shortest round-trip): each literal is the reference's exact double.")
    w(" */")
    w("")
    w("export const TRENDS_GOLDEN = {")
    inp = G["input"]
    w("  input: { count: %s, firstDate: %s, lastDate: %s, firstH: %s, lastH: %s, sumH: %s, sumUsd: %s }," % (
        js(inp["count"]), js(inp["first_date"]), js(inp["last_date"]), js(inp["first_h"]), js(inp["last_h"]),
        js(inp["sum_h"]), js(inp["sum_usd"])))
    w("  fits: {")
    for k, f in G["fits"].items():
        w("    %s: { A: %s, lnA: %s, B: %s, r2: %s, rmse: %s, bias: %s, n: %s }," % (
            k, js(f["A"]), js(f["lnA"]), js(f["B"]), js(f["r2"]), js(f["rmse"]), js(f["bias"]), js(f["n"])))
    w("  },")
    w("  dm: {")
    for k, d in G["dm"].items():
        w("    %s: { statistic: %s, pValue: %s, bandwidth: %s, rho: %s, meanLossDiff: %s, n: %s }," % (
            k, js(d["statistic"]), js(d["pValue"]), js(d["bandwidth"]), js(d["rho"]), js(d["meanLossDiff"]), js(d["n"])))
    w("  },")
    a = G["anchor"]
    pt = lambda p: "null" if p is None else "{ date: %s, h: %s, usd: %s }" % (js(p[0]), js(p[1]), js(p[2]))
    w("  anchor: {")
    w("    first: %s," % pt(a["first"]))
    w("    last: %s," % pt(a["last"]))
    w("    yearBefore: %s," % pt(a["year_before"]))
    w("    yearAgo: { date: %s, h: %s }," % (js(a["year_ago"][0]), js(a["year_ago"][1])))
    w("  },")
    w("  /** Statistics-table values per row key (null = not defined for the row). */")
    w("  rows: {")
    for k, r in G["rows"].items():
        w("    %s: { %s }," % (k, ", ".join("%s: %s" % (kk, js(v)) for kk, v in r.items())))
    w("  } as Record<string, Record<string, number | null>>,")
    w("  projections: {")
    w("    columns: [")
    for c in G["projections"]["columns"]:
        w("      { years: %s, date: %s, h: %s }," % (js(c["years"]), js(c["date"]), js(c["h"])))
    w("    ],")
    w("    rows: {")
    for k, v in G["projections"]["rows"].items():
        w("      %s: %s," % (k, js(v)))
    w("    } as Record<string, number[]>,")
    w("  },")
    w("  /** coins(h) by brute-force era summation, keyed by h. */")
    w("  coins: %s as Record<string, number>," % js(G["coins_probe"]))
    w("} as const;")
    w("")
    open(sys.argv[2], "w").write("\n".join(out))
    print("wrote", sys.argv[2])


if __name__ == "__main__":
    main()
