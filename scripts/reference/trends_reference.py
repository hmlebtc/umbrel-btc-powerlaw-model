# REFERENCE IMPLEMENTATION (not used at runtime).
#
# The Python implementation the TypeScript engine in src/trends.ts is validated
# against (v0.5.0 "Trends" mode, after Porkopolis Economics' power trend page; an
# independent re-implementation). src/fixtures/trendsGolden.ts holds the numbers it
# produced on the fixture-era input. Needs numpy and scipy (`python3 -I`); the app
# itself has no Python or npm runtime dependencies and this directory is excluded
# from the Docker image.
"""Reference implementation of the six power trends, their statistics, the
Diebold-Mariano comparison and the projections.

Definitions (exact):
  d(date)   = whole UTC days since 2009-01-03
  calendar  : x = 1 + d
  blocktime : x = 1 + h/144   (h = true chain height at the end of the UTC day;
              after the last observation h = h_last + 144 * days after it)
  coins(h)  = sum over blocks 0..h of 50 / 2^floor(i/210000)  (genesis included)
  fits      : OLS of ln y on ln x (numpy.polyfit), y > 0; R2 = 1 - SSE/SST,
              RMSE = sqrt(mean e^2), bias = mean e (natural-log units)
  data TTM  : against the close 365 days earlier, else the nearest earlier one; null when
              that one is more than 7 days before the 365-day target
  DM        : d = e_cal^2 - e_blk^2; Bartlett LRV with the Andrews (1991) AR(1)
              bandwidth L = 1.1447 (alpha1 n)^(1/3), capped at n-1; two-sided normal p.

Usage:
  python3 -I scripts/reference/trends_reference.py fixture <repo> <out.json>
      golden values on the fixture-era input (the app's HISTORY_FIXTURE prices joined
      with the bundled block-count snapshot, h = running sum - 5, exactly as the
      Refraction golden test builds its input)
  python3 -I scripts/reference/trends_reference.py csv <date,h,price csv> <out.json>
      the same on any daily CSV (local cross-checks only)
"""
import datetime as _dt
import json
import math
import re
import sys

import numpy as np
from scipy import stats as _stats

ORIGIN = _dt.date(2009, 1, 3)
BPD = 144
ERA = 210000
YEARS = [1, 2, 3, 4, 5, 10, 15, 20]
FIXED = "2050-12-31"
H_OFFSET = -5
TTM_MAX_GAP_DAYS = 7


def d_of(s):
    return (_dt.date.fromisoformat(s) - ORIGIN).days


def add_days(s, n):
    return (_dt.date.fromisoformat(s) + _dt.timedelta(days=n)).isoformat()


def days_between(a, b):
    return (_dt.date.fromisoformat(b) - _dt.date.fromisoformat(a)).days


def add_years(s, n):
    d = _dt.date.fromisoformat(s)
    y = d.year + n
    day = d.day
    while True:
        try:
            return _dt.date(y, d.month, day).isoformat()
        except ValueError:
            day -= 1


def coins(h):
    """Brute-force-equivalent era sum (not the closed form used in TS)."""
    n = int(math.floor(h)) + 1
    if n <= 0:
        return 0.0
    s = 0.0
    era = 0
    while n > 0 and era < 64:
        k = min(n, ERA)
        s += k * (50.0 / 2 ** era)
        n -= k
        era += 1
    return s


def ols(x, y):
    lx, ly = np.log(np.asarray(x, float)), np.log(np.asarray(y, float))
    B, a = np.polyfit(lx, ly, 1)
    e = ly - (a + B * lx)
    sst = float(np.sum((ly - ly.mean()) ** 2))
    return dict(A=float(math.exp(a)), lnA=float(a), B=float(B), r2=float(1 - np.sum(e ** 2) / sst),
                rmse=float(math.sqrt(np.mean(e ** 2))), bias=float(e.mean()), n=int(len(x)), e=e)


