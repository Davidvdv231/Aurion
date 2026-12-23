# How far can a price move, and can Aurion say so honestly?

A study of 48 stocks, funds and coins, made in December 2026. Its result is the forecast that Aurion ships since version 0.6.

## Answer

- **The range works about as designed.** From 2022 to 2026, 79.7% of days ended inside the range that should hold 80% (95% interval 77.2 to 82.0%). None of those days was used to choose the method.
- **It is a modest step forward.** It scored 3.6% better than the engines it replaced (2.6 to 4.5%), and 1.9% better than the plainest rule there is: the last price, give or take the volatility of the last 60 days (0.7 to 3.3%).
- **It fails when markets turn.** When the next 30 trading days were more than a quarter wilder than the last 60, it held on 66% of days (62 to 69%). That happened after one in five forecasts.
- **Nothing here foretells direction.** A midpoint taken from similar periods missed by 2.1% more than the last price (0.5 to 3.8%). It did no better than periods picked by lot.

So Aurion draws its range around the last price, and shows similar periods as history only.

![Share of days inside the 80% range, by group](figures/held-by-group.svg)

Calmer means that the daily moves of the next 30 trading days were less than 0.8 times those of the last 60. Wilder means more than 1.25 times. A day is calm or stressed by where its last 20 days rank in the asset's own history: the lowest third, or the top fifth.

## Method

The full plan is in [protocol.md](protocol.md). It was written before the scores it judges, and what was added later is marked there.

1. **Prices.** Daily bars from Yahoo, adjusted for splits and dividends: 40 stocks and funds and 8 coins. Each forecast sees what the app would have downloaded that day: 501 trading days for a stock, 541 days for a coin.
2. **Choosing.** About 110 kinds of range and 20 midpoints were compared on 3,007 past days before 2022. The simplest one within 0.5% of the best was frozen in [frozen.json](frozen.json).
3. **Judging.** That one was scored once on 2,831 past days from 2022 to 2026, each with a forecast of 7, 14 and 30 days. Two alternates were scored next to it but could no longer be chosen. Eight assets drawn by lot had never been opened before.
4. **Score.** The interval score of an 80% range is its width plus ten times any miss. A wide range pays in width, a narrow one in misses. It is counted in the asset's usual moves, so that a quiet fund and a wild coin weigh the same. Lower is better.
5. **Intervals.** Forecasts from one date share one market, and forecasts from neighbouring dates overlap. The 95% intervals therefore redraw whole dates, three neighbours at a time: 60 dates, not 8,493 separate forecasts.

The range itself: the typical daily move, 60% from recent days and 40% from the whole period, made larger for stocks after a fall. After `n` days it is `sqrt(n)` times as wide. The code is [range_forecast.py](../../backend/services/range_forecast.py).

## Results, 2022 to 2026

**Does the range hold?**

| Range | Aim | Held | 95% interval |
| --- | ---: | ---: | ---: |
| Narrow | 50% | 48.7% | 46.0 to 51.2% |
| Main | 80% | 79.7% | 77.2 to 82.0% |
| Wide | 95% | 95.8% | 94.8 to 96.6% |

These count every day of a forecast. The 80% range held on 81.1% of days for 7-day forecasts, 79.6% for 14 days and 78.4% for 30 days. On the last day alone it was 79.2, 76.6 and 77.1%.

**Is it better?** Interval score of the new range, divided by that of the other. Below 1 is better.

| Compared with | Ratio | 95% interval |
| --- | ---: | ---: |
| The engines it replaced (similar periods for stocks, trend for coins) | 0.964 | 0.955 to 0.974 |
| The similar-periods engine on all assets | 0.964 | 0.955 to 0.974 |
| The trend engine on all assets | 0.976 | 0.963 to 0.989 |
| Last price and 60-day volatility | 0.981 | 0.967 to 0.993 |

It was better on 45 of 48 assets and in each of the five years, and by 3.8% on the eight unseen assets. The hold rate hardly changed: the replaced engines held on 79.2% of days.

![Interval score by year](figures/score-by-year.svg)

**Does a midpoint help?** Average miss divided by that of the last price. Above 1 is worse.

| Midpoint | In percent of the price | In usual moves |
| --- | ---: | ---: |
| Similar periods | 1.021 (1.005 to 1.038) | 1.012 (1.003 to 1.023) |
| Trend | 1.012 (1.000 to 1.025) | 1.003 (0.995 to 1.010) |

