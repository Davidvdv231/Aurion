"""Whose request is this? The answer decides whose rate limit it counts against."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.services.client_address import client_identifier, parse_networks

PROXY = "10.0.0.1"
TRUSTED = parse_networks(("10.0.0.0/8", "2001:db8:ffff::/48"))


@pytest.mark.parametrize(
    ("forwarded", "expected"),
    [
        (["203.0.113.99, 198.51.100.44"], "198.51.100.44"),
        (["spoofed, 198.51.100.44, 10.0.0.2"], "198.51.100.44"),
        # A proxy may add a second header line instead of extending the first one.
        (["6.6.6.6", "198.51.100.44"], "198.51.100.44"),
        (["6.6.6.6", "198.51.100.44, 10.0.0.2"], "198.51.100.44"),
        (["198.51.100.44:51234"], "198.51.100.44"),
        (["::ffff:198.51.100.44"], "198.51.100.44"),
        (["203.0.113.99, garbage"], PROXY),
        (["203.0.113.99, "], PROXY),
        ([], PROXY),
        (["10.0.0.3, 10.0.0.2"], PROXY),
    ],
)
def test_nearest_address_a_trusted_proxy_saw_is_the_client(forwarded, expected) -> None:
    assert client_identifier(PROXY, forwarded, TRUSTED) == expected


@pytest.mark.parametrize("peer", [PROXY, "::ffff:10.0.0.1", "2001:db8:ffff::7"])
def test_trusted_proxy_is_recognised_however_its_address_is_written(peer) -> None:
    assert client_identifier(peer, ["198.51.100.44"], TRUSTED) == "198.51.100.44"


def test_unknown_peer_cannot_speak_for_others() -> None:
    assert client_identifier("198.51.100.7", ["203.0.113.9"], TRUSTED) == "198.51.100.7"
    assert client_identifier("198.51.100.7", ["203.0.113.9"], ()) == "198.51.100.7"


@pytest.mark.parametrize(
    "address",
    [
        "2001:db8:1:2::1",
        "2001:0db8:0001:0002:ffff::9",
        "[2001:db8:1:2::5]",
        "[2001:db8:1:2::5]:443",
    ],
)
def test_one_ipv6_network_counts_as_one_client(address) -> None:
    # A home or a server gets a whole /64 and can use a new address for every request.
    assert client_identifier(PROXY, [address], TRUSTED) == "2001:db8:1:2::/64"


def test_direct_ipv6_peers_are_grouped_too() -> None:
    assert client_identifier("2001:db8:1:2::1", [], ()) == "2001:db8:1:2::/64"
    assert client_identifier("fe80::1%eth0", [], ()) == "fe80::/64"


def test_missing_peer_still_has_an_identity() -> None:
    assert client_identifier(None, ["203.0.113.9"], TRUSTED) == "unknown"


def test_endless_chain_of_proxies_is_not_followed() -> None:
    chain = ", ".join(["203.0.113.9", *["10.0.0.2"] * 5_000])
    assert client_identifier(PROXY, [chain], TRUSTED) == PROXY


def test_spoofed_first_header_line_does_not_reset_the_limit(monkeypatch) -> None:
    monkeypatch.setenv("TRUSTED_PROXY_IPS", "10.0.0.0/8")
    monkeypatch.setenv("RATE_LIMIT_MAX_REQUESTS_SEARCH", "2")
    with TestClient(create_app(), client=(PROXY, 50000)) as client:
        codes = [
            client.get(
                "/api/tickers",
                headers=[("x-forwarded-for", f"6.6.6.{n}"), ("x-forwarded-for", "198.51.100.44")],
            ).status_code
            for n in range(4)
        ]
    assert codes == [200, 200, 429, 429]
