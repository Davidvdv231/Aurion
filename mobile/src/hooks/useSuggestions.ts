import { useCallback, useEffect, useRef, useState } from "react";

import { RequestCancelled, toApiError, type ApiError } from "@/api/errors";
import type { AssetType } from "@/api/types";
import { useReturn } from "@/hooks/useReturn";
import { market } from "@/services/marketService";
import type { Asset } from "@/utils/matching";

export interface Suggestions {
  /** Null until they are known. */
  assets: Asset[] | null;
  error: ApiError | null;
  retry: () => Promise<void>;
}

interface Answer {
  assetType: AssetType;
  assets: Asset[] | null;
  error: ApiError | null;
}

/** What to look at first: trending shares or the largest coins. Saved rows when nobody answers. */
export function useSuggestions(assetType: AssetType): Suggestions {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const own = new AbortController();
    request.current = own;
    try {
      const assets = market.recentSuggestions(assetType) ?? await market.loadSuggestions(assetType, own.signal);
      if (!own.signal.aborted) setAnswer({ assetType, assets, error: null });
    } catch (error: unknown) {
      if (own.signal.aborted || error instanceof RequestCancelled) return;
      const saved = (await market.savedRows()).filter(({ quote }) => quote.asset_type === assetType);
      const assets = saved.map(({ quote }) => ({ assetType, symbol: quote.requested_symbol, name: quote.name }));
      if (!own.signal.aborted) setAnswer({ assetType, assets, error: toApiError(error) });
    }
  }, [assetType]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  useReturn((reason) => {
    if (reason === "online" && answer?.error) void load();
  });

  const isCurrent = answer?.assetType === assetType;
  return {
    assets: isCurrent ? answer.assets : market.recentSuggestions(assetType),
    error: isCurrent ? answer.error : null,
    retry: load,
  };
}
