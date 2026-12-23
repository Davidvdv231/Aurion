"""Security and caching headers, decided from the path and the status of an answer."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

CONTENT_POLICY: Final = "; ".join(
    (
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "font-src 'self'",
        "img-src 'self' data:",
        "connect-src 'self'",
        "manifest-src 'self'",
        "worker-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
    )
)
# Swagger UI comes from a CDN, starts with an inline script and sets inline styles. This page only
# exists outside production.
DOCS_CONTENT_POLICY: Final = "; ".join(
    (
        "default-src 'none'",
        "script-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'",
        "style-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'",
        "img-src 'self' data: https://fastapi.tiangolo.com",
        "connect-src 'self'",
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    )
)
COMMON_HEADERS: Final = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    # Only stops other sites from embedding a response. Requests that CORS allows still work.
    "Cross-Origin-Resource-Policy": "same-origin",
}
HTTPS_ONLY: Final = "max-age=31536000"

LONG_LIVED_FOLDERS: Final = ("/fonts/", "/icons/")
LONG_LIVED: Final = "public, max-age=31536000"
USABLE_STATUSES: Final = frozenset({200, 206, 304})


def is_api_path(path: str) -> bool:
    return path == "/api" or path.startswith("/api/")


def _cache_rule(path: str, status: int) -> str:
    if is_api_path(path):
        return "no-store"
    if path.startswith(LONG_LIVED_FOLDERS) and status in USABLE_STATUSES:
        return LONG_LIVED
    # Everything else keeps its name when its content changes, so browsers have to ask. They get a
    # short 304 when nothing changed.
    return "no-cache"


@dataclass(frozen=True, slots=True)
class ResponsePolicy:
    is_production: bool
    docs_path: str | None = None

    def headers_for(self, path: str, status: int) -> dict[str, str]:
        is_docs_page = self.docs_path is not None and path == self.docs_path
        return {
            **COMMON_HEADERS,
            "Content-Security-Policy": DOCS_CONTENT_POLICY if is_docs_page else CONTENT_POLICY,
            "Cache-Control": _cache_rule(path, status),
            **({"Strict-Transport-Security": HTTPS_ONLY} if self.is_production else {}),
        }
