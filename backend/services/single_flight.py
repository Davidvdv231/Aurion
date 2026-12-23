"""Let identical requests that arrive together share one piece of work."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, TypeVar
from weakref import WeakKeyDictionary

T = TypeVar("T")

# The first element names the kind of work ("history", "forecast"); the rest says which.
Key = tuple[Any, ...]


@dataclass(slots=True)
class _Flight:
    task: asyncio.Task[Any]
    callers: int = 0


class SingleFlight:
    """Run one task per key at a time; callers that join later await the same result.

    Nothing is kept after the work finishes, so this is not a cache. A caller that leaves does not
    disturb the others, a failure reaches everyone who was waiting for it, and the work is cancelled
    when the last caller has left.
    """

    def __init__(self, on_share: Callable[[str], None] | None = None) -> None:
        self._on_share = on_share
        self._flights: WeakKeyDictionary[asyncio.AbstractEventLoop, dict[Key, _Flight]] = (
            WeakKeyDictionary()
        )

    def is_running(self, key: Key) -> bool:
        """Whether a call with this key would join work that is already under way."""
        flight = self._flights.get(asyncio.get_running_loop(), {}).get(key)
        return flight is not None and not flight.task.done()

    async def run(
        self,
        key: Key,
        work: Callable[[], Awaitable[T]],
        *,
        timeout_seconds: float | None = None,
    ) -> T:
        """The shared result. `timeout_seconds` limits how long this caller waits, not the work."""
        while True:
            flight = self._join(key, work)
            try:
                return await asyncio.wait_for(asyncio.shield(flight.task), timeout_seconds)
            except asyncio.CancelledError:
                caller = asyncio.current_task()
                if caller is None or caller.cancelling() or not flight.task.cancelled():
                    raise
                # The work was being stopped for lack of callers when this one joined.
            finally:
                flight.callers -= 1
                if flight.callers == 0 and not flight.task.done():
                    flight.task.cancel()

    def _join(self, key: Key, work: Callable[[], Awaitable[T]]) -> _Flight:
        flights = self._flights.setdefault(asyncio.get_running_loop(), {})
        flight = flights.get(key)
        if flight is None or flight.task.done():
            flight = _Flight(asyncio.ensure_future(work()))  # type: ignore[arg-type]
            flights[key] = flight
            flight.task.add_done_callback(lambda finished: self._forget(flights, key, finished))
        elif self._on_share is not None:
            self._on_share(str(key[0]))
        flight.callers += 1
        return flight

    @staticmethod
    def _forget(flights: dict[Key, _Flight], key: Key, finished: asyncio.Task[Any]) -> None:
        flight = flights.get(key)
        if flight is not None and flight.task is finished:
            del flights[key]
        if not finished.cancelled():
            # Mark the exception as seen: every caller may have left already.
            finished.exception()
