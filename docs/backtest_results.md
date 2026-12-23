# Backtest results of version 0.5

This table describes engines that Aurion no longer uses. Version 0.6 replaced both of them. It is kept as a record of what was published at the time.

The evidence for the current forecast is in [research/2026-12-range-study](../research/2026-12-range-study/README.md): 48 assets, 2,831 past days from 2022 to 2026, with intervals, code and the score of every forecast.

For the record of one asset, open it in Aurion. For a table like this one with the current engines, run `python scripts/generate_backtest.py`. It downloads today's prices and prints to the screen. To score the current engines on your own price files, run `python scripts/evaluate_forecasts.py --csv prices.csv`.

## The table, made on 2026-10-18 with version 0.5

Forecasts of 30 days, five test windows per asset. "Similar periods" was the engine called ML, "trend" the one called Stat.

| Asset | Days of prices | Similar periods missed by | Similar periods, direction right | Trend missed by | Trend, direction right |
| --- | ---: | ---: | ---: | ---: | ---: |
| AAPL | 501 | 4.36% | 52% | 4.40% | 70% |
| MSFT | 501 | 4.88% | 52% | 4.99% | 38% |
| GOOG | 501 | 8.45% | 51% | 3.88% | 49% |
| TSLA | 501 | 5.01% | 41% | 6.13% | 39% |
| AMZN | 501 | 4.61% | 44% | 5.10% | 20% |
| NVDA | 501 | 5.65% | 46% | 3.32% | 55% |
| BTC-USD | 731 | 9.05% | 55% | 6.57% | 61% |
| ETH-USD | 731 | 13.21% | 49% | 11.56% | 41% |

## Why it says little

- Five windows per asset are too few. The study found that a hold rate from five windows is off by about 12 points.
- The table compares two midpoints with each other, not with the last price. Across the study's 48 assets, neither beat the last price from 2022 to 2026.
- It says nothing about the range, which is the part of the forecast that can be tested best.
