"""Which Yahoo symbol prices which coin, by CoinGecko's id.

Ticker codes are not unique among coins, and where two share one Yahoo adds a number: UNI7083-USD is
Uniswap. Each symbol here was compared with CoinGecko on 23 December 2026: both gave the same price,
and Yahoo had at least a year of daily prices.

Left out are tokens that stand for something else: a currency (Tether, USDC), a fund, gold or another
coin.
"""

from __future__ import annotations

import re
from typing import Final

YAHOO_SYMBOL_BY_COIN: Final[dict[str, str]] = {
    "aave": "AAVE-USD",
    "algorand": "ALGO-USD",
    "aptos": "APT21794-USD",
    "arbitrum": "ARB11841-USD",
    "aster-2": "ASTER36341-USD",
    "avalanche-2": "AVAX-USD",
    "beldex": "BDX-USD",
    "binancecoin": "BNB-USD",
    "bitcoin": "BTC-USD",
    "bitcoin-cash": "BCH-USD",
    "bittensor": "TAO22974-USD",
    "canton-network": "CC37263-USD",
    "cardano": "ADA-USD",
    "chainlink": "LINK-USD",
    "cosmos": "ATOM-USD",
    "crypto-com-chain": "CRO-USD",
    "dogecoin": "DOGE-USD",
    "ethereum": "ETH-USD",
    "ethereum-classic": "ETC-USD",
    "filecoin": "FIL-USD",
    "gatechain-token": "GT-USD",
    "hedera-hashgraph": "HBAR-USD",
    "hyperliquid": "HYPE32196-USD",
    "injective-protocol": "INJ-USD",
    "internet-computer": "ICP-USD",
    "jupiter-exchange-solana": "JUP29210-USD",
    "just": "JST-USD",
    "leo-token": "LEO-USD",
    "lighter": "LIT39125-USD",
    "litecoin": "LTC-USD",
    "mantle": "MNT27075-USD",
    "midnight-3": "NIGHT39064-USD",
    "monero": "XMR-USD",
    "morpho": "MORPHO34104-USD",
    "near": "NEAR-USD",
    "nexo": "NEXO-USD",
    "okb": "OKB-USD",
    "pancakeswap-token": "CAKE-USD",
    "pepe": "PEPE24478-USD",
    "pi-network": "PI35697-USD",
    "polkadot": "DOT-USD",
    "polygon-ecosystem-token": "POL28321-USD",
    "pump-fun": "PUMP36507-USD",
    "quant-network": "QNT-USD",
    "rain": "RAIN38341-USD",
    "ripple": "XRP-USD",
    "shiba-inu": "SHIB-USD",
    "sky": "SKY33038-USD",
    "solana": "SOL-USD",
    "starknet": "STRK22691-USD",
    "stellar": "XLM-USD",
    "sui": "SUI20947-USD",
    "tron": "TRX-USD",
    "uniswap": "UNI7083-USD",
    "venice-token": "VVV35509-USD",
    "whitebit": "WBT-USD",
    "xdce-crowd-sale": "XDC-USD",
    "zcash": "ZEC-USD",
}

_NUMBERED = re.compile(r"([A-Z]+)\d+-USD")

# What people type for a numbered symbol: "UNI" and "UNI-USD" both mean UNI7083-USD.
NUMBERED_COIN_ALIASES: Final[dict[str, str]] = {
    typed: symbol
    for symbol in YAHOO_SYMBOL_BY_COIN.values()
    if (match := _NUMBERED.fullmatch(symbol))
    for typed in (match[1], f"{match[1]}-USD")
}
