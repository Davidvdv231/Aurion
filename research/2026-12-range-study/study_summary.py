"""Turn the per-forecast results into the numbers the README quotes. Needs no prices."""

from __future__ import annotations

from typing import Any, Final

import numpy as np
import pandas as pd
from study_data import HORIZONS, UNSEEN, asset_type_of
from study_scores import FloatArray, IntArray, mean, ratio

KEY: Final = ["symbol", "date"]
RIVALS: Final = ("similar", "trend", "simple", "random")
# "Much wilder" in this study: a quarter more volatile than before.
WILD, QUIET = 1.25, 0.8
# The groups that gate R3 of the protocol names.
R3_GROUPS: Final = ("stocks", "crypto", "calm", "normal", "stressed")
Summary = dict[str, Any]


class Results:
    """One row per past day; each score is a (days, horizons) table."""

    def __init__(self, days: pd.DataFrame, details: pd.DataFrame) -> None:
        self.days = days.reset_index(drop=True)
        self.blocks: IntArray = self.days["block"].to_numpy(dtype=np.int64)
        self.crypto = np.array([asset_type_of(symbol) == "crypto" for symbol in days["symbol"]])
        order = pd.MultiIndex.from_frame(self.days[KEY])
        self._wide = {
            horizon: part.set_index(KEY).loc[order]
            for horizon, part in details.groupby("horizon", sort=True)
        }

    def __getitem__(self, column: str) -> FloatArray:
        return np.stack(
            [self._wide[horizon][column].to_numpy(dtype=np.float64) for horizon in HORIZONS], axis=1
        )

    def held(self, column: str) -> FloatArray:
        """Share of days inside the range, from the counts in the file."""
        return self[column] / np.array(HORIZONS)

    def old_default(self, prefix: str) -> FloatArray:
        """What Aurion served before 0.6: similar periods for stocks, the trend for crypto."""
        return np.where(self.crypto[:, None], self[f"{prefix}_trend"], self[f"{prefix}_similar"])

    def forecast_dates(self) -> pd.Series:
        """One date for all forecasts made together. Stocks may have closed a few days before it."""
        return self.days.groupby("block")["date"].transform("max")

    def groups(self) -> dict[str, IntArray]:
        days = self.days
        masks = {
            "all": np.ones(len(days), dtype=bool),
            "stocks": ~self.crypto,
            "crypto": self.crypto,
            "calm": days["regime"] == "calm",
            "normal": days["regime"] == "normal",
            "stressed": days["regime"] == "stressed",
            "unseen_assets": days["symbol"].isin(UNSEEN),
        }
        return {name: np.flatnonzero(mask) for name, mask in masks.items()}


def _rounded(estimate: tuple[float, float, float]) -> list[float]:
    return [round(value, 4) for value in estimate]


def _ratio(above: FloatArray, below: FloatArray, blocks: IntArray, block: int = 3) -> list[float]:
    return _rounded(ratio(above.mean(axis=1), below.mean(axis=1), blocks, block))


def _by_horizon(values: FloatArray, blocks: IntArray) -> dict[str, list[float]]:
    return {str(h): _rounded(mean(values[:, i], blocks)) for i, h in enumerate(HORIZONS)}


def _worst(scores: FloatArray, symbols: pd.Series) -> float:
    by_asset = pd.Series(scores.mean(axis=1)).groupby(symbols).mean()
    return float(by_asset.nlargest(max(1, round(len(by_asset) / 10))).mean())