def dm(e1, e2):
    d = np.asarray(e1) ** 2 - np.asarray(e2) ** 2
    n = len(d)
    u = d - d.mean()
    rho = float((u[1:] @ u[:-1]) / (u[:-1] @ u[:-1]))
    a1 = 4 * rho ** 2 / ((1 - rho) ** 2 * (1 + rho) ** 2)
    L = min(n - 1, 1.1447 * (a1 * n) ** (1 / 3))
    v = float(u @ u / n)
    for k in range(1, int(L) + 1):
        v += 2 * (1 - k / (L + 1)) * float(u[k:] @ u[:-k]) / n
    s = float(d.mean() / math.sqrt(v / n))
    return dict(statistic=s, pValue=float(2 * _stats.norm.sf(abs(s))), bandwidth=float(L), rho=rho,
                meanLossDiff=float(d.mean()), n=n)


def power(A, B, x):
    return A * x ** B


def trend_value(P, key, date, h):
    xc = 1 + d_of(date)
    xb = 1 + h / BPD
    if key == "priceCalendar":
        return power(*P["priceCalendar"], xc)
    if key == "priceBlocktime":
        return power(*P["priceBlocktime"], xb)
    if key == "priceCoinsCalendar":
        return power(*P["priceCalendar"], xc) * coins(h)
    if key == "priceCoinsBlocktime":
        return power(*P["priceBlocktime"], xb) * coins(h)
    if key == "marketCapCalendar":
        return power(*P["marketCapCalendar"], xc)
    if key == "marketCapBlocktime":
        return power(*P["marketCapBlocktime"], xb)
    raise KeyError(key)


TREND_KEYS = ["priceCalendar", "priceBlocktime", "priceCoinsCalendar", "priceCoinsBlocktime",
              "marketCapCalendar", "marketCapBlocktime"]


def height_on(dates, hs, date):
    if date < dates[0] or date > dates[-1]:
        return None
    i = int(np.searchsorted(np.array(dates), date))
    if dates[i] == date:
        return float(hs[i])
    a, b = dates[i - 1], dates[i]
    w = days_between(a, date) / days_between(a, b)
    return float(hs[i - 1] + w * (hs[i] - hs[i - 1]))


def run(dates, hs, ps):
    """dates ascending ISO strings, hs heights, ps closes (all > 0)."""
    hs = np.asarray(hs, float)
    ps = np.asarray(ps, float)
    xc = np.array([1 + d_of(s) for s in dates], float)
    xb = 1 + hs / BPD
    S = np.array([coins(h) for h in hs])
    mc = ps * S
    F = {"priceCalendar": ols(xc, ps), "priceBlocktime": ols(xb, ps),
         "marketCapCalendar": ols(xc, mc), "marketCapBlocktime": ols(xb, mc)}
    DM = {"price": dm(F["priceCalendar"]["e"], F["priceBlocktime"]["e"]),
          "marketCap": dm(F["marketCapCalendar"]["e"], F["marketCapBlocktime"]["e"])}
    P = {k: (F[k]["A"], F[k]["B"]) for k in F}
    first, last = (dates[0], float(hs[0]), float(ps[0])), (dates[-1], float(hs[-1]), float(ps[-1]))
    target = add_days(last[0], -365)
    yb = None
    for i in range(len(dates) - 1, -1, -1):
        if dates[i] <= target:
            yb = (dates[i], float(hs[i]), float(ps[i]))
            break
    h_ago = height_on(dates, hs, target)
    span = days_between(first[0], last[0])

    def cagr(a, b):
        return (b / a) ** (365.25 / span) - 1

    rows = {}
    for key, isp in (("priceData", True), ("marketCapData", False)):
        f = first[2] if isp else first[2] * coins(first[1])
        l = last[2] if isp else last[2] * coins(last[1])
        y = (yb[2] if isp else yb[2] * coins(yb[1])) if yb else None
        cal = trend_value(P, "priceCalendar" if isp else "marketCapCalendar", last[0], last[1])
        # data-row TTM only when the observation used is within 7 days of the 365-day target
        ok = yb is not None and days_between(yb[0], target) <= TTM_MAX_GAP_DAYS
        rows[key] = dict(firstValue=f, lastValue=l, multiple=l / cal, cagr=cagr(f, l),
                         ttm=(l / y - 1) if (y and ok) else None)
    for key in TREND_KEYS:
        f = trend_value(P, key, first[0], first[1])
        l = trend_value(P, key, last[0], last[1])
        a = trend_value(P, key, target, h_ago) if h_ago is not None else None
        ttm = (l / a - 1) if a else None
        rows[key] = dict(firstValue=f, lastValue=l, cagr=cagr(f, l), ttm=ttm,
                         doublingYears=(math.log(2) / math.log(1 + ttm)) if ttm and ttm > 0 else None)
    for k in F:
        rows[k]["doublingTimeGrowth"] = 2 ** (1 / F[k]["B"]) - 1
    cols = [(y, add_years(last[0], y)) for y in YEARS] + [(None, FIXED)]
    proj_cols = [dict(years=y, date=dt, h=last[1] + BPD * days_between(last[0], dt)) for y, dt in cols]
    proj = {k: [trend_value(P, k, c["date"], c["h"]) for c in proj_cols] for k in TREND_KEYS}
    out_fits = {k: {kk: v for kk, v in F[k].items() if kk != "e"} for k in F}
    return dict(
        input=dict(count=len(dates), first_date=dates[0], last_date=dates[-1], first_h=float(hs[0]),
                   last_h=float(hs[-1]), sum_h=float(hs.sum()), sum_usd=float(ps.sum())),
        fits=out_fits, dm=DM,
        anchor=dict(first=first, last=last, year_before=yb, year_ago=[target, h_ago]),
        rows=rows, projections=dict(columns=proj_cols, rows=proj),
        coins_probe={str(h): coins(h) for h in [0, 1, 209999, 210000, 419999, 420000, 57093, 978943, 979214, 6929999, 6930000]},
    )


