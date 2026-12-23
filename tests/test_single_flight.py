from __future__ import annotations

import asyncio

import pytest

from backend.services.single_flight import SingleFlight


def test_simultaneous_callers_share_one_run() -> None:
    async def scenario() -> tuple[list[int], int]:
        flight, runs = SingleFlight(), 0

        async def work() -> int:
            nonlocal runs
            runs += 1
            await asyncio.sleep(0.01)
            return 42

        results = await asyncio.gather(*(flight.run("AAPL", work) for _ in range(8)))
        return list(results), runs

    assert asyncio.run(scenario()) == ([42] * 8, 1)


def test_different_keys_do_not_share() -> None:
    async def scenario() -> list[str]:
        flight = SingleFlight()

        async def work(name: str) -> str:
            await asyncio.sleep(0)
            return name

        return list(
            await asyncio.gather(
                flight.run("AAPL", lambda: work("AAPL")), flight.run("KO", lambda: work("KO"))
            )
        )

    assert asyncio.run(scenario()) == ["AAPL", "KO"]


def test_results_are_not_cached_after_the_work_finishes() -> None:
    async def scenario() -> int:
        flight, runs = SingleFlight(), 0

        async def work() -> None:
            nonlocal runs
            runs += 1

        await flight.run("AAPL", work)
        await flight.run("AAPL", work)
        return runs

    assert asyncio.run(scenario()) == 2


def test_failure_reaches_every_caller_and_the_next_call_retries() -> None:
    async def scenario() -> tuple[list[object], str]:
        flight, attempts = SingleFlight(), 0

        async def work() -> str:
            nonlocal attempts
            attempts += 1
            await asyncio.sleep(0)
            if attempts == 1:
                raise RuntimeError("provider down")
            return "ok"

        first = await asyncio.gather(
            flight.run("AAPL", work), flight.run("AAPL", work), return_exceptions=True
        )
        return list(first), await flight.run("AAPL", work)

    failures, retried = asyncio.run(scenario())
    assert [str(failure) for failure in failures] == ["provider down", "provider down"]
    assert retried == "ok"


def test_a_disconnected_caller_does_not_cancel_the_others() -> None:
    async def scenario() -> str:
        flight, release = SingleFlight(), asyncio.Event()

        async def work() -> str:
            await release.wait()
            return "done"

        leaver = asyncio.create_task(flight.run("AAPL", work))
        stayer = asyncio.create_task(flight.run("AAPL", work))
        await asyncio.sleep(0)
        leaver.cancel()
        with pytest.raises(asyncio.CancelledError):
            await leaver
        release.set()
        return await stayer

    assert asyncio.run(scenario()) == "done"
