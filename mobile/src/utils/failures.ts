// What to say when a request fails: what happened, and what to do next. Same words as
// frontend/js/failures.js, except where a phone needs its own.

import type { AssetId } from "@/api/client";
import type { ApiError } from "@/api/errors";
import type { Notice } from "@/utils/words";

export interface FailureContext {
  asset?: AssetId | null;
  /** What the phone says about its connection; undefined when it does not know. */
  isConnected?: boolean;
}

const PROVIDER_DOWN: Notice = {
  title: "Yahoo Finance did not answer",
  text: "Aurion gets its prices there. This usually passes within a few minutes.",
};
const TOO_SLOW: Notice = {
  title: "The prices took too long to arrive",
  text: "Aurion stopped waiting. A second try is often faster, because part of the work is kept.",
};

const FIXED: Record<string, Notice> = {
  rate_limited: {
    title: "Too many requests in one minute",
    text: "Everyone gets a fixed number, so that the price source keeps answering.",
  },
  provider_unavailable: PROVIDER_DOWN,
  quote_unavailable: PROVIDER_DOWN,
  timeout: TOO_SLOW,
  market_data_timeout: TOO_SLOW,
  forecast_timeout: TOO_SLOW,
  top_assets_timeout: TOO_SLOW,
  unreadable: {
    title: "The answer could not be read",
    text: "It was incomplete or contradicted itself, so Aurion does not show it. Try again, or update the app if it keeps happening.",
  },
  invalid_market_data: {
    title: "The price source sent unusable prices",
    text: "Aurion does not forecast from damaged data. Try again later.",
  },
  invalid_request: {
    title: "This link asks for something Aurion cannot do",
    text: "Search for the asset again to start from a working link.",
  },
  not_configured: {
    title: "This build of the app has no server address",
    text: "It was made without EXPO_PUBLIC_API_BASE_URL, so it cannot ask for prices.",
  },
};

function offline({ isConnected }: FailureContext): Notice {
  return isConnected === false
    ? { title: "You are offline", text: "New forecasts need a connection." }
    : { title: "Aurion cannot be reached", text: "The server did not answer. Check your connection, then try again." };
}

function notFound({ asset }: FailureContext): Notice {
  if (asset?.assetType === "crypto") {
    return { title: `No coin found for ${asset.symbol}`, text: "Use the symbol of the coin, such as BTC, ETH or SOL." };
  }
  return {
    title: `No prices found for ${asset?.symbol ?? "this symbol"}`,
    text: "Outside the US a symbol ends in its exchange: INGA.AS for Amsterdam, KBC.BR for Brussels, SHEL.L for London, SAP.DE for Frankfurt.",
  };
}

function wrongType({ asset }: FailureContext): Notice {
  const symbol = asset?.symbol ?? "This symbol";
  return asset?.assetType === "crypto"
    ? { title: `${symbol} is a stock or fund, not a coin`, text: "Open it as a stock to see its forecast." }
    : { title: `${symbol} is a coin, not a stock`, text: "Open it as a coin to see its forecast." };
}

export function describeFailure(error: ApiError, context: FailureContext = {}): Notice {
  const name = context.asset?.symbol;
  switch (error.code) {
    case "offline":
      return offline(context);
    case "not_found":
      return notFound(context);
    case "wrong_asset_type":
      return wrongType(context);
    case "insufficient_history":
      return {
        title: `Too little price history for ${name ?? "this asset"}`,
        text: "Aurion needs at least 60 trading days to say how much a price moves. Try again once it has traded for longer.",
      };
    case "no_recent_prices":
      return { title: `${name ?? "This asset"} no longer has new prices`, text: error.message };
  }
  const reference = error.requestId ? ` If you report it, mention ${error.requestId}.` : "";
  return FIXED[error.code] ?? {
    title: "Something went wrong at our end",
    text: `Try again in a moment.${reference}`,
  };
}