# ----------------------------------------------------------------------------- loaders (data only)
def load_fixture_era(repo):
    """The fixture-era input, built exactly as src/refraction.test.ts and src/trends.test.ts do:
    prices from src/fixtures/history.ts (MARKET_PRICE_VALUES, usd > 0), h = running sum of the
    raw DAILY_BLOCK_COUNTS of src/fixtures/heights.ts through that date + H_OFFSET. Both files
    are read as DATA (regex), never executed."""
    txt = open(repo + "/src/fixtures/heights.ts").read()
    start = re.search(r"HEIGHTS_START_DATE\s*=\s*'(\d{4}-\d{2}-\d{2})'", txt).group(1)
    i = txt.index("DAILY_BLOCK_COUNTS")
    i = txt.index("[", txt.index("=", i))
    j = txt.index("];", i)
    counts = [int(v) for v in re.findall(r"\d+", txt[i:j])]
    cum = {}
    run_ = 0
    s0 = _dt.date.fromisoformat(start)
    for q, c in enumerate(counts):
        run_ += c
        cum[(s0 + _dt.timedelta(days=q)).isoformat()] = run_ + H_OFFSET
    ftxt = open(repo + "/src/fixtures/history.ts").read()
    a = ftxt.index("MARKET_PRICE_VALUES")
    b = ftxt.index("];", a)
    rows = []
    for m in re.finditer(r"\[\s*(\d{9,11})\s*,\s*([0-9.eE+-]+)\s*\]", ftxt[a:b]):
        v = float(m.group(2))
        if v <= 0:
            continue
        d = _dt.datetime.fromtimestamp(int(m.group(1)), _dt.timezone.utc).date().isoformat()
        rows.append((d, v))
    rows.sort(key=lambda r: r[0])
    dates = [r[0] for r in rows]
    return dates, [cum[d] for d in dates], [r[1] for r in rows]


def load_csv(path):
    dates, hs, ps = [], [], []
    with open(path) as f:
        next(f)
        for line in f:
            p = line.strip().split(",")
            if len(p) < 3 or p[2] == "" or float(p[2]) <= 0:
                continue
            dates.append(p[0]); hs.append(int(p[1])); ps.append(float(p[2]))
    return dates, hs, ps


if __name__ == "__main__":
    if len(sys.argv) != 4 or sys.argv[1] not in ("fixture", "csv"):
        sys.exit(__doc__)
    D = load_fixture_era(sys.argv[2]) if sys.argv[1] == "fixture" else load_csv(sys.argv[2])
    with open(sys.argv[3], "w") as f:
        json.dump(run(*D), f, indent=1, allow_nan=False)
    print("wrote", sys.argv[3])
