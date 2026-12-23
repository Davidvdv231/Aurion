"""What happens around every request: its id, its headers, its size and its client leaving."""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from typing import Final

from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from backend.logs import current_request_id
from backend.response_policy import ResponsePolicy, is_api_path

# The largest valid request, a forecast, is well under 1 kB.
MAX_REQUEST_BODY_BYTES: Final = 16 * 1024
MAX_REQUEST_ID_LENGTH: Final = 64
# Nobody receives this status; it keeps abandoned requests apart in the metrics.
CLIENT_LEFT: Final = 499


def _request_id(sent_by_client: str) -> str:
    # Goes into logs and a response header, so only harmless characters are kept.
    kept = re.sub(r"[^a-zA-Z0-9\-_]", "", sent_by_client)[:MAX_REQUEST_ID_LENGTH]
    return kept or uuid.uuid4().hex


def _route_name(scope: Scope) -> str:
    """The route's template, so the number of names stays small whatever paths people try."""
    template = getattr(scope.get("route"), "path", None)
    if template:
        return template
    return "unknown_api" if is_api_path(scope["path"]) else "static"


class RequestContextMiddleware:
    """Gives every request an id for logs and support, and counts its answer."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = _request_id(Headers(scope=scope).get("x-request-id", ""))
        scope.setdefault("state", {})["request_id"] = request_id
        token = current_request_id.set(request_id)
        started = time.perf_counter()
        status = 500

        async def send_with_id(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
                MutableHeaders(scope=message)["X-Request-Id"] = request_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_id)
        finally:
            current_request_id.reset(token)
            metrics = getattr(scope["app"].state, "metrics", None)
            if metrics is not None:
                metrics.record_http(_route_name(scope), status, time.perf_counter() - started)


class SecurityHeadersMiddleware:
    def __init__(self, app: ASGIApp, policy: ResponsePolicy) -> None:
        self.app = app
        self.policy = policy

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"]

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in self.policy.headers_for(path, message["status"]).items():
                    headers[name] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)


class _BodyTooLarge(Exception): ...


class RequestGuardMiddleware:
    """Reads the body up to a limit, and stops working on a request whose client has left."""

    def __init__(self, app: ASGIApp, max_body_bytes: int = MAX_REQUEST_BODY_BYTES) -> None:
        self.app = app
        self.max_body_bytes = max_body_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        try:
            self._check_declared_length(scope)
            body = await self._read_body(receive)
        except _BodyTooLarge:
            await self._too_large()(scope, receive, send)
            return
        if body is None:
            await Response(status_code=CLIENT_LEFT)(scope, receive, send)
            return
        await self._answer(body, scope, receive, send)

    def _check_declared_length(self, scope: Scope) -> None:
        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdecimal() and int(declared) > self.max_body_bytes:
            raise _BodyTooLarge

    async def _read_body(self, receive: Receive) -> bytes | None:
        """The whole body, or None when the client left while sending it."""
        body = b""
        while True:
            message = await receive()
            if message["type"] != "http.request":
                return None
            body += message.get("body", b"")
            if len(body) > self.max_body_bytes:
                raise _BodyTooLarge
            if not message.get("more_body", False):
                return body

    def _too_large(self) -> JSONResponse:
        error = {
            "code": "payload_too_large",
            "message": f"Request body exceeds {self.max_body_bytes // 1024}KB limit.",
            "retryable": False,
        }
        return JSONResponse(status_code=413, content={"error": error})

    async def _answer(self, body: bytes, scope: Scope, receive: Receive, send: Send) -> None:
        # With the body read, the next message can only be that the client is gone.
        departure = asyncio.ensure_future(receive())
        unread = [{"type": "http.request", "body": body, "more_body": False}]
        has_started = False

        async def replay() -> Message:
            if unread:
                return unread.pop()
            await asyncio.wait({departure})
            return {"type": "http.disconnect"}

        async def watched_send(message: Message) -> None:
            nonlocal has_started
            has_started = True
            await send(message)

        answer = asyncio.ensure_future(self.app(scope, replay, watched_send))
        try:
            await asyncio.wait({answer, departure}, return_when=asyncio.FIRST_COMPLETED)
            if not has_started:
                # Does nothing when the answer is what finished first.
                answer.cancel()
            await asyncio.wait({answer})
        finally:
            departure.cancel()
            if not answer.done():
                answer.cancel()
                await asyncio.wait({answer})
        if answer.cancelled() and not has_started:
            await Response(status_code=CLIENT_LEFT)(scope, receive, send)
            return
        answer.result()
