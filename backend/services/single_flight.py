"""Let identical requests that arrive together share one piece of work."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Hashable
from typing import Any, TypeVar
from weakref import WeakKeyDictionary

T = TypeVar("T")


class SingleFlight:
    """Run one task per key at a time; callers that join later await the same result.

    Nothing is kept after the work finishes, so this is not a cache. A caller that disconnects does
    not cancel the work for the others, and a failure reaches everyone who was waiting for it.
    """

    def __init__(self) -> None:
        self._tasks: WeakKeyDictionary[
            asyncio.AbstractEventLoop, dict[Hashable, asyncio.Task[Any]]
        ] = WeakKeyDictionary()

    async def run(self, key: Hashable, work: Callable[[], Awaitable[T]]) -> T:
        tasks = self._tasks.setdefault(asyncio.get_running_loop(), {})
        task = tasks.get(key)
        if task is None:
            task = asyncio.ensure_future(work())  # type: ignore[assignment]
            tasks[key] = task
            task.add_done_callback(lambda finished: self._forget(tasks, key, finished))
        return await asyncio.shield(task)

    @staticmethod
    def _forget(
        tasks: dict[Hashable, asyncio.Task[Any]], key: Hashable, finished: asyncio.Task[Any]
    ) -> None:
        if tasks.get(key) is finished:
            del tasks[key]
        if not finished.cancelled():
            # Mark the exception as seen: every waiter may have disconnected already.
            finished.exception()
