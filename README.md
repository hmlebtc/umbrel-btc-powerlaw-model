<img src="assets/icon-512.png" alt="BTC Power Law Model icon" width="96" height="96">

# BTC Power Law Model

An [Umbrel](https://umbrel.com/) app that keeps a Bitcoin power-law model - `price = A * t^n`, where `t`
is days since the genesis block (2009-01-03 UTC) - continuously refit against the freshest data it can
find, and charts it the way [porkopolis.io/thechart](https://porkopolis.io/thechart) does: a power
regression plus individually toggleable residual-percentile lines, projected out to 2045. In the default Live mode nothing about the
fitted curve is hard-coded - every coefficient, band, and milestone the dashboard shows is recomputed from
data each time the model refits. Since v0.3.0 a **Values** switch can instead show each model's published,
fixed numbers; those live in exactly one file, `src/published.ts`, which Live never reads (see
[Live and published values](#live-and-published-values)). The published values you may have seen elsewhere
(exponent `n` around 5.7, `R²` around 0.95) otherwise appear here only as test-tolerance corridors and in this
README's prose, never as defaults the app falls back to. Every readout tile, chart, and settings field also
carries a built-in explainer (small (i) buttons and a collapsible "What am I looking at?" chart panel) that
spells out in plain English what the number means and where it comes from, without leaving the dashboard.

Since v0.2.0 the app also offers a second model, **Refraction** (by Plan C, [@TheRealPlanC](https://x.com/TheRealPlanC)
on X), which measures time in blocks mined instead of calendar days and draws a percentile fan that bends
toward a fixed anchor line as the chain grows. A **Model: Power law | Refraction** switch on the chart flips the
whole page between the two; power-law mode is unchanged from v0.1.8. See [The Refraction model](#the-refraction-model). Since v0.3.0 a
**Values: Live refit | Published** switch next to it chooses between the app's own refit (the default) and
the models' published constants; see [Live and published values](#live-and-published-values). Since v0.4.0
the Refraction view (Live refit) adds a record-low line and a walk-forward stress line under the 0.1% floor;
see [Record low and stress lines](#record-low-and-stress-lines). Since v0.5.0 a third mode, **Trends**, shows
six power trends of price and market cap on a calendar clock and a block-height clock, with a fit-statistics
table and a projections table, after Porkopolis Economics' power trend page (an independent re-implementation);
see [Trends](#trends). With Values set to Published, the power law now shows Porkopolis Economics' calendar
price trend; it replaces the set shown by v0.3.0 and v0.4.0.

## The model

On every fit, the app takes every stored daily USD closing price (plus, optionally, a live spot price
standing in for today - see [How updating works](#how-updating-works)) and runs an ordinary-least-squares
regression of `log10(price)` on `log10(t)`. The slope is the exponent `n`, the intercept is `log10(A)`,
and `R²` and the residual standard deviation `sigma` fall out of the same fit. Everything the dashboard
shows - fair value, deviation percent, current quantile, the milestone dates, the projection - is derived
from those few numbers at fit time.

**The epoch anchor (2009-01-03, the genesis block) is fixed in the code and is never configurable.** This
isn't an oversight: the fitted `(A, n)` pair is only meaningful relative to the epoch it was fit against,
because `n` is *origin-sensitive* - shift the zero point of `t` by even a few hundred days and the
best-fit exponent moves meaningfully, since you're now fitting a different curve through the same points.
Letting the epoch be a setting would silently invalidate every fit history entry and every published
`n ≈ 5.7`-style comparison the moment someone nudged it. Anchoring it to the one date that actually means
something for Bitcoin (the chain's own start) is the only anchor that doesn't need a disclaimer of its
own.

Bands are drawn as thirteen individually toggleable percentile **lines** rather than fixed pairs, colored
cool-to-hot as they move away from the median. Four are on by default - 2.5% and 97.5% (red `#F44336`) and
16.5% and 83.5% (blue `#03A9F4`) - and a "More bands" legend expander reveals nine more, all off by
default: 0.01% and 99.99% (magenta `#E91E63`, the outermost envelope - see below), 0.5% and 99.5% (purple
`#AB47BC`, the near-never-breached band), 10% and 90% (orange `#FF9800`), 25% and 75% (teal `#26A69A`), and
the 50% median (grey `#9E9E9E`, dashed). Clicking any legend chip shows or hides that single line - on the
chart, in the tooltip, and in the oscillator's guide lines.

The two outermost lines, 0.01% and 99.99%, are a special case worth calling out on their own: with roughly
5,800 daily points behind the fit, a percentile that fine is below the data's own resolution - one point in
~5,800 is about 0.017%, coarser than 0.01%. In practice that means these two lines land at, or a hair
inside, the single lowest and single highest price ever recorded in the series - the same role porkopolis's
own **Q0 (minimum)** and **Q100 (maximum)** lines play on their chart, just built the same non-degenerate
way as every other percentile here (an interpolated order statistic in the two parallel-band modes, a
regressed-then-rearranged line in quantile-regression mode) rather than a literal min/max lookup. Because
each is effectively anchored by a small handful of the most extreme single days across fifteen-plus years -
one crash, one blow-off top - they're far more sensitive to individual events than any other line on the
chart. Treat them as reference rails marking the historical floor and ceiling, not as statistically
meaningful bands, which is why they ship off by default.

Three ways of computing those percentiles are supported. `fullSample` and `pointInTime` both draw the same
kind of line - "price has historically closed below this line X% of the time" - and only differ in how
history is scored; `quantileRegression` is different in kind (see below):

- **`fullSample`** - every day in history is compared against *today's* trend line. Simple, but it judges,
  say, 2011's prices against a curve fitted on everything through today - hindsight. Because the early
  years sit far from today's line, the extreme percentiles stretch wider: higher tops, lower floors.
- **`pointInTime`** (the default) - mirrors the point-in-time methodology porkopolis.io switched its chart
  to in January 2025: each day is compared only against the trend as it was fitted using data available up
  to that day (once at least 730 prior days exist, via an O(1)-updatable expanding-window regression) -
  what the model would actually have said at the time, with no hindsight. The extreme percentiles,
  especially the upper ones, come out tighter.
- **`quantileRegression`** - mirrors the methodology porkopolis.io has since moved on to (their site now
  describes the shown percentiles as coming from "a pure quantile regression"). Instead of scoring
  residuals around one shared trend, each percentile line is **its own regression**, fitted directly to
  `log10(price)` against `log10(t)` with its own slope, minimizing pinball loss rather than squared error
  (an iteratively-reweighted least-squares solve, converging deterministically from the OLS fit). Because
  every Bitcoin cycle so far has swung less far from trend, relative to trend, than the one before it, the
  extreme lines' slopes come out shallower than the trend's own - so instead of running parallel to the
  trend forever, the whole band **funnel narrows** as time passes: porkopolis's own published lines go from
  roughly 10x/43x the trend early on to roughly 1.1x/2.2x by today. Because thirteen independently-fitted
  lines can mathematically cross each other at some `t` even when none of them cross *near* the data, every
  consumer of this mode - chart, tooltip, oscillator guides, year-end table, CSV export - evaluates the
  thirteen fitted lines at each point in time and then applies **monotone rearrangement**
  (Chernozhukov-Fernández-Val-Galichon): sort the thirteen values and reassign them to the percentile ladder
  in ascending order. That guarantees the displayed lines never cross, at any `t`, past, present, or out to
  the projection horizon.

Practical effect on the projections: `fullSample` paints the **widest** funnel around the trend (hindsight
stretches the extremes); `pointInTime` is **tighter**; `quantileRegression` is different in kind - its
funnel **narrows over time**, so far-future ceilings sit much closer to trend and floors much higher than
either of the other two modes would draw. That difference is also the honest trade-off between them: the
two parallel-band modes assume Bitcoin's price stays about as volatile, *relative to trend*, as it has been
across its whole history; the narrowing funnel instead assumes the calming trend of the last four halving
cycles keeps continuing - and four cycles is a small number of data points to be extrapolating a trend
*of* a trend from. Neither family is a prediction; both describe how far price has historically wandered
from a fitted curve, nothing more.

On the chart itself, a left-drag now **pans** the visible time window (the cursor turns into a grab hand)
instead of selecting a zoom range - hold **Shift** while dragging for the old range-select-to-zoom behavior,
still with a visible selection rectangle. Scrolling zooms in and out centered on the cursor, and a
double-click resets to the default view; a single-finger drag on touch devices pans the same way
(pinch-to-zoom isn't implemented yet). A drag shorter than about 4 pixels is treated as a click rather than
a pan, so double-clicking still works reliably and panning never eats an accidental small movement.

Alongside the chart, a collapsible **year-end model table** lists every calendar year from 2010 through the
configured projection end year. Its columns are fixed - **Year | Actual close | 0.01% | 2.5% | 16.5% | Trend
| 83.5% | 97.5%** - regardless of which lines the chart legend currently shows: the actual stored closing
price where one exists (the current year is marked as still in progress), next to the current fit's floor
rail, its default percentile lines and its trend at that year's December 31st. All of it is computed
client-side from the same `(a, n, bandOffsets)` - or, in `quantileRegression` mode, the same rearranged band
lines - that the chart uses, so the whole table shifts in step with every refit. The leading **0.01%** column
is the model's floor rail: the level only a couple of days in Bitcoin's whole history have ever closed below.
A model fitted before that line existed (any record written by a version earlier than 0.1.7) simply shows a
dash in that column until the next refit. Years past ~2040 are muted in the table for the same
validity-horizon reason the chart hatches them. The main chart itself is bigger by default (a
viewport-responsive height and a wider page container on large screens) to give the fuller band fan room to
breathe.

The table has two view modes, switched with a **Price | My holdings** toggle in its header. Price mode shows
the raw USD figures described above; **My holdings** mode instead multiplies every value - the actual close
and every visible model line - by a BTC amount you enter, so the table reads in the currency of *your* stack
rather than dollars-per-coin. Enter one **BTC held** amount that applies to every year, or override
individual years in the per-row **BTC** column if you plan to keep accumulating over time (a blank row falls
back to the global amount). **Holdings amounts are stored only in this app's own `settings.json`, on your
own Umbrel, behind its login - they are never sent anywhere else.** Unlike every other setting in the
[configuration reference](#configuration-reference) below, holdings deliberately has **no** `BPL_*`
environment-variable seed, because it's personal data you type into the dashboard, not deployment
configuration. This is a what-if illustration of relative outcomes, not financial advice.

In both view modes, only the **actual close** cell (the **actual value** cell in holdings mode) is tinted:
**green** (`#42A04C`) when that year finished at or above the trend line, and **red** (`#EF5350`) when it
finished below - the same above-or-below-trend read as the Deviation tile, year by year. The model and band
columns are plain, untinted text. The comparison is date-fair: a past year compares its December 31st close
to the trend at December 31st, while the year still in progress compares its latest close to the trend at
*that same date* rather than year-end, so a mid-year tint is never skewed. Holdings mode compares the same
underlying prices (scaling both sides by the same BTC amount doesn't change which side is bigger), so the
tinting is identical between the two views. Future years are never tinted.

An **Export CSV** button in the table header downloads the whole table as an Excel-ready CSV, generated
entirely in your browser (no server round-trip): UTF-8 with a byte-order mark and CRLF line endings, named
`btc-powerlaw-year-end_<fit date>.csv`. The export is a *superset* of the on-screen columns - it includes
**every** percentile line present in the current fit (0.01% through 99.99%), not just the default four, with
`Trend` as the last column. Values are raw numbers with no currency symbols or thousand separators (prices to
two decimals, BTC amounts to up to eight), so they drop straight into a spreadsheet; in **My holdings** mode
it exports your per-year BTC amounts and their values instead of prices.

## The Refraction model

**Independent re-implementation.** The Refraction model was designed by Plan C
([@TheRealPlanC](https://x.com/TheRealPlanC) on X). This app implements it independently from the
published description and tables, and refits it from data; it is not affiliated with, endorsed by, or
reviewed by its author, and any error here is this app's, not his. The explanations below are in this
README's own words, not his.

**Protocol time instead of calendar time.** The power-law model above measures time in days since genesis.
Refraction measures it in **block height** `h` - how many blocks the chain has mined by the close in
question. Blocks arrive on average every ten minutes but not on a fixed schedule, so the same calendar
span can hold more or fewer blocks; the model treats the chain's own clock as the one that matters. The
fit is done against `log10(h)`, and every logarithm below is base 10. For dates beyond the data, the height
is projected forward at 144 blocks per calendar day, a fixed model-definition constant.

**The anchor, the decay, and the percentile lines.** With `P` the daily close in USD:

- The **anchor** is the 5th-percentile line: `log A(h) = b0 + b1 * log h`. It is a straight line in log-log
  space, a power law in block height, and it never bends. On the chart it is labelled as the anchor; price
  has closed below it on about 5% of days by construction.
- The **decay** is `S(h) = 1 - tanh(c * h / 200000) ^ alpha`. It starts near 1 and falls toward 0 as the
  chain grows. `alpha = 5/4` is part of the model's definition ("set", not fitted); `c` is fitted.
- A percentile line **above** the anchor (`q > 5`) sits at `log(P_q / A) = z_q * S(h)`. As `S` falls the
  line is pulled down toward the anchor, so the upper part of the fan narrows over time - the "refraction".
- A percentile line **below** the anchor (`q < 5`) sits at `log(P_q / A) = d_q`, a fixed distance beneath
  it (`d_q` is negative), parallel to the anchor.
- The **50th-percentile line** is what the dashboard calls fair value in this mode.

`z_q` and `d_q` are calibrated for coverage: they are chosen so that a share `q` of all historical closes
lies below line `q`. "Percentile" here means exactly that and nothing more - "price has closed below this
line on X% of days" - and the dashboard draws nine lines: 0.1, 1, 5, 15, 25, 50, 75, 95 and 99.9.

**How it is fitted, in plain words.** Nothing about the curve is pinned to published numbers; the whole thing
is refit from the stored data on every refit, in order:

1. **Inputs.** Completed daily closes only (never today's provisional point), each paired with the true chain
   height of the last block mined that UTC day.
2. **Anchor.** An exact 5th-percentile (tau = 0.05) linear quantile regression of `log P` on `log h` - an
   exact search, not an iterative approximation, which isn't accurate enough here.
3. **Decay constant `c`.** With the anchor fixed, `c` is the value that best fits the 99.9th-percentile
   line (minimising the tau = 0.999 pinball loss). The search is a fixed, deterministic grid down to
   `1e-8`, because that loss is very flat near its minimum while the published tables only reproduce when `c`
   is right to about seven decimal places.
4. **Calibration.** The offsets `d_q` and `z_q` are empirical quantiles of the residuals over all closes
   (Hyndman-Fan type 8 interpolation).

The steps run in this fixed order with no iteration between them, and two runs on the same data give
bit-identical results. One fit takes roughly 0.3 seconds on a desktop CPU.

**Why refit instead of pinning the author's numbers.** The same reason as the power-law side: in Live mode no
fitted coefficient is hard-coded (the author's published constants are available separately, in Published
mode - see [Live and published values](#live-and-published-values)). The parameters move as data accumulates - for example `c` is about
0.175 when fitted on data to the end of 2022 and about 0.197 on data to November 2026 - so a pinned value would
quietly go stale, and a refit lets the dashboard show how the model actually changes as the chain grows.

**How closely it tracks the published tables.** Refit from scratch on Coin Metrics daily closes with true
block heights, the engine reproduces every cell of the author's published tables for the closes of 24 and 25
November 2026 to within $0.50 (41 of 41 cells). On the 24 November dataset (5,974 closes from 2010-07-18) it
fits `b0 = -29.4454`, `b1 = 5.7220`, `c = 0.19682`, against his published -29.445 / 5.722 / 0.1968. Those
published values appear in this repo only in tests, in this prose and in `src/published.ts`, which only
Published mode reads - never as Live defaults.

**Which prices the fit uses.** When Coin Metrics daily closes are stored, the fit uses those - the author's
own series, which is why the app can track his tables so closely. If they are unavailable, the fit falls back
to the app's own canonical price series (see [Data sources](#data-sources)) joined to heights by date, and the
dashboard says which series was used. The two series differ slightly, and the difference is not uniform: on 24
November 2026 the fallback measured 0.3% below his 50th-percentile line, 1.4% above his 0.1th, and 4.7% below
his 99.9th - so the fallback is fine for the middle of the fan and moves the top line by several percent.

**Switching models.** Use the **Model: Power law | Refraction | Trends** pills at the start of the chart's control
row, or the **Model** select in the Settings drawer; both read and write the same server-side `model`
setting, so the choice follows you across devices. Changing it never triggers a refit - all models are
fitted on every refit. If there is no Refraction fit yet (for example, too few usable closes or no height
data), the Refraction pill is disabled, with the reason on hover, and the page stays in power-law mode. In
Refraction mode the whole page follows the switch:

- **Chart:** the price line is unchanged; filled bands run between the 0.1-15, 15-50, 50-75, 75-95 and
  95-99.9 lines, coloured cool to hot. The 0.1, 5, 50, 95 and 99.9 lines are on by default and the others
  sit under "More bands" (1, 15, 25 and 75). The 50% line is drawn as fair value. The tooltip adds block
  height (marked as estimated when projected), deviation from fair value and percentile; a percentile read
  from the stored grid is prefixed with "≈". The corner note names the model, the price series (Coin Metrics
  closes, or the app's own series as a fallback) and the date the fit runs through; when that date is more
  than 3 days behind yesterday a "fit is N days behind" chip appears beside the Model switch. Pan, zoom, X/Y axis modes, range pills,
  halvings and the oscillator keep working, with the oscillator measured against the 50% line.
- **Readouts:** the same nine tiles, redefined for this model - Fair value now, Deviation, Current
  percentile, Floor now (0.1% line), Anchor exponent `b1`, Decay `c`, Top now (99.9% line), Block height
  (live chain tip, or estimated at +144 blocks per day), and Next auto-refit. The same numbers are in
  `/api/status.refraction`, together with `staleDays` and `lastClose` (the last daily close, its exact
  percentile and the fair value at that close).
- **Percentile table** (new, directly under the chart, Refraction mode only): the nine lines for today, one
  year, three years and five years out, headed by the last daily close, its percentile and the fair value
  at that close. "Today" is evaluated at the current block height; each horizon adds
  144 blocks per calendar day to the same date that many years later.
- **Year-end table:** columns Year | Actual close | 0.1% | 5% | 50% | 75% | 95% | 99.9%, each at 31 December,
  with the same "My holdings" mode. **Export CSV** writes Year, Actual close, Block height, Height estimated
  and then every ladder line, named `btc-refraction-year-end_<fit date>.csv`; the power-law CSV is unchanged.
- **Milestones:** fair value on 1 January 2030, 2035, 2040 and 2045, and the date the fair-value line crosses
  $1M. The power-law falsifiability chips are replaced by two taken from the author's own stated break
  conditions: "above the 0.1% floor" (spot at or above the floor line) and "no month below the floor" (fewer
  than 30 consecutive daily closes below it at the end of the series).
- **Words:** the "What am I looking at?" panel and every (i) popover have a Refraction version.

Per-line visibility choices for this mode are stored separately from the power-law band choices. The
chart's data past 2040 is still hatched, but in this mode the note says that the author publishes
five-year projections and anything further out is extrapolation.

## Record low and stress lines

Since 0.4.0 the Refraction view (Values = Live refit) draws two more lines below the 0.1% floor. Neither
is a percentile. Both are parallel to the anchor - `log(P / A) = constant`, like the lines below it - and
both offsets are computed from the data at every refit; no number is hard-coded (`src/published.ts` stays
the only file with fixed model numbers, and Live mode never reads it).

**Record low.** `dMin` = the smallest residual `r = log(P / A(h))` over every close in the fitted sample,
i.e. the deepest daily close on record relative to the anchor. The line is `A(h) * 10^dMin`. The app keeps
the date and USD close that set it. It is recomputed at every refit: a close that falls further below the anchor than any before pulls the line down to it, and the line also shifts slightly whenever the anchor itself is refitted. Because the anchor moves, even which day holds
the record can change at a refit.

**Stress (walk-forward breach test).** Exact definition:

- Constants: spacing **30 days**, horizon **365 days**, minimum training **1461 days**
  (`STRESS_SPACING_DAYS`, `STRESS_HORIZON_DAYS`, `STRESS_MIN_TRAINING_DAYS` in `src/refraction.ts`).
- `D0` = the date of the first close in the fitted sample. Checkpoints `T_k = D0 + (1461 - 1) + 30k`
  calendar days, `k = 0, 1, ...`, for every `T_k` strictly before the date of the last close (so each
  checkpoint has at least one later close). Checkpoints follow calendar dates, not row numbers, so gaps in
  the series do not shift them.
- For each `T_k`: the training set is every close dated on or before `T_k`. Only the anchor is fitted on it
  (the same exact 5th-percentile regression the full fit uses, so it equals the anchor a full fit on that
  subset would give), and `d01_k` is the type-8 quantile at 0.001 of its residuals. No decay search. A
  checkpoint whose training set has fewer than 730 closes is skipped.
- `s_k` = the minimum, over closes `D` with `T_k < date(D) <= T_k + 365 days`, of
  `log P_D - (b0_k + b1_k * log h_D + d01_k)`. A checkpoint whose horizon runs past the end of the data is
  kept and uses the closes available.
- The stress margin is `m = min(0, min_k s_k)`; with no usable checkpoint there is no stress line.
- The stress offset is relative to the full fit's anchor: `dStress = d(0.1%) + m`, and the line is
  `A(h) * 10^dStress`. The app keeps `m`, the checkpoint that set it, the date and USD close of the worst
  observation, the number of checkpoints and the three constants.

In words: the stress line is the 0.1% line lowered by the largest amount by which any past close fell
under a 0.1% line fitted only on the data before it.

**Example** (computed on Coin Metrics data through 2026-12-06, at block height 979,085): the 0.1% line is
$53,384; the record low is $42,871 (set by the 2026-12-05 close of $42,835); the stress line is $37,281
(margin -0.1559 in log10, about 30%, set by the 2015-08-24 close against the line fitted through
2015-04-13). These numbers move at every refit.

**Where they appear.** On the chart as two muted lines - Record low dashed, Stress dotted - with their own
legend toggles; as the last two rows of the percentile table; as the last two columns of the year-end table and of
its CSV export (`Record low`, `Stress`, or `... value` in My holdings mode), so every existing column keeps
its position; and as two readouts under the floor. Over the API they are additive:
`/api/model.refraction.recordLow` (`offset`, `date`, `usd`) and `.stress` (`offset`, `margin`,
`minShortfall`, `checkpointDate`, `worstDate`, `worstUsd`, `checkpoints`, `spacingDays`, `horizonDays`,
`minTrainingDays`; `null` when no checkpoint is usable), and in `/api/status.refraction` the same two blocks
plus `recordLowNow` and `stressNow`, evaluated at the same height as `floorNow`.

**Live refit only.** These are this app's own constructs, not numbers the model's author publishes, so with
Values = Published they are not drawn, tabulated or exported. A `model.json` written by an earlier version
has neither line; the page leaves them out until the next refit after the update.

**Cost.** About 150 anchor-only fits per refit: roughly 0.3-0.5 s on a desktop CPU (more on a Raspberry Pi).
The refit runs them in chunks of 10 checkpoints and yields to the event loop between chunks, so the dashboard
stays responsive. A failure of this test never fails the fit; the stress line is simply omitted.

**Honest caveats.** Both lines are records of what has happened, not guarantees and not forecasts: daily
closes can go lower than either. The record low is set by a single day. The stress margin is the single
worst miss over roughly a decade of checkpoints, so one episode (in the example above, August 2015) decides
it; a different spacing, horizon or training length gives a somewhat different margin, and the three
constants were chosen, not fitted. Both are recomputed from the app's own data at each refit, so they move
when the data does.

## Trends

Since v0.5.0 the **Trends** pill shows six power trends, after Porkopolis Economics' "power trend" page (as
shown on 8 December 2026). This is an independent re-implementation: in Live refit every number is computed by
the app from its own data at each refit; nothing is copied from his page except the Published set (see below).
The app is not affiliated with, endorsed by, or reviewed by Porkopolis Economics, and any error here is this
app's, not his.

**Definitions.**

- Day index `d(date)` = whole UTC days since 2009-01-03.
- Calendar clock: `x = 1 + d` (2009-01-03 is day 1). Blocktime clock: `x = 1 + h / 144`, with `h` the true chain
  height at the end of that UTC day. For a date after the last observation, `h = h_last + 144 x (days after the
  last observation)`.
- Coins outstanding at height `h`: the protocol schedule, the sum over blocks `0..h` of `50 / 2^floor(i / 210000)`
  with the genesis block included, in closed form (`h = 978,943` gives 20,121,700; `h = 57,093` gives 2,854,700).
- Market cap = daily close x coins(h).
- Four fits, each an ordinary least-squares regression of `ln y` on `ln x` over every observation with `y > 0`:
  price on each clock and market cap on each clock, reported as `y = A x^B` with `R² = 1 - SSE/SST`, the error
  `RMSE = sqrt(mean squared residual)` and the bias (mean residual), both in natural-log units and in sample.
- Six trends: the four fits, plus "price x coins" on each clock: that clock's price trend times coins(h) on the
  same date. These two carry the A, B and R² of their price fit and have no error, rank or test of their own.

**Data.** The fits use the same sample as the Refraction model: Coin Metrics daily closes with their true
heights when available, else the app's own daily series joined with the stored heights. If there is no such
sample (no block heights), there is no trends block and the Trends pill says it is not available yet. A model
saved by an earlier version has none either; Trends appears after the first refit following the update, which
the app starts on its own shortly after it starts when it finds a model without trends and stored block heights. A
failure of the trends fit is logged once in Activity and never fails the refit or the other two models.

**Fit statistics table** (eight rows: Price (data); Price power trend, calendar; Price power trend, blocktime;
Power price x coins, calendar; Power price x coins, blocktime; Market cap (data); Market cap power trend,
calendar; Market cap power trend, blocktime). Columns: Fit from (2009-01-03, the clock origin, for trend rows)
and Fit end (the last observation); First date / First value (the first observation; for trend rows the trend
on that date); Last date / Last value; Multiple (data rows: the last value divided by the calendar trend of
the same series on that date); CAGR = `(last / first)^(365.25 / days between) - 1`; TTM = the value on the last
date over the value 365 days earlier, minus 1 (data rows use the observation 365 days earlier, or the nearest
earlier one; when that one is more than 7 days before the 365-day date, the data rows' TTM is left empty); Doubling (trend rows) = `ln 2 / ln(1 + TTM)` in years; Intercept A, Slope B, R², Error (RMSE),
Bias; Error rank (1 of 2 / 2 of 2 within each calendar-vs-blocktime pair, the lower error ranking 1); and the
Diebold-Mariano comparison. Above the table each fit has a caption in his style, ending "the value doubles each
time the time since the fit began grows by p%", with `p = 2^(1/B) - 1`.

**Diebold-Mariano.** For each pair (calendar vs blocktime, same series, same days) the loss differential is
`d_i = e_cal,i^2 - e_blk,i^2` (in-sample log residuals) and the statistic is `mean(d) / sqrt(LRV / n)`, with a
Bartlett-kernel (Newey-West) long-run variance and the Andrews (1991) AR(1) automatic bandwidth
`L = 1.1447 x (alpha1 x n)^(1/3)`, `alpha1 = 4 rho^2 / ((1 - rho)^2 (1 + rho)^2)`, `rho` the lag-1 autocorrelation
of `d`, capped at `n - 1`; the p-value is two-sided from the normal distribution. As in his table, the calendar
row shows the statistic "vs blocktime" and the blocktime row the same number with the sign flipped. **Porkopolis
Economics does not publish his method.** This is a standard form that lands near his figures but not on them:
on Coin Metrics data to 7 December 2026 it gives about 1.30 for price and 1.65 for market cap, where he prints
1.484 and 1.665. His table also prints a second p-value in brackets whose method could not be identified, so
Live shows no bracketed value.

**Projections table** (six rows: price trend calendar and blocktime, price x coins calendar and blocktime, market
cap trend calendar and blocktime). Columns: in 1, 2, 3, 4, 5, 10, 15 and 20 years - the same month and day that
many years after the last observation (29 February falls back to 28 February) - and 31 December 2050. Blocktime
values and coins use the projected height rule above. These are the lines extended, not forecasts.

**Dashboard.** A **Quantity: Price | Market cap** control (remembered per device). Price shows the daily close
with the calendar (solid) and blocktime (dashed) price trends; Market cap shows the daily market cap with the
two market cap trends and the two price x coins lines (lighter, dotted). Legend chips toggle each line; the
tooltip lists the visible lines; the range pills, Date / Log-days X axis, Log / Linear Y axis and halving
markers work as in the other modes. There are no bands, zones or oscillator in this mode, and the cards that
belong to the other two modes (band controls, percentile readouts, milestones, the fit checks, the year-end and
percentile tables, My holdings) are hidden while it is shown. The readouts show the last close, the market cap,
each visible trend today and the multiple. Both tables export full-precision CSV:
`btc-trends-statistics_<fit date>.csv` and `btc-trends-projections_<fit date>.csv` (with `published_2026-12-08`
in place of the fit date in Published mode).

**Live refit on the real data, for reference.** On Coin Metrics daily closes from 18 July 2010 to 7 December 2026
(5,987 closes) the Live fits are about: price calendar `A = 4.86e-17`, `B = 5.629`, `R² = 0.9616`; price blocktime
`A = 1.15e-16`, `B = 5.493`, `R² = 0.9651`; market cap calendar `A = 6.83e-12`, `B = 6.211`, `R² = 0.9656`; market
cap blocktime `A = 1.71e-11`, `B = 6.064`, `R² = 0.9705`. His printed fits are close to these but not equal: his
price history starts on 22 May 2010, Coin Metrics' on 18 July 2010, and the first weeks of a log-log fit weigh
heavily on A and B.

**Published trends.** With Values set to Published, the lines, the projections and the trend rows of the
statistics table use Porkopolis Economics' trends as printed on 8 Dec 2026, evaluated on the app's own dates and
heights (so "last value" is at the app's last observation date). The R², error and Diebold-Mariano cells show
his printed figures, labelled "as printed 8 Dec 2026" (including his bracketed p-values, 0.142 and 0.062); bias,
which he does not print, shows "not published". The data rows (price, market cap) are the app's own data in both
modes. His printed values are price calendar `A = 2.57e-17`, `B = 5.71`, `R² = 0.9613`, error 0.729; price
blocktime `8.60e-17`, `5.53`, `0.9672`, `0.672`; market cap calendar `3.01e-12`, `6.31`, `0.9644`, `0.773`;
market cap blocktime `1.10e-11`, `6.12`, `0.9718`, `0.687`; Diebold-Mariano `+1.484 / -1.484`, p 0.138 [0.142]
for price and `+1.665 / -1.665`, p 0.096 [0.062] for market cap.

Because his printed B values are rounded, the lines use constants back-solved so that they reproduce his printed
table, with the clocks defined above: price calendar `A = 2.56983581e-17`, `B = 5.706917052`; market cap calendar
`A = 3.009181e-12`, `B = 6.310509`; price blocktime `A = 8.5162e-17`, `B = 5.529186`; market cap blocktime
`A = 1.092202e-11`, `B = 6.118487`. The calendar price constants are the solution of a linear program over every
printed calendar price cell ($0.07 on 22 May 2010, $154.35K on 8 Dec 2026 and every projection). Evaluated on his
dates (price from 8 Dec 2026, market cap from 5 Dec 2026) with the app's heights (979,214 on 7 Dec 2026, 978,943
on 5 Dec 2026, 144 blocks a day after), the constants reproduce his printed values and projections within their
rounding except **exactly three cells, each one unit off in the last printed digit**: the 3-year blocktime price
($302.25K against his $302.26K) and the 20-year and 31 Dec 2050 price x coins calendar cells ($232.91T and
$416.56T against his $232.92T and $416.57T). The tests check every cell and name these three. The blocktime
constants do **not** reproduce his printed A (8.60e-17 / 1.10e-11) or his 2010 values, because his block-height
series is not published.

In the app, the Published projection columns are anniversaries of the **app's** last close, and the "Fit end"
column shows his dates (8 Dec 2026 for the price and price x coins rows, 5 Dec 2026 for the market cap rows). So
the Published projections differ from his printed cells, which are anchored on 8 Dec 2026 (price) and 5 Dec 2026
(market cap); the constants reproduce his table when evaluated on his dates, as above. The constants live
only in `src/published.ts`; Live never reads them.

**Caveats.** Each trend is fitted to the same history it is drawn over; a high R² on a log-log fit of a series
that rose many orders of magnitude is cheap evidence (see [Limitations](#limitations--honest-caveats)); the
in-sample errors are strongly autocorrelated, which is why the Diebold-Mariano test needs a long-run variance
and why its result depends on the bandwidth rule. The trends describe the past; they are not forecasts or
targets, and not financial advice.

**API.** `/api/model.trends` (additive) carries the four fits (`A`, `lnA`, `B`, `r2`, `rmse`, `bias`, `n`,
`dataStart`, `dataEnd`), `dieboldMariano.price` / `.marketCap` (`statistic`, `pValue`, `bandwidth`, `rho`,
`meanLossDiff`, `n`; `null` fields when not computable), the sample `anchor` (first, last, the observation a year
earlier), the `conventions`, `priceSeries`, `fitMs` and `tables` (`statistics`, `projections`).
`/api/status.trends` carries the six trends on today's date (`values`, `heightNow`) and the last observation's
`data` and `multiples`. `/api/model.published.trends` is the Published set (with its own `tables` when the live
fit supplies the dates and heights), and `/api/status.published.trends` the Published trends today. The Python
reference used to validate the engine is `scripts/reference/trends_reference.py`; its fixture-era output is
generated into `src/fixtures/trendsGolden.ts` by `scripts/gen_trends_golden_ts.py`.

## Live and published values

A **Values: Live refit | Published** switch sits next to the Model switch above the chart, and the same
choice is the **Values** select in the Settings drawer (`fitSource`). Both read and write the same
server-side setting, so the choice follows you across devices. Switching only changes what is displayed: it
never starts a refit, and the live refit keeps running on its schedule whichever you view. In Published mode
a chip on the page says "published values - not refit", and the CSV exports carry "published" in their file
names (`btc-powerlaw-year-end_published_2026-12-08.csv`, `btc-refraction-year-end_published_2026-11-24.csv`,
`btc-trends-statistics_published_2026-12-08.csv`) instead of the fit date. If the server does not send the
published block (an older server), the Published option is disabled and the page stays Live.

- **Live refit** (the default) is everything described in the rest of this README: each model fitted to the
  stored data at every refit. It never reads the published constants.
- **Published** shows fixed constants instead. They are frozen as of this release: they do not move when the
  app refits or as daily closes arrive, and change only with an app update.

**Published Refraction.** Plan C's coefficients as published with his tables for the daily close of 24 Nov
2026 (5,974 Coin Metrics daily closes, 2010-07-18 to 2026-11-24): `b0 = -29.445`, `b1 = 5.722`, `c = 0.1968`,
with `alpha = 5/4`, the model-definition constant the engine also uses. He does not publish where each
percentile line sits, so the nine line offsets are back-solved by this app from his published tables for the
closes of 24 and 25 Nov 2026 - they are implied by his tables, not published by him. In order of the lines
0.1 / 1 / 5 / 15 / 25 / 50 / 75 / 95 / 99.9 % they are `-0.088311`, `-0.05665`, `0` (the 5% line is the
anchor), `0.1141`, `0.213687`, `0.530684`, `0.966844`, `1.441771`, `1.783144`. The 15% value is taken from a
single row of the 24 Nov table; the others are solved with the coefficients pinned at the rounded values
above (the 1% value from the table's single 1% cell).

**Published power law.** Since v0.5.0, Porkopolis Economics' calendar price power trend from his power trend
page as shown on 8 Dec 2026, `price = 2.56983581e-17 x (1 + days since 2009-01-03)^5.706917052`: `n = 5.706917052`,
`a = log10(2.56983581e-17)` and a clock offset `tOffset = 1` in this app's convention
`log10(price) = a + n * log10(t + tOffset)` (his calendar clock counts 2009-01-03 as day 1, the app's `t` as day
0). He prints `A = 2.57e-17` and `B = 5.71`; because the printed B is rounded, the line uses the back-solved
constants of the Published trends set (see [Trends](#trends)), which give $154.35K on 8 Dec 2026, his printed
value. It replaces the set shown by v0.3.0 and v0.4.0. The app is not affiliated with, endorsed by, or reviewed
by Porkopolis Economics. It is a trend only. The power-law view keeps the price
line, the trend line, the halving markers and the projection, and the year-end table becomes Year | Actual
close | Trend.

**What is unavailable in Published power-law mode.** No percentile lines are drawn and the band controls
("More bands" and the band toggles) are disabled, because no bands are published with the formula and the
app does not borrow bands from its own refit. The readouts that need a fit or bands show a dash with a
"not published" note instead of a number: the current percentile, `R²` and the residual `sigma`. Fair value, deviation and the
exponent and scale constant shown are those of the published formula. The fit checks (n in [5,7], R² healthy,
above floor) test the live refit, so they are hidden while published values are shown.

**How Published Refraction differs from Live.** Live refits `b0`, `b1`, `c` and the nine offsets from the
stored data on every refit; Published is frozen at the 24 Nov 2026 coefficients and the back-solved offsets.
A Published percentile is read from only the nine published lines and is therefore estimated, linearly in
offset between them, and is marked with "≈". The "fit is N days behind" chip does not appear in Published
mode, since a published set is not refit.

**Measured accuracy.** `src/published.ts` and its test (`src/published.test.ts`) check that the published
Refraction set, evaluated through the engine's own evaluators, reproduces the author's published tables to
**better than 0.1%**. At the block heights his tables imply, the worst of the 28 cells of his 25 Nov 2026
table is off by 0.008% (asserted at 1e-4); at nearby heights, such as those of the golden fixture, the worst
cell is 0.06-0.07% (asserted at 7e-4), and the 1% and 15% lines reproduce their 24 Nov cells within the same
bound. That is agreement with his tables for these two closes, not a statement about how his model will
behave later.

## Data sources

| Source | Kinds | Notes |
|---|---|---|
| blockchain.info | history, tip height | Primary full history (`charts/market-price?timespan=all&sampled=false`) - `sampled=false` is load-bearing: without it the endpoint silently returns a coarse 4-day-sampled grid instead of true daily data. Refetched and reconciled into the store on every refit. Also supplies a chain-tip height (`getblockcount`) |
| Bitstamp | history, spot | OHLC history back to 2011-08-18, paginated; ticker for spot |
| Binance (`data-api.binance.vision`) | history, spot | Klines back to 2017, paginated; ticker for spot |
| Kraken | history, spot | OHLC (interval=1440, ~720 candles / roughly 2 years); ticker for spot |
| Coinbase | spot | Spot only |
| Coin Metrics (community API) | block counts, daily closes | Used only by the Refraction model: daily block counts (turned into cumulative block heights) and `PriceUSD` daily closes, one request covering the whole history. The closes are the series the Refraction fit prefers; the power-law side does not use them |
| Blockstream | tip height | Chain-tip block height only |
| mempool.space | history, spot, heights | Full historical-price series (coarser resolution); spot price. For block heights: difficulty-adjustment epochs (an independent height-versus-time cross-check), the tip height, and a block-at-time lookup used only as a diagnostic of the Coin Metrics count offset |
| CoinGecko | spot | Spot only, last resort - only queried when the other spot sources return fewer than 2 answers |

**Amalgamation strategy:** the canonical store never contains today's date - blockchain.info's own "today"
row is a partial, still-updating average, and every exchange's "today" candle is still in progress, so
committing either would just mean silently revising a stored value later. Instead, the full blockchain.info
history is refetched and reconciled into the store on every refit with `sampled=false` (true daily
resolution, verified at roughly 6,400 raw daily rows spanning the 2009-01-03 genesis block to today - of
which about 5,800+ carry an actual priced day once Bitcoin's earliest exchanges existed; the earlier
zero-price rows are dropped), skipping any date on or after the current UTC day. The handful of most recent
days blockchain.info's edge cache hasn't caught up on yet are filled by querying Kraken, Bitstamp, and
Binance's OHLC endpoints **in parallel** (not a first-responder chain) and taking a per-day quorum: at
least two sources agreeing within 1% of each other publish unflagged, a lone responder is accepted but
flagged `unconfirmed`. Separately, at initial sync and then weekly, the app checks Bitstamp's, Binance's,
and mempool.space's own full history against the store: any date **missing** from the store (and before
today) that one of those covers gets added (flagged `secondary` when only one source has it), while any
overlapping *existing* date that disagrees with the stored value by more than 5% is **flagged `divergent`
and logged, never silently dropped or overwritten** - the stored value wins, but the disagreement stays
visible in the events feed and in `prices.json`. The live spot price is a median of whichever of coinbase /
kraken / bitstamp / binance / mempool.space respond within a 4-second window (CoinGecko joins only if fewer
than two of those answer); publishing a new spot value requires quorum (at least 2 agreeing sources), and
any single source more than 2.5% off the median of the others is rejected outright. Below quorum, the
dashboard keeps showing the last known-good spot value, marked `stale`.

**How block heights are kept.** The Refraction model needs the height of the last block of every UTC day, so
the app keeps a second canonical store, `heights.json`, built the same cautious way as the price store.
Coin Metrics' daily block counts are summed into a cumulative count and stored as authoritative. That
cumulative count runs a few blocks ahead of the true chain height (5 blocks when measured, genesis not
counted), so the stored height is the cumulative count minus a fixed basis offset of 5, the value measured
when the bundled snapshot was built. The app never rebases history on its own: each refit it still asks
mempool.space for the last block before 00:00 UTC, but that lookup is only a diagnostic - if the measured
offset differs from 5 on both of the last two complete days it logs one activity event and nothing else.
The first full download is the whole history; later refits fetch only the most recent days (the last
authoritative day minus 7) and splice them onto the stored base, with a full re-download when the store has
no Coin Metrics days and once every 7 days as an integrity pass. If the combined block-count-and-close request
fails it retries for block counts alone, and the whole height step is capped at 30 seconds so a slow Coin
Metrics can never hold up the power-law refit - past the cap that refit simply goes ahead without this run's
height data. Today's height is never stored: it is the live chain tip, the median (the lower one when an even
number answer) of whichever of Blockstream, mempool.space and blockchain.info respond with a plausible value,
where plausible means no lower than the last authoritative height and no higher than that height plus 300
blocks per elapsed day plus 300. Days after Coin Metrics' last row and before today are filled by
interpolating in time between the last authoritative day and the tip, flagged `interpolated`, and replaced
when Coin Metrics catches up; if no plausible tip answers in a run those interpolated days are dropped
rather than kept stale. If Coin Metrics is unreachable and the store is short, the app seeds it from a
**bundled snapshot** of daily block counts, so the Refraction model can still be drawn offline. As an
independent check, mempool.space's difficulty-adjustment epochs are compared with the store: a day off by more
than 50 blocks is flagged `divergent` and logged, and the stored value wins. Each record in `heights.json` is
validated when the file is loaded and bad records are dropped. A failure anywhere in this pipeline never
fails a refit - it logs an event, and at worst the Refraction model is unavailable while the power-law side
is unaffected.

Height calls keep their own health counters: blockchain.info's and mempool.space's chips and `/api/status`
rows still reflect price health as before, and their height health appears separately as `heightHealth`
(for Coin Metrics and Blockstream it is the only health they have).

**Which closes feed the Refraction fit.** The fit uses the Coin Metrics closes only when there are at least
730 of them and the newest is no more than 3 days older than the latest completed close of the app's own
price series; otherwise it uses the app's own series joined to the stored heights (interpolated days
included). `/api/status.refraction.staleDays` reports how many days the fit's last close is behind
(0 when current), and an activity event is logged when it is more than 3 days behind yesterday.

**Data licence notice.** The Refraction model's block counts and daily closes come from the Coin Metrics
[Community API](https://docs.coinmetrics.io/api), which the app queries at runtime from your own Umbrel; the
bundled snapshot in `src/fixtures/heights.ts` is a copy of daily block counts (`BlkCnt`) obtained from that
data. Coin Metrics states that its Community data, including the
[public data repository](https://github.com/coinmetrics/data), is made available under the
[CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/) licence, "without any warranty". This
project credits Coin Metrics as the source of that data and is not affiliated with or endorsed by Coin
Metrics; the MIT licence of this repository covers the code, not that third-party data, which keeps the
terms it came with. The bundled block-count snapshot is the one piece of Coin Metrics-derived data that
ships in the repository and in the published image; everything else from Coin Metrics is fetched at runtime
on your own machine.

## How updating works

The model refits automatically every **12 hours** by default (`refitIntervalHours`, configurable 1-168h in
the settings drawer), anchored to the last successful fit rather than a naive interval timer, so a restart
doesn't reset the clock. You can also trigger a refit immediately from the **Update Model** button on the
dashboard, which shows a live progress bar (fetch history → fetch spot → reconcile → fit → persist), a
percentage, and an ETA countdown derived from the last five run durations. Only one refit can run at a
time - a second request while one is in flight gets a `409` and the dashboard shows "already running"
instead of queueing a pile-up. Changing **Band mode** in the settings drawer also triggers a refit
automatically, since the band lines it draws (offsets, or the thirteen quantile-regression lines) only exist
once the model has been fit in that mode - no need to remember to press Update Model afterward.

Every refit re-derives the model from the full stored history **plus a provisional point for today, built
from the current spot median** - so the chart and readouts always reflect the latest price action, not
yesterday's close. The canonical store never contains today's date at all (see
[Data sources](#data-sources)), so this provisional point isn't a fallback for an occasional gap - it's how
*every* day is represented until it's over: it only exists transiently in memory for the duration of the
fit, is never written to `prices.json`, and is flagged `includesProvisionalSpot` in the API response so the
dashboard can show it distinctly. It drops out cleanly the next day, once that date has rolled into
"yesterday" and its finalized close has been appended to the store. Independently of the refit
schedule, the app also polls spot prices on their own faster cadence (`spotPollMinutes`, default 5) so the
header ticker and the "updated Xs ago" readout stay current between refits, and appends the previous UTC
day's finalized close to the canonical store shortly after 00:20 UTC each day.

## Install on Umbrel

1. On your Umbrel, go to **Settings → App Store → Add a community app store**.
2. Enter this repo's URL: `https://github.com/hmlebtc/umbrel-btc-powerlaw-model`.
3. Open the new "BTC Power Law Model App Store" and install **BTC Power Law Model**.

> **Note for anyone running their own fork/build:** GHCR packages default to **private**. If you publish
> your own image via the [release process](#release-process) below, go to the package's settings on
> GitHub (`https://github.com/users/<you>/packages/container/umbrel-btc-powerlaw-model/settings`) and set
> visibility to **Public** - Umbrel pulls the image anonymously, with no registry login, so a private
> package will fail to pull with a generic "manifest unknown" / permission error.

The app needs no login or credentials of its own - the first thing it does on boot is an initial sync
(fetching full history from every enabled source, which can take up to about a minute), shown as a
full-page progress banner, after which the dashboard, readouts, and chart populate automatically. There is
nothing further to configure to get a working chart; the settings drawer only exists for tuning cadence,
band mode, projection horizon, and which sources are used.

## Configuration reference

Everything below is editable live from the dashboard's **Settings** drawer (`PUT /api/settings`); the
`BPL_*` env vars in `docker-compose.yml` only *seed* `settings.json` the first time the app boots (when no
`settings.json` exists yet) - after that, whatever's saved in the dashboard wins, and an app update or
container recreation never clobbers a live configuration change. Invalid values submitted via the API are
rejected field-by-field: each invalid field reverts to its default and is listed in the response so the
dashboard can flag exactly what didn't take.

| Setting (UI) | settings.json path | Env var (first-boot seed) | Default |
|---|---|---|---|
| Refit interval (hours) | `refitIntervalHours` | `BPL_REFIT_INTERVAL_HOURS` | `12` (range 1-168) |
| Spot poll interval (minutes) | `spotPollMinutes` | `BPL_SPOT_POLL_MINUTES` | `5` (range 1-60) |
| Projection end year | `projectionEndYear` | `BPL_PROJECTION_END_YEAR` | `2045` (range 2030-2055) |
| Band mode | `bandMode` | `BPL_BAND_MODE` | `pointInTime` (or `fullSample`, `quantileRegression`) |
| Model | `model` | `BPL_MODEL` | `powerLaw` (or `refraction`, `trends`) |
| Values | `fitSource` | `BPL_FIT_SOURCE` | `live` (or `published`) |
| Source mode | `sourceMode` | `BPL_SOURCE_MODE` | `auto` (or `manual`) |
| Enabled sources (manual mode only) | `enabledSources.<name>` | - | all `true`, including the two added in v0.2.0, `enabledSources.coinmetrics` and `enabledSources.blockstream` |
| My holdings mode (year-end table) | `holdings.enabled` | - (dashboard only, see note) | `false` |
| BTC held - global (year-end table) | `holdings.globalBtc` | - (dashboard only, see note) | `0` |
| BTC held - per year (year-end table) | `holdings.perYear.<YYYY>` | - (dashboard only, see note) | `{}` (unset) |

Unlike everything else in the table above, **`holdings` has no `BPL_*` environment-variable seed at all.**
It's personal data - how much BTC you hold or plan to hold - typed directly into the year-end table's "My
holdings" mode, not deployment configuration a container should ship with. It lives only in this app's own
`settings.json` on your Umbrel's `/data` volume, behind Umbrel's login, and is never transmitted anywhere
else; see [the year-end table's holdings mode above](#the-model) for details.

Fresh installs and auto mode default both new sources to on. An existing `settings.json` in `sourceMode:
manual` that lacks the two keys gets them switched **off** (you chose your outbound hosts deliberately) and one
activity event says how to enable them in Settings; until then the Refraction fit falls back to the app's own
price series and the height data comes from the bundled snapshot plus mempool.space.

`model` chooses which model the dashboard shows; it never triggers a refit, because all of them are fitted
every time (`trends` since v0.5.0). An older `settings.json` without `model` or without the two new source keys loads unchanged, with
`model` defaulting to `powerLaw` and, outside manual mode, the new sources to `true`. **Band mode** applies to the power-law model
only. No new "must stay enabled" rule was added for the new sources: if no height source is enabled or
reachable, the Refraction model is simply unavailable and the power-law side is unaffected.

`fitSource` chooses whether the dashboard shows the app's own refit (`live`) or the models' published
constants (`published`); like `model` it is a display choice and never triggers a refit, and an invalid value
is rejected field-by-field like the others. An older `settings.json` without it loads unchanged as `live`. A
`PUT /api/settings` that changes only `model` and/or `fitSource` does not add a "settings updated" entry to the
activity feed. The published constants themselves are not configurable. Over the API, `/api/model` gains a
static `published` block (`powerLaw`, `refraction` and, since v0.5.0, `trends` sets with their `source`,
`asOf` and `note`; `powerLaw` also carries `tOffset`) and
`/api/status` gains an optional `published` block (the published sets evaluated now: the power-law fair value
and deviation, and, when a block height is known, the Refraction lines, deviation and an approximate
percentile); both are additive, so nothing existing changes shape.

`BPL_HTTP_PORT` (default `3013`) and `BPL_DATA_DIR` (default `/data`) are process-level env vars, read at
startup only - they're not part of `settings.json` and aren't editable from the dashboard.

In `sourceMode: manual`, at least one of blockchain.info alone, or both Bitstamp and Binance together,
must remain enabled for history (otherwise there's no way to build the canonical series), and at least two
spot sources must remain enabled (otherwise spot quorum can never be reached); the API rejects a `PUT`
that would leave either requirement unmet.

## Limitations & honest caveats

A power-law fit against a multi-order-of-magnitude price series is easy to make look impressive on a
chart. It is worth being specific about why that isn't the same thing as the model being *right*, and
this app tries to surface these caveats rather than bury them:

- **The exponent is origin-sensitive.** As noted above, `n` is fit relative to a chosen epoch (here, the
  genesis block). A different, equally defensible epoch choice (first exchange trade, first non-trivial
  price, a different rounding of "day zero") would produce a measurably different `n` from the *same*
  price history. Comparisons between this app's fitted `n` and any other source's should account for
  whether they share the same epoch convention - most do use genesis, but not all.
- **A high R² here is comparatively cheap evidence.** Regressing `log(price)` on `log(time)` over a series
  that has risen several orders of magnitude will tend to produce a high R² almost by construction -
  monotonically trending series with any tendency toward polynomial-in-log growth look good in this
  specific regression, whether or not a power law is the "true" generative process. A high R² here is
  much weaker evidence for the model than the same R² would be in, say, a controlled experiment with
  independent replicates.
- **The residuals are autocorrelated, not i.i.d.** Ordinary least squares assumes independent, identically
  distributed errors; daily Bitcoin price deviations from *any* smooth trend are highly autocorrelated -
  the price spends months to years above or below trend in the same direction (bull/bear cycles), not
  bouncing independently day to day. That means the reported `R²` and any implied confidence intervals are
  optimistic versions of what a model with genuinely independent errors would give you, even though the
  empirical percentile bands themselves remain a reasonable historical description of "how far off trend
  has price actually gotten, how often."
- **Don't extrapolate past roughly 2040.** The power-law framing's own popularizers (porkopolis included)
  have been explicit that the fit is not expected to remain meaningful indefinitely - a power law implies
  ever-slowing percentage growth, but says nothing about *why* that deceleration should hold once Bitcoin's
  monetary base, adoption curve, and market structure look nothing like they did during the fitted period.
  The dashboard visually dims/hatches the chart past 2040 for this reason; treat anything projected beyond
  that as a mechanical extrapolation of a curve-fit, not a forecast.
- **Competing functional forms fit at least as well, depending on how you score them.** Bounded sigmoid /
  logistic curves (which assume Bitcoin is approaching some ceiling of adoption or value rather than
  growing as an unbounded power law) tend to win on in-sample goodness-of-fit, because they have more
  free parameters to bend toward the realized data. The power law's case rests more on out-of-sample
  behavior - research comparing rolling 12-24 month-ahead forecasts has found the simple power law holding
  up better than fitted sigmoids over those horizons - but "won some historical out-of-sample horizons" is
  a much weaker claim than "is the correct model of Bitcoin's price," and different lookback windows or
  scoring rules can favor either family.
- **Refraction: the percentile lines are calibrated in sample.** The offsets `d_q` and `z_q` are chosen so
  the lines have the stated coverage of the very closes they are fitted to, so "price has closed below this
  line X% of days" is a description of history, not a measured out-of-sample forecast.
- **Refraction: the top line and the decay constant rest on very few days.** The 99.9th-percentile line, and
  with it `c`, depend on about six extreme daily closes out of roughly 6,000. The parameters also drift as
  data accumulates (`c` was about 0.175 on data to the end of 2022 and about 0.197 on data to November 2026).
- **Refraction: the fallback price series moves the top line.** Without Coin Metrics closes the fit uses
  the app's own price series, which on 24 November 2026 landed 0.3% below the author's 50th line, 1.4% above
  his 0.1th and 4.7% below his 99.9th (measured on a plain date join; the app's own series labels each day one
  day later than Coin Metrics does, so the live fallback differs slightly from these figures); the dashboard
  shows which series is in use.
- **Refraction: heights beyond the data are projected.** Future dates assume 144 blocks per day. The page
  evaluates "now" at the chain tip seen at the last refit when that is under 3 hours old (so the height is
  not a continuously polled tip); otherwise it uses the last stored height plus 144 blocks per day and marks
  the height as estimated. Past the five-year horizon the author publishes, the model is extrapolation.
- **Refraction: what would count against it.** The author's own stated conditions for worry are roughly a
  month or more of closes below the 0.1th-percentile line, or a fall far below it. The milestones card shows
  two chips built on the first condition (spot above the floor, and fewer than 30 consecutive closes
  below it), but a model that has not yet failed is not a model that has been shown right.
- **Published values: the Refraction offsets are inferred, not published.** The author publishes the
  coefficients but not where each percentile line sits; the nine offsets in Published mode are back-solved
  from his tables for two closes and reproduce them to better than 0.1% (see above), not exactly. A percentile
  read between the nine lines is an estimate. The set is a snapshot of one day (24 Nov 2026) and does not
  update with the chain.
- **Published values: the power-law and trends constants are back-solved.** His printed A and B are rounded,
  so the lines use constants back-solved from his printed table; exactly three printed cells land one unit
  off in the last printed digit (the 3-year blocktime price, and the 20-year and 31 Dec 2050 price x coins
  calendar cells), and the blocktime constants do not
  reproduce his printed A or his 2010 values (his block-height series is not published). The power-law set is
  a trend only: no bands, so no percentile, `R²` or `sigma` in that mode.
- **Trends: the Diebold-Mariano method is a reconstruction.** Porkopolis Economics does not publish his method;
  the Live value uses a standard form that lands near his printed figures but not on them, and his bracketed
  second p-value could not be identified, so Live shows none. The test also assumes the fit errors are what is
  being compared, on the same sample that produced them (in sample).
- **Trends: data start.** His price history starts on 22 May 2010, the app's Coin Metrics closes on 18 July
  2010; the first weeks matter for a log-log fit, so Live lands near his numbers, not on them.
- **Refraction: the record-low and stress lines are not floors.** They record the deepest close so far and
  the worst walk-forward miss of an earlier 0.1% line; daily closes can go below both, and one episode can
  set either. See [Record low and stress lines](#record-low-and-stress-lines).
- **This is not financial advice.** This app computes a curve fit against historical data and shows you
  where the current price sits relative to it. It does not know anything about the future. Deviation
  above or below trend has, historically, mean-reverted over some horizons and not others; past behavior
  of this or any statistical relationship is not a guarantee of anything going forward.

## Development

Requires Node 22+.

```bash
npm install
npm run build     # tsc -> dist/
npm test          # build, then node --test against dist/
npm run dev        # build, then run node dist/main.js
```

Local run, no Docker, entirely offline:

```bash
MOCK=1 BPL_HTTP_PORT=3013 node dist/main.js
```

With `MOCK=1`, every price source is replaced by a fixture-backed fake (a real blockchain.info history
snapshot taken while building this app, plus a synthetic series, plus a random-walk spot generator) - the
real network is never touched, so the whole initial-sync / refit / dashboard / job-progress flow can be
exercised without waiting on live APIs or burning through their rate limits. `MOCK=1` must never be set in
`docker-compose.yml`.

`MOCK=1` also serves block heights from the bundled snapshot of daily block counts
(`src/fixtures/heights.ts`), so the Refraction model works fully offline too. There is nothing new to install
for it - still zero runtime dependencies.

Then open `http://localhost:3013`. Runtime npm dependencies are intentionally zero - the app is built on
`node:http`, `node:fs`, `node:test`, and the global `fetch`; `typescript` and `@types/node` are dev-only.

## Release process

1. Bump the version in four places, kept in lockstep: `package.json` (`version`), both version fields at
   the top of `package-lock.json`, `hmlebtc-powerlaw-model/umbrel-app.yml` (`version`), and the image tag
   pinned in `hmlebtc-powerlaw-model/docker-compose.yml`. CI checks the manifest, the image tag and the git tag
   against each other; it does not check `package.json` or the lockfile.
2. Add a `releaseNotes` entry to `umbrel-app.yml` for the new version.
3. Commit, then tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
4. `.github/workflows/docker-publish.yml` builds `linux/amd64` + `linux/arm64`, runs `npm test`, and pushes
   `ghcr.io/hmlebtc/umbrel-btc-powerlaw-model` tagged `X.Y.Z`, `X.Y`, `X`, the `v`-prefixed mirrors of each,
   and `latest`. A manual `workflow_dispatch` with a `version` input works too, for when pushing a tag
   isn't an option.
5. **First publish only:** GHCR packages default to **private**. Immediately after the workflow's first
   successful push, go to
   `https://github.com/users/hmlebtc/packages/container/umbrel-btc-powerlaw-model/settings` and flip
   visibility to **Public** - Umbrel pulls images anonymously with no registry credentials, so a private
   package fails every install with a generic "manifest unknown" error. This is a one-time step per
   package; subsequent version pushes to the same package name stay public.

### Releasing without pushing a tag yourself (workflow-dispatch pipeline)

For environments that cannot push tags, `.github/workflows/release.yml` creates the tag and the GitHub
Release. The image must exist on GHCR before `main` moves, because Umbrel reads the compose pin straight
from `main`.

1. Make one release commit on a branch with the lockstep bumps (`package.json`, `package-lock.json`,
   `umbrel-app.yml`, the `docker-compose.yml` pin) and the release notes.
2. Run the **Docker** workflow manually on that branch with `version` (e.g. `0.2.0`) to publish the image.
3. Open a pull request and wait for its checks and for the image to exist on GHCR.
4. Squash-merge the pull request.
5. Run the **Release** workflow on `main` with `version`, `sha` (the merge commit), `name` (release
   title) and `notes` (release body). It refuses to tag a commit that is not on `main`, a version whose
   manifest and compose pin disagree, or a version whose multi-arch image is not on GHCR.

## License

[MIT](LICENSE)
