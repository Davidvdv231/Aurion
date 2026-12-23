"""What happens to work when the people waiting for it leave."""

from __future__ import annotations

import asyncio
import threading
import time

import pytest

from backend.middleware import RequestGuardMiddleware
from backend.runtime import BlockingTaskRunner
from backend.services.single_flight import SingleFlight


async def _until(condition, seconds: float = 3.0) -> None:
    deadline = time.monotonic() + seconds
    while not condition():
        assert time.monotonic() < deadline, "Condition was not met in time"
        await asyncio.sleep(0.005)


# --- Shared work ------------------------------------------------------------


def test_work_stops_when_the_last_caller_leaves() -> None:
    async def scenario() -> tuple[bool, bool]:
        flight, stopped = SingleFlight(), asyncio.Event()

        async def work() -> None:
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                stopped.set()
                raise

        callers = [asyncio.create_task(flight.run("AAPL", work)) for _ in range(2)]
        await asyncio.sleep(0.01)
        callers[0].cancel()
        await asyncio.sleep(0.01)
        still_running = not stopped.is_set()
        callers[1].cancel()
        await asyncio.wait_for(stopped.wait(), 1)
        return still_running, stopped.is_set()

    assert asyncio.run(scenario()) == (True, True)


def test_each_caller_has_its_own_patience() -> None:
    async def scenario() -> str:
        flight, release = SingleFlight(), asyncio.Event()

        async def work() -> str:
            await release.wait()
            return "prices"

        hurried = asyncio.create_task(flight.run("AAPL", work, timeout_seconds=0.02))
        patient = asyncio.create_task(flight.run("AAPL", work, timeout_seconds=5))
        with pytest.raises(asyncio.TimeoutError):
            await hurried
        release.set()
        return await patient

    assert asyncio.run(scenario()) == "prices"


# --- Threads ----------------------------------------------------------------


def test_queued_work_never_starts_once_its_caller_is_gone() -> None:
    runner, release, started = BlockingTaskRunner(max_workers=1), threading.Event(), []

    async def scenario() -> None:
        busy = asyncio.create_task(runner.run_to_end(release.wait))
        await asyncio.sleep(0.02)
        queued = asyncio.create_task(runner.run_to_end(lambda: started.append(1)))
        await asyncio.sleep(0.02)
        queued.cancel()
        with pytest.raises(asyncio.CancelledError):
            await queued
        release.set()
        await busy
        # The slot of the cancelled call is free again.
        assert await runner.run(lambda: "ok", timeout_seconds=2) == "ok"

    try:
        asyncio.run(scenario())
    finally:
        release.set()
        runner.shutdown(wait=True)
    assert started == []


def test_short_work_does_not_wait_behind_long_work() -> None:
    # Regression: forecasts ended in 504 while others' comparisons of similar periods were queued.
    runner, release = BlockingTaskRunner(max_workers=2, kept_free=1), threading.Event()

    async def scenario() -> None:
        long = [asyncio.create_task(runner.run_to_end(release.wait, long=True)) for _ in "abc"]
        await asyncio.sleep(0.02)
        try:
            assert await runner.run(lambda: "ok", timeout_seconds=1) == "ok"
            long[-1].cancel()
        finally:
            release.set()
        assert await asyncio.gather(*long[:2]) == [True, True]
        # Neither the finished calls nor the cancelled one keep a place occupied.
        assert (
            await asyncio.gather(*(runner.run_to_end(lambda: 1, long=True) for _ in range(4)))
            == [1] * 4
        )

    try:
        asyncio.run(scenario())
    finally:
        release.set()
        runner.shutdown(wait=True)


def test_a_single_thread_still_does_long_work() -> None:
    runner = BlockingTaskRunner(max_workers=1, kept_free=1)
    try:
        assert asyncio.run(runner.run_to_end(lambda: "ok", long=True)) == "ok"
    finally:
        runner.shutdown(wait=True)


def test_one_hanging_download_holds_one_worker_however_often_it_is_asked_for() -> None:
    # Regression: every timeout started the same download again, until no worker was left.
    runner, release, starts = BlockingTaskRunner(max_workers=4), threading.Event(), []

    def download() -> str:
        starts.append(1)
        release.wait(5)
        return "prices"

    async def scenario() -> str:
        flight = SingleFlight()

        def ask(patience: float):
            return flight.run("AAPL", lambda: runner.run_to_end(download), timeout_seconds=patience)

        for _ in range(4):
            waves = await asyncio.gather(*(ask(0.02) for _ in range(3)), return_exceptions=True)
            assert all(isinstance(result, asyncio.TimeoutError) for result in waves)
        latecomer = asyncio.create_task(ask(5))
        await asyncio.sleep(0.01)
        release.set()
        return await latecomer

    try:
        assert asyncio.run(scenario()) == "prices"
    finally:
        release.set()
        runner.shutdown(wait=True)
    assert len(starts) == 1


# --- A client that disconnects -----------------------------------------------


def _scope(path: str = "/api/predict") -> dict:
    return {"type": "http", "method": "POST", "path": path, "headers": []}


def test_request_is_stopped_when_the_client_disconnects() -> None:
    async def scenario() -> tuple[bool, list[int]]:
        stopped, statuses, gone = asyncio.Event(), [], asyncio.Event()

        async def app(scope, receive, send) -> None:
            await receive()
            try:
                await asyncio.sleep(10)
            except asyncio.CancelledError:
                stopped.set()
                raise

        messages = [{"type": "http.request", "body": b"{}", "more_body": False}]

        async def receive() -> dict:
            if messages:
                return messages.pop(0)
            await gone.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict) -> None:
            if message["type"] == "http.response.start":
                statuses.append(message["status"])

        request = asyncio.create_task(RequestGuardMiddleware(app)(_scope(), receive, send))
        await asyncio.sleep(0.02)
        gone.set()
        await asyncio.wait_for(request, 1)
        return stopped.is_set(), statuses

    # Nobody reads the 499; it is there for the metrics.
    assert asyncio.run(scenario()) == (True, [499])


def test_answer_that_already_started_is_finished() -> None:
    async def scenario() -> list[bytes]:
        gone, bodies = asyncio.Event(), []

        async def app(scope, receive, send) -> None:
            await send({"type": "http.response.start", "status": 200, "headers": []})
            gone.set()
            await asyncio.sleep(0.02)
            await send({"type": "http.response.body", "body": b"done", "more_body": False})

        messages = [{"type": "http.request", "body": b"", "more_body": False}]

        async def receive() -> dict:
            if messages:
                return messages.pop(0)
            await gone.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict) -> None:
            if message["type"] == "http.response.body":
                bodies.append(message["body"])

        await RequestGuardMiddleware(app)(_scope(), receive, send)
        return bodies

    assert asyncio.run(scenario()) == [b"done"]


def test_cancelling_the_request_itself_cancels_the_app() -> None:
    async def scenario() -> bool:
        stopped = asyncio.Event()

        async def app(scope, receive, send) -> None:
            try:
                await asyncio.sleep(10)
            finally:
                stopped.set()

        messages = [{"type": "http.request", "body": b"", "more_body": False}]

        async def receive() -> dict:
            if messages:
                return messages.pop(0)
            await asyncio.Event().wait()
            raise AssertionError

        async def send(_message: dict) -> None: ...

        request = asyncio.create_task(RequestGuardMiddleware(app)(_scope(), receive, send))
        await asyncio.sleep(0.02)
        request.cancel()
        with pytest.raises(asyncio.CancelledError):
            await request
        return stopped.is_set()

    assert asyncio.run(scenario())