def summarize_range(results: Results) -> Summary:
    """How good the range is on its own, and next to each rival."""
    blocks, groups = results.blocks, results.groups()
    score, old = results["score_range"], results.old_default("score")
    held, old_held = results.held("held_80"), results.old_default("held_80") / np.array(HORIZONS)
    years = results.days["date"].str[:4]
    by_asset = pd.DataFrame({"new": score.mean(axis=1), "old": old.mean(axis=1)})
    by_asset = by_asset.groupby(results.days["symbol"]).mean()
    return {
        "score": round(float(score.mean()), 4),
        "score_old_default": round(float(old.mean()), 4),
        "score_vs": {
            "old_default": _ratio(score, old, blocks),
            "old_default_blocks_of_6": _ratio(score, old, blocks, 6),
            **{name: _ratio(score, results[f"score_{name}"], blocks) for name in RIVALS},
        },
        "score_vs_old_default_by_group": {
            name: _ratio(score[rows], old[rows], blocks[rows]) for name, rows in groups.items()
        },
        "score_by_year": {
            str(year): {
                "new": round(float(score[rows].mean()), 4),
                "old_default": round(float(old[rows].mean()), 4),
                "simple": round(float(results["score_simple"][rows].mean()), 4),
            }
            for year, rows in years.groupby(years).indices.items()
        },
        "worst_assets_vs_old_default": round(
            _worst(score, results.days["symbol"]) / _worst(old, results.days["symbol"]), 4
        ),
        "share_of_assets_improved": round(float((by_asset["new"] < by_asset["old"]).mean()), 4),
        "held": {
            level: _rounded(mean(results.held(f"held_{level}").mean(axis=1), blocks))
            for level in ("50", "80", "95")
        },
        "held_80_by_horizon": _by_horizon(held, blocks),
        "held_80_on_last_day": _by_horizon(results["held_last_day"], blocks),
        "held_80_by_group": {
            name: {
                "past_days": len(rows),
                "new": _rounded(mean(held[rows].mean(axis=1), blocks[rows])),
                "old_default": _rounded(mean(old_held[rows].mean(axis=1), blocks[rows])),
            }
            for name, rows in groups.items()
        },
        "held_80_by_what_followed": _held_by_what_followed(results, held),
        "held_80_lowest_assets": _lowest(held, results.days["symbol"]),
        "held_80_lowest_dates": _lowest(held, results.forecast_dates()),
    }


def _lowest(held: FloatArray, names: pd.Series) -> dict[str, float]:
    share = pd.Series(held.mean(axis=1)).groupby(names).mean()
    return {str(name): round(float(value), 3) for name, value in share.nsmallest(3).items()}


def _held_by_what_followed(results: Results, held: FloatArray) -> Summary:
    found: Summary = {}
    for column in ("next_30_vs_last_60", "next_30_vs_window"):
        change = results.days[column].to_numpy()
        cases = {
            "calmer": change < QUIET,
            "alike": (change >= QUIET) & (change <= WILD),
            "wilder": change > WILD,
        }
        found[column] = {
            name: {
                "share_of_past_days": round(float(rows.mean()), 4),
                "held": _rounded(mean(held[rows].mean(axis=1), results.blocks[rows])),
                "held_30_days": _rounded(mean(held[rows][:, -1], results.blocks[rows])),
            }
            for name, rows in cases.items()
        }
    return found


def summarize_midpoints(results: Results) -> Summary:
    """How far each midpoint missed next to the last price, and how often it pointed right."""
    blocks, went = results.blocks, results["went"]
    found: Summary = {
        "rose_by_last_day": _by_horizon((went > 0).astype(float), blocks),
        "last_price_miss_pct": dict(
            zip(map(str, HORIZONS), results["pct_last"].mean(axis=0).round(2).tolist(), strict=True)
        ),
    }
    for name in ("similar", "trend"):
        call = results[f"call_{name}"]
        right = np.where(call == 0, 0.5, call == went)
        made = [np.flatnonzero(call[:, i]) for i in range(len(HORIZONS))]
        found[name] = {
            "miss_vs_last_price": _ratio(results[f"miss_{name}"], results["miss_last"], blocks),
            "pct_miss_vs_last_price": _ratio(results[f"pct_{name}"], results["pct_last"], blocks),
            "direction_right": _by_horizon(right, blocks),
            "share_without_direction": {
                str(h): round(float(np.mean(call[:, i] == 0)), 4) for i, h in enumerate(HORIZONS)
            },
            "direction_right_when_given": {
                str(h): _rounded(mean(right[made[i], i], blocks[made[i]]))
                for i, h in enumerate(HORIZONS)
            },
        }
    found["similar"]["miss_vs_random_periods"] = _ratio(
        results["miss_similar"], results["miss_random"], blocks
    )
    found["random_miss_vs_last_price"] = _ratio(
        results["miss_random"], results["miss_last"], blocks
    )
    return found


