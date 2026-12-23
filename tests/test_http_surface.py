"""What every HTTP answer carries: the error envelope, security headers and caching rules."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.config import get_settings

YEAR = "public, max-age=31536000"
CONTENT_POLICY = (
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; "
    "img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; "
    "base-uri 'none'; form-action 'self'; object-src 'none'; frame-ancestors 'none'"
)


class _Redis:
    def register_script(self, _script):
        return lambda *_, **__: 1

    def ping(self) -> bool:
        return True

    def close(self) -> None: ...


@pytest.fixture
def production(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("REDIS_URL", "redis://unit-test")
    monkeypatch.setattr("redis.Redis.from_url", lambda *_, **__: _Redis())
    get_settings.cache_clear()
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        yield client


# --- Errors -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("method", "path", "status", "code"),
    [
        ("GET", "/api/nope", 404, "endpoint_not_found"),
        ("PUT", "/api/nope", 404, "endpoint_not_found"),
        ("GET", "/api", 404, "endpoint_not_found"),
        ("GET", "/api/predict/", 404, "endpoint_not_found"),
        ("DELETE", "/api/predict", 405, "method_not_allowed"),
        ("POST", "/api/tickers", 405, "method_not_allowed"),
    ],
)
def test_framework_errors_under_api_use_the_envelope(client, method, path, status, code) -> None:
    response = client.request(method, path)
    assert response.status_code == status
    error = response.json()["error"]
    assert error["code"] == code and error["message"] and error["retryable"] is False
    assert response.headers["Cache-Control"] == "no-store"


def test_wrong_method_names_the_right_ones(client) -> None:
    assert client.delete("/api/predict").headers["Allow"] == "GET, POST"
    assert client.post("/api/tickers").headers["Allow"] == "GET"


@pytest.mark.parametrize("body", [b"\xff\xfe{", b"[" * 10_000, b'{"symbol": "AAPL"'])
def test_unreadable_body_is_a_client_error(client, body) -> None:
    response = client.post(
        "/api/predict", content=body, headers={"Content-Type": "application/json"}
    )
    assert response.status_code in (400, 422)
    assert response.json()["error"]["code"] == "invalid_request"


def test_validation_errors_stay_small_however_many_fields_are_wrong(client) -> None:
    body = {"symbol": "AAPL", **{f"extra_{n}": n for n in range(500)}}
    response = client.post("/api/predict", json=body)
    assert response.status_code == 422
    assert len(response.json()["error"]["details"]["issues"]) <= 20


def test_missing_page_is_short_plain_text(client) -> None:
    response = client.get("/nope")
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("text/plain")
    assert "detail" not in response.text


# --- Caching of static files -------------------------------------------------


@pytest.mark.parametrize("path", ["/", "/index.html", "/sw.js", "/manifest.webmanifest"])
@pytest.mark.parametrize("environment", ["client", "production"])
def test_files_with_a_stable_name_are_revalidated(request, environment, path) -> None:
    client = request.getfixturevalue(environment)
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-cache"
    again = client.get(path, headers={"If-None-Match": response.headers["ETag"]})
    assert again.status_code == 304
    assert again.headers["Cache-Control"] == "no-cache"


@pytest.mark.parametrize("path", ["/css/tokens.css", "/js/dom.js"])
def test_styles_and_scripts_are_revalidated_in_production(production, path) -> None:
    assert production.get(path).headers["Cache-Control"] == "no-cache"


@pytest.mark.parametrize("path", ["/fonts/overpass-latin.woff2", "/icons/symbol-192.png"])
def test_fonts_and_icons_may_be_kept_for_a_year(client, path) -> None:
    assert client.get(path).headers["Cache-Control"] == YEAR
    assert client.get(path, headers={"Range": "bytes=0-9"}).headers["Cache-Control"] == YEAR


@pytest.mark.parametrize("path", ["/icons/nope.png", "/fonts/nope.woff2", "/vendor/nope.js"])
def test_missing_file_is_never_kept(client, path) -> None:
    response = client.get(path)
    assert response.status_code == 404
    assert response.headers["Cache-Control"] == "no-cache"


# --- Security headers --------------------------------------------------------


@pytest.mark.parametrize("path", ["/", "/api/health", "/api/nope", "/nope", "/js/dom.js"])
def test_every_answer_has_the_strict_policy(client, path) -> None:
    headers = client.get(path).headers
    assert headers["Content-Security-Policy"] == CONTENT_POLICY
    assert headers["Cross-Origin-Opener-Policy"] == "same-origin"
    assert headers["Cross-Origin-Resource-Policy"] == "same-origin"
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["X-Frame-Options"] == "DENY"
    assert "X-XSS-Protection" not in headers


def test_https_is_only_enforced_in_production(client, production) -> None:
    assert "Strict-Transport-Security" not in client.get("/").headers
    assert production.get("/").headers["Strict-Transport-Security"] == "max-age=31536000"


def test_api_docs_work_in_development_with_their_own_policy(client) -> None:
    page = client.get("/docs")
    policy = page.headers["Content-Security-Policy"]
    assert page.status_code == 200
    assert "script-src 'self' https://cdn.jsdelivr.net" in policy
    assert "frame-ancestors 'none'" in policy
    assert client.get("/openapi.json").status_code == 200


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_api_docs_are_absent_in_production(production, path) -> None:
    response = production.get(path)
    assert response.status_code == 404
    assert response.headers["Content-Security-Policy"] == CONTENT_POLICY
