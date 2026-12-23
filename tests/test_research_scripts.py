"""The evaluation scripts, on made-up prices and without a network."""

from __future__ import annotations

from pathlib import Path
from types import ModuleType

import numpy as np
import pandas as pd
import pytest

from backend.ml.model import build_feature_table, find_similar_stretches
from backend.services.range_forecast import forecast_range
from backend.services.yahoo import DailyBars
from scripts import evaluate_forecasts, generate_backtest


def _prices(days: int, *, daily: float = 0.012, seed: int = 3) -> pd.DataFrame:
    """A random walk of business days that ends yesterday."""
    rng = np.random.default_rng(seed)
    end = pd.Timestamp.now(tz="UTC").tz_localize(None).normalize() - pd.Timedelta(days=1)
    close = 100 * np.exp(np.cumsum(rng.normal(0.0, daily, days)))
    return pd.DataFrame(
        {
            "Open": close * 0.998,
            "High": close * 1.006,
            "Low": close * 0.994,
            "Close": close,
            "Volume": rng.integers(1_000_000, 2_000_000, days).astype(float),
        },
        index=pd.bdate_range(end=end, periods=days),
    )


def _no_network(module: ModuleType, monkeypatch: pytest.MonkeyPatch) -> None:
    def refuse(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("This test must not download prices.")

    monkeypatch.setattr(module, "fetch_daily_bars", refuse)


def test_a_random_walk_is_held_as_often_as_intended() -> None:
    series = {f"WALK{seed}": _prices(1_400, seed=seed) for seed in range(4)}
    summary = evaluate_forecasts.summarize(
        evaluate_forecasts.evaluate(series, horizon=20, history=400, step=20)
    )
    assert list(summary.index) == ["Range", "Similar periods", "Simple"]
    assert summary.loc["Range", "held_80"] == pytest.approx(0.8, abs=0.08)
    assert summary.loc["Range", "direction"] == 0.5
    # Nothing foretells a random walk, so following similar periods can only add error.
    assert summary.loc["Range", "path_mape"] <= summary.loc["Similar periods", "path_mape"]


@pytest.mark.parametrize("day", [499, 504])
def test_every_forecast_is_the_one_the_app_would_have_made(day: int) -> None:
    prices, history, horizon = _prices(520), 500, 15
    results = evaluate_forecasts.evaluate({"WALK": prices}, horizon, history, step=1)
    assert results.groupby("method").size().tolist() == [6, 6, 6]

    window = prices.iloc[day - history + 1 : day + 1]
    close = window["Close"].to_numpy()
    actual = prices["Close"].to_numpy()[day + 1 : day + 1 + horizon]
    lower, upper = forecast_range(close, horizon, "stock").ranges[80]
    center = find_similar_stretches(build_feature_table(window["Close"], window), horizon).center
    found = results[results["date"] == window.index[-1]].set_index("method")

    assert found.loc["Range", "held_80"] == np.mean((lower <= actual) & (actual <= upper))
    assert found.loc["Range", "end_ape"] == pytest.approx(abs(close[-1] / actual[-1] - 1) * 100)
    assert found.loc["Similar periods", "end_ape"] == pytest.approx(
        abs(close[-1] * np.exp(center[-1]) / actual[-1] - 1) * 100, abs=0.01
    )


def test_a_forecast_never_sees_later_prices() -> None:
    prices = _prices(540)
    changed = prices.copy()
    changed.iloc[520:] *= 3.0
    before = evaluate_forecasts.evaluate({"WALK": prices}, 15, 500, step=1)
    after = evaluate_forecasts.evaluate({"WALK": changed}, 15, 500, step=1)
    untouched = before["date"] <= prices.index[504]
    assert untouched.sum() == 6 * 3
    pd.testing.assert_frame_equal(before[untouched], after[untouched])


def test_wider_ranges_pay_for_their_width_and_narrow_ones_for_their_misses() -> None:
    moves, unit = np.array([0.0, 0.5]), np.ones(2)
    flat = np.zeros(2)

    def interval_score(half_width: float) -> float:
        edge = np.full(2, half_width)
        forecast = evaluate_forecasts.Forecast(flat, -edge, edge)
        return evaluate_forecasts.score(forecast, moves, unit)["interval_score"]

    assert interval_score(0.5) == pytest.approx(1.0)
    assert interval_score(1.0) == pytest.approx(2.0)
    assert interval_score(0.1) == pytest.approx(0.2 + 10 * 0.4 / 2)


def test_csv_files_are_scored_from_the_command_line(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    _no_network(evaluate_forecasts, monkeypatch)
    path = tmp_path / "COIN-USD.csv"
    _prices(420).rename_axis("Date").to_csv(path)
    arguments = ["--csv", str(path), "--history", "300", "--step", "40"]
    evaluate_forecasts.main([*arguments, "--horizon", "7", "--horizon", "14"])
    printed = capsys.readouterr().out
    assert "Horizon 7 days, 3 past days in 1 series" in printed
    assert "Horizon 14 days, 3 past days in 1 series" in printed
    assert evaluate_forecasts.asset_type_of(path.stem) == "crypto"


@pytest.mark.parametrize("arguments", [[], ["--csv", "x.csv", "--history", "100"]])
def test_unusable_arguments_are_refused(arguments: list[str]) -> None:
    with pytest.raises(SystemExit):
        evaluate_forecasts.main(arguments)


def test_the_report_shows_each_assets_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def fetch(symbol: str, **_kwargs: object) -> DailyBars:
        if symbol.startswith("GONE"):
            return DailyBars()
        return DailyBars(frame=_prices(501), quote_currency="USD", name="Example Inc.")

    monkeypatch.setattr("backend.services.market_data.fetch_daily_bars", fetch)
    monkeypatch.setattr(generate_backtest, "ASSETS", (("AAPL", "stock"), ("GONE", "stock")))
    output = tmp_path / "report.md"
    generate_backtest.main(["--output", str(output)])

    rows = [line for line in output.read_text(encoding="utf-8").splitlines() if "AAPL" in line]
    assert len(rows) == 1
    cells = [cell.strip() for cell in rows[0].strip("|").split("|")]
    # 332 past days of 30-day forecasts, of which 12 fit side by side.
    assert cells[:2] == ["AAPL", "501"] and cells[4] == "12"
    assert cells[3] in generate_backtest.VERDICTS.values()
    assert all(cells[column].endswith("%") for column in (2, 5, 6))
    assert "Skipped GONE" in capsys.readouterr().err