The first column is the miss that Aurion shows. The second is the one the protocol judged. Next to periods picked by lot, similar periods missed as much: 1.003 (0.998 to 1.007).

Similar periods often gave no direction: 64, 60 and 46% of the time for 7, 14 and 30 days. When they did, it was right 51, 52 and 53% of the time, and every interval includes 50%.

**Can a quality gate tell when similar periods help?** No.

| Gate | Let similar periods through | Picked the better midpoint |
| --- | ---: | ---: |
| Up to version 0.5: five windows | 20% | 50.9% (49.2 to 52.8%) |
| Since version 0.6: every fifth past day | 16% | 51.1% (49.2 to 53.0%) |

The old gate chose between similar periods and the trend, the current one chooses between similar periods and the last price. A tie counts as half. Where the current gate let them through, they missed by 3.8% more than the last price (0.8 to 6.8%). Where it refused, by 1.8% more.

## What failed

Four checks were fixed in advance. After 2021 the range passed all of them. On the eight unseen assets before 2022 (566 past days), two did not pass:

| Check | 2022 to 2026 | Before 2022 |
| --- | --- | --- |
| R1: score at least 2% better | Passed, 3.6% | Passed, 3.1% |
| R2: hold rate closer to 80%, overall and in stress | Passed | **Failed** |
| R3: no group more than 2% worse | Passed | Passed |
| C1: the last price misses no more than the old midpoints | Passed | **Failed** |

- **R2** failed because the replaced engines were already on target there: 79.5% overall for both, and 80.1% on stressed days against 81.8% for the new range.
- **C1** failed twice. The trend missed by 0.9% less than the last price in those years (0.0 to 1.7%). Eight assets that mostly rose are weak evidence for a trend, and it did not last after 2021. For similar periods the interval was too wide to rule out that they were better (1.2% better to 1.7% worse).

The protocol named the years after 2021 as the test that decides, so the range was adopted.

## Limits

- **Survivors.** The assets were chosen in 2026. Companies that failed are missing, so the real record may be worse.
- **Bad days come together.** The forecasts for the 8 coins made on 13 November 2026 held on 30% of days, and those for 47 assets made on 7 June 2022 on 47%.
- **Single assets differ.** Over these years the range held on 70% of days for RY.TO and 74% for INTC.
- **One plan, on trust.** The protocol was not committed before the scores were made. Its order rests on file times.
- **Many numbers.** Only the four checks were set in advance. Read the rest as description.
- **Dividends.** Prices are adjusted for them, so the drop on the day a dividend is paid does not count as a move.
- **Past prices only.** No news, earnings dates or fundamentals.

## Check it yourself

From the root of the repository, with the Python packages of the app installed:

```bash
# Rebuild summary.json from the published scores. Takes seconds and needs no prices.
python research/2026-12-range-study/run_study.py

# Fetch the prices, score every forecast again, then check the range with a second implementation.
python research/2026-12-range-study/run_study.py --prices prices --download
python research/2026-12-range-study/run_study.py --prices prices
python research/2026-12-range-study/check_range.py --prices prices

# Replay both quality gates. This is the long part.
python research/2026-12-range-study/run_study.py --prices prices --gates

python research/2026-12-range-study/draw_figures.py
```

Scoring needs about 9 minutes of processor time and the gates about 45, shared by six processes (`--workers`). On a busy laptop that took 6 and 28 minutes.

Yahoo revises its prices now and then, so a fresh download can move the last digit.

| File | What it holds |
| --- | --- |
| `results/forecasts.csv` | One row per forecast: scores, days held (`held_80` of `horizon`), misses in usual moves (`miss_`) and in percent (`pct_`), direction called and direction taken |
| `results/days.csv` | One row per past day: its place in the calendar of dates, how wild the asset was, and how wild the next 30 days were |
| `results/gates.csv` | Whether each gate let similar periods through, per horizon |
| `results/summary.json` | Every number above, with intervals |
| `study_engines.py` | The replaced engines and the other rivals |
| `study_data.py`, `study_scores.py`, `study_gates.py`, `study_summary.py` | Which days, how they are scored, the gates, the averages |

`tests/test_research_study.py` checks that the summary follows from the scores and that the app still ships the frozen constants.