def summarize_gates(results: Results) -> Summary:
    """How often each gate picked the midpoint that then missed by less. A tie counts as half."""
    found: Summary = {}
    similar = results["pct_similar"]
    blocks = np.repeat(results.blocks[:, None], len(HORIZONS), axis=1)
    for gate, other in (("old", "pct_trend"), ("new", "pct_last")):
        passed = results.days[[f"{gate}_{h}" for h in HORIZONS]].to_numpy() == 1
        rival = results[other]
        right = np.where(similar == rival, 0.5, passed == (similar < rival))
        served = np.where(passed, similar, rival)
        found[gate] = {
            "passed": round(float(passed.mean()), 4),
            "picked_better": _rounded(mean(right.mean(axis=1), results.blocks)),
            "served_pct_miss_vs_never_similar": _ratio(served, rival, results.blocks),
            **{
                f"similar_pct_miss_where_{name}": _rounded(
                    ratio(similar[rows], rival[rows], blocks[rows])
                )
                for name, rows in (("passed", passed), ("refused", ~passed))
            },
        }
    return found


def adoption_checks(ranges: Summary, midpoints: Summary, results: Results) -> Summary:
    """The gates the protocol fixed before the holdout was scored."""
    overall, by_group = ranges["score_vs"]["old_default"], ranges["score_vs_old_default_by_group"]
    old = results.old_default("score")
    by_horizon = results["score_range"].mean(axis=0) / old.mean(axis=0)
    slices = [
        *(by_group[name][0] for name in R3_GROUPS),
        *by_horizon.round(4).tolist(),
        ranges["worst_assets_vs_old_default"],
    ]
    gaps = {
        name: {
            engine: round(abs(ranges["held_80_by_group"][name][engine][0] - 0.8), 4)
            for engine in ("new", "old_default")
        }
        for name in ("all", "stressed")
    }
    against = {
        name: _ratio(results["miss_last"], results[f"miss_{name}"], results.blocks)
        for name in ("similar", "trend")
    }
    return {
        "R1_score_2pct_lower": bool(overall[0] <= 0.98 and overall[2] < 1),
        "R2_coverage_closer": all(gap["new"] < gap["old_default"] for gap in gaps.values()),
        "R2_gaps": gaps,
        "R3_no_group_2pct_worse": bool(max(slices) <= 1.02),
        "C1_last_price_vs_similar": bool(
            against["similar"][0] <= 1 and against["similar"][2] <= 1.005
        ),
        "C1_last_price_vs_trend": bool(against["trend"][0] <= 1 and against["trend"][2] <= 1.005),
        "C1_ratios": against,
    }


def summarize(days: pd.DataFrame, forecasts: pd.DataFrame, gates: pd.DataFrame | None) -> Summary:
    """All numbers per period. Without `gates` the part about the gates is left out."""
    if gates is not None:
        days = days.merge(gates, on=KEY, validate="one_to_one")
    summary: Summary = {}
    for period, part in days.groupby(np.where(days["date"] < "2022", "before_2022", "after_2021")):
        results = Results(part, forecasts.merge(part[KEY], on=KEY))
        ranges, midpoints = summarize_range(results), summarize_midpoints(results)
        summary[str(period)] = {
            "past_days": len(part),
            "assets": int(part["symbol"].nunique()),
            "dates": int(part["block"].nunique()),
            "range": ranges,
            "midpoints": midpoints,
            **({} if gates is None else {"gates": summarize_gates(results)}),
            "adoption_checks": adoption_checks(ranges, midpoints, results),
        }
    return summary
