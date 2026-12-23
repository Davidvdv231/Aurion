// What to say when a request fails: what happened, and what to do next.

const PROVIDER_DOWN = {
  title: "Yahoo Finance did not answer",
  text: "Aurion gets its prices there. This usually passes within a few minutes.",
};
const TOO_SLOW = {
  title: "The prices took too long to arrive",
  text: "Aurion stopped waiting. A second try is often faster, because part of the work is kept.",
};

const WORDS = {
  offline: () => (navigator.onLine === false
    ? { title: "You are offline", text: "New forecasts need a connection." }
    : { title: "Aurion cannot be reached", text: "The server did not answer. Check your connection, then try again." }),
  rate_limited: () => ({
    title: "Too many requests in one minute",
    text: "Everyone gets a fixed number, so that the price source keeps answering.",
  }),
  provider_unavailable: () => PROVIDER_DOWN,
  quote_unavailable: () => PROVIDER_DOWN,
  timeout: () => TOO_SLOW,
  market_data_timeout: () => TOO_SLOW,
  forecast_timeout: () => TOO_SLOW,
  top_assets_timeout: () => TOO_SLOW,
  unreadable: () => ({
    title: "The answer could not be read",
    text: "It was incomplete or contradicted itself, so Aurion does not show it. Try again, or reload the page if it keeps happening.",
  }),
  invalid_market_data: () => ({
    title: "The price source sent unusable prices",
    text: "Aurion does not forecast from damaged data. Try again later.",
  }),
  not_found: (error, asset) => (asset?.assetType === "crypto"
    ? { title: `No coin found for ${asset.symbol}`, text: "Use the symbol of the coin, such as BTC, ETH or SOL." }
    : {
      title: `No prices found for ${asset?.symbol ?? "this symbol"}`,
      text: "Outside the US a symbol ends in its exchange: INGA.AS for Amsterdam, KBC.BR for Brussels, SHEL.L for London, SAP.DE for Frankfurt.",
    }),
  wrong_asset_type: (error, asset) => {
    const symbol = asset?.symbol ?? "This symbol";
    return asset?.assetType === "crypto"
      ? { title: `${symbol} is a stock or fund, not a coin`, text: "Open it as a stock to see its forecast." }
      : { title: `${symbol} is a coin, not a stock`, text: "Open it as a coin to see its forecast." };
  },
  insufficient_history: (error, asset) => ({
    title: `Too little price history for ${asset?.symbol ?? "this asset"}`,
    text: "Aurion needs at least 60 trading days to say how much a price moves. Try again once it has traded for longer.",
  }),
  no_recent_prices: (error, asset) => ({
    title: `${asset?.symbol ?? "This asset"} no longer has new prices`,
    text: error.message,
  }),
  invalid_request: () => ({
    title: "This address asks for something Aurion cannot do",
    text: "Search for the asset again to start from a working address.",
  }),
};

/** { title, text } for a failed request about `asset`. */
export function describeFailure(error, asset = null) {
  const words = WORDS[error.code]?.(error, asset);
  if (words) return words;
  return {
    title: "Something went wrong at our end",
    text: `Try again in a moment.${error.reference ? ` If you report it, mention ${error.reference}.` : ""}`,
  };
}

/** A failure that a saved copy may stand in for: the question was fine, the answer did not come. */
export function mayUseSavedCopy(error) {
  return error.retryable && error.code !== "unreadable";
}
