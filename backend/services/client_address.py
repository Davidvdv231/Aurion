"""Work out which client a request belongs to, so rate limits count the right one.

Uvicorn runs with --no-proxy-headers, so the peer address here is the real TCP peer. Only a peer
listed in TRUSTED_PROXY_IPS may speak for somebody else through X-Forwarded-For.
"""

from __future__ import annotations

import ipaddress
from collections.abc import Iterable, Sequence
from typing import Final

Address = ipaddress.IPv4Address | ipaddress.IPv6Address
Network = ipaddress.IPv4Network | ipaddress.IPv6Network

# More proxies than any real deployment has. Stops a request from making us read a long list.
MAX_PROXIES: Final = 16
# The smallest block an IPv6 user gets. Its owner can use every address in it.
IPV6_CLIENT_PREFIX: Final = 64


def parse_networks(entries: Iterable[str]) -> tuple[Network, ...]:
    """The networks for addresses and CIDR blocks that backend/config.py already checked."""
    return tuple(ipaddress.ip_network(entry, strict=False) for entry in entries)


def _without_port(text: str) -> str:
    """ "203.0.113.9:51234" and "[2001:db8::1]:443", as some proxies write them."""
    if text.startswith("["):
        return text[1:].partition("]")[0]
    host, colon, _port = text.partition(":")
    return host if colon and "." in host else text


def parse_address(text: str) -> Address | None:
    try:
        address = ipaddress.ip_address(_without_port(text.strip()))
    except ValueError:
        return None
    # A dual-stack socket reports IPv4 peers as ::ffff:203.0.113.9.
    mapped = getattr(address, "ipv4_mapped", None)
    return mapped or address


def _is_trusted(address: Address, trusted: Sequence[Network]) -> bool:
    return any(address in network for network in trusted if network.version == address.version)


def _name(address: Address) -> str:
    if isinstance(address, ipaddress.IPv4Address):
        return str(address)
    block = ipaddress.ip_network((address.packed, IPV6_CLIENT_PREFIX), strict=False)
    return str(block)


def client_identifier(
    peer: str | None, forwarded_lines: Sequence[str], trusted: Sequence[Network]
) -> str:
    """A name for the client: an IPv4 address or an IPv6 /64 block.

    `forwarded_lines` holds every X-Forwarded-For line in order. A proxy may extend the line it
    received or add its own, so all lines together form one chain.
    """
    peer_address = parse_address(peer or "")
    if peer_address is None:
        return peer or "unknown"
    if not _is_trusted(peer_address, trusted):
        return _name(peer_address)

    # From the trusted edge inward: everything left of the first unknown address may be invented
    # by that client.
    chain = ",".join(forwarded_lines).rsplit(",", MAX_PROXIES)[-MAX_PROXIES:]
    for text in reversed(chain):
        address = parse_address(text)
        if address is None:
            break
        if not _is_trusted(address, trusted):
            return _name(address)
    return _name(peer_address)
