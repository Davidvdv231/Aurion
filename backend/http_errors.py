"""Turn every failure into an answer: the error envelope under /api/, plain text elsewhere."""

from __future__ import annotations

import logging
from collections.abc import Mapping

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse, PlainTextResponse, Response
from starlette.routing import Match

from backend.config import Settings
from backend.errors import ApiErrorPayload, ErrorEnvelope, ServiceError
from backend.response_policy import ResponsePolicy, is_api_path

logger = logging.getLogger("stock_predictor.app")

MAX_REPORTED_ISSUES = 20
PAGE_ERRORS = {
    404: "There is no page at this address.",
    405: "This address does not accept this kind of request.",
}


def _envelope(
    request: Request, status: int, error: ApiErrorPayload, headers: Mapping[str, str] | None = None
) -> JSONResponse:
    request.app.state.metrics.record_error(error.code)
    return JSONResponse(
        status_code=status, content=jsonable_encoder(ErrorEnvelope(error=error)), headers=headers
    )


def _issues(exc: RequestValidationError) -> list[dict]:
    """What was wrong with the request, without repeating what was sent."""
    return [
        {
            **{key: value for key, value in issue.items() if key not in ("input", "ctx")},
            **({"ctx": _printable(issue["ctx"])} if isinstance(issue.get("ctx"), dict) else {}),
        }
        for issue in exc.errors()[:MAX_REPORTED_ISSUES]
    ]


def _printable(context: dict) -> dict:
    return {
        key: str(value) if isinstance(value, Exception) else value for key, value in context.items()
    }


def _allowed_methods(request: Request) -> list[str]:
    """The methods this address does accept. Empty when no endpoint lives there."""
    matching = (
        route.methods
        for route in request.app.routes
        if getattr(route, "methods", None) and route.matches(request.scope)[0] is Match.PARTIAL
    )
    return sorted({method for methods in matching for method in methods})


def _api_error(request: Request, exc: HTTPException) -> JSONResponse:
    """Errors raised by the framework before any code of ours ran."""
    if exc.status_code not in (404, 405):
        error = ApiErrorPayload(code="invalid_request", message="The request could not be read.")
        return _envelope(request, exc.status_code, error, exc.headers)
    # The web app is mounted at "/" and catches what no endpoint took, so its 404 or 405 says
    # nothing about the endpoints.
    allowed = _allowed_methods(request)
    if allowed:
        names = " or ".join(allowed)
        error = ApiErrorPayload(code="method_not_allowed", message=f"Use {names} for this address.")
        return _envelope(request, 405, error, {"Allow": ", ".join(allowed)})
    error = ApiErrorPayload(
        code="endpoint_not_found",
        message="There is no endpoint at this address. The README lists the ones that exist.",
    )
    return _envelope(request, 404, error)


def _cors_headers(request: Request, settings: Settings) -> dict[str, str]:
    origin = request.headers.get("origin")
    if not origin:
        return {}
    exposed = {"Access-Control-Expose-Headers": "X-Request-Id, Retry-After"}
    if "*" in settings.cors_allow_origins:
        return {"Access-Control-Allow-Origin": "*", **exposed}
    if origin in settings.cors_allow_origins:
        return {"Access-Control-Allow-Origin": origin, "Vary": "Origin", **exposed}
    return {}


def install_error_handlers(app: FastAPI, settings: Settings, policy: ResponsePolicy) -> None:
    @app.exception_handler(ServiceError)
    async def service_error(request: Request, exc: ServiceError) -> JSONResponse:
        wait = {"Retry-After": str(settings.rate_limit_window_seconds)}
        return _envelope(
            request,
            exc.status_code,
            exc.to_envelope().error,
            wait if exc.code == "rate_limited" else None,
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        error = ApiErrorPayload(
            code="invalid_request",
            message="Invalid request payload.",
            details={"issues": _issues(exc)},
        )
        return _envelope(request, 422, error)

    @app.exception_handler(HTTPException)
    async def framework_error(request: Request, exc: HTTPException) -> Response:
        if is_api_path(request.url.path):
            return _api_error(request, exc)
        text = PAGE_ERRORS.get(exc.status_code, "The request could not be handled.")
        return PlainTextResponse(text, status_code=exc.status_code, headers=exc.headers)

    @app.exception_handler(Exception)
    async def unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        request_id = getattr(request.state, "request_id", None) or "unknown"
        logger.error("Unhandled application error", exc_info=exc, extra={"request_id": request_id})
        # This answer is made outside all middleware, so it needs their headers added here.
        headers = {
            **policy.headers_for(request.url.path, 500),
            **_cors_headers(request, settings),
            "X-Request-Id": request_id,
        }
        error = ApiErrorPayload(
            code="internal_error",
            message="Internal server error.",
            details={"request_id": request_id},
        )
        return _envelope(request, 500, error, headers)
