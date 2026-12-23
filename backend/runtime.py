from __future__ import annotations

import asyncio
import math
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from contextvars import copy_context
from typing import TypeVar
from weakref import WeakKeyDictionary

T = TypeVar("T")


class BlockingTaskRunner:
    """Runs blocking work in threads, never more at once than there are threads.

    Calls beyond that wait on the event loop, where they can still be cancelled at no cost.
    `kept_free` threads are never used for calls marked `long`, so that short ones get their turn
    while long ones are queued.
    """

    def __init__(
        self,
        *,
        max_workers: int,
        kept_free: int = 0,
        thread_name_prefix: str = "",
    ) -> None:
        self._executor = ThreadPoolExecutor(
            max_workers=max_workers,
            thread_name_prefix=thread_name_prefix,
        )
        self._max_calls = max_workers
        self._max_long_calls = max(1, max_workers - kept_free)
        self._slots_by_loop: WeakKeyDictionary[
            asyncio.AbstractEventLoop, tuple[asyncio.Semaphore, asyncio.Semaphore]
        ] = WeakKeyDictionary()
        self._progress_at = -math.inf

    async def run(self, func: Callable[[], T], *, timeout_seconds: float) -> T:
        """The result, or TimeoutError. A call that has already started finishes unseen."""
        async with asyncio.timeout(timeout_seconds):
            return await asyncio.wrap_future(await self._start(func))

    async def run_to_end(self, func: Callable[[], T], *, long: bool = False) -> T:
        """Like `run` without a time limit, for work that several callers wait for.

        Cancelling stops the call only while it is queued. A thread cannot be interrupted, so once
        started the call stays pending until it is done, and whoever asks for the same thing in the
        meantime can join it instead of occupying another thread.
        """
        future = await self._start(func, long=long)
        answer = asyncio.wrap_future(future)
        while True:
            try:
                return await asyncio.shield(answer)
            except asyncio.CancelledError:
                task = asyncio.current_task()
                if future.cancel() or task is None:
                    raise
                task.uncancel()

    def seconds_since_progress(self) -> float:
        """Since a call last started or ended: small while busy, ever larger when all threads hang."""
        return time.monotonic() - self._progress_at

    def shutdown(self, *, wait: bool = False, cancel_futures: bool = True) -> None:
        self._executor.shutdown(wait=wait, cancel_futures=cancel_futures)

    def _slots(self, *, long: bool) -> tuple[asyncio.Semaphore, ...]:
        """What a call has to hold while it runs: a thread, and a place among the long calls."""
        loop = asyncio.get_running_loop()
        slots = self._slots_by_loop.get(loop)
        if slots is None:
            slots = (asyncio.Semaphore(self._max_long_calls), asyncio.Semaphore(self._max_calls))
            self._slots_by_loop[loop] = slots
        return slots if long else slots[1:]

    async def _start(self, func: Callable[[], T], *, long: bool = False) -> Future[T]:
        slots, loop = self._slots(long=long), asyncio.get_running_loop()
        taken: list[asyncio.Semaphore] = []

        def noted() -> T:
            self._progress_at = time.monotonic()
            return func()

        def release(_future: Future[T]) -> None:
            self._progress_at = time.monotonic()
            # Called in a worker thread, and asyncio.Semaphore is not thread-safe. The loop can be
            # closed already during shutdown; by then nobody waits for the slots.
            try:
                for slot in slots:
                    loop.call_soon_threadsafe(slot.release)
            except RuntimeError:
                pass

        try:
            for slot in slots:
                await slot.acquire()
                taken.append(slot)
            # The context carries the request id into the thread, for its log lines.
            future = self._executor.submit(copy_context().run, noted)
        except BaseException:
            for slot in taken:
                slot.release()
            raise
        future.add_done_callback(release)
        return future
