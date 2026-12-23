import { useCallback, useEffect, useReducer, useRef } from "react";

import type { ForecastQuery } from "@/api/client";
import { RequestCancelled, toApiError } from "@/api/errors";
import { forecastReducer, startForecast, type ForecastState } from "@/hooks/forecastState";
import { useReturn } from "@/hooks/useReturn";
import { market } from "@/services/marketService";
import { forecastKey } from "@/storage/savedForecasts";

const REFRESH_AFTER_MS = 15 * 60_000;

export interface ForecastRequest extends ForecastState {
  /** Done when the answer is in, or has failed. */
  refresh: () => Promise<void>;
}

/** One forecast: a saved copy at once when there is one, and the new answer behind it. */
export function useForecast(query: ForecastQuery): ForecastRequest {
  const key = forecastKey(query);
  const [state, dispatch] = useReducer(forecastReducer, query, (first) => startForecast(first, market.recentForecast(first)));
  const request = useRef<AbortController | null>(null);
  const current = useRef({ query, askedAt: 0 });

  const load = useCallback(async (asked: ForecastQuery) => {
    request.current?.abort();
    const own = new AbortController();
    request.current = own;
    current.current = { query: asked, askedAt: Date.now() };
    try {
      const forecast = await market.loadForecast(asked, own.signal);
      if (!own.signal.aborted) dispatch({ type: "answered", query: asked, forecast });
    } catch (error: unknown) {
      if (own.signal.aborted || error instanceof RequestCancelled) return;
      dispatch({ type: "failed", query: asked, error: toApiError(error) });
    }
  }, []);

  useEffect(() => {
    let isCurrent = true;
    const known = market.recentForecast(query);
    dispatch({ type: "asked", query, known });
    if (!known) {
      market.savedForecast(query).then(async (copy) => {
        if (!isCurrent) return;
        if (copy) dispatch({ type: "found", query, forecast: copy });
        await load(query);
      });
    }
    return () => {
      isCurrent = false;
      request.current?.abort();
    };
    // The key stands for the whole query; the object itself is new on every render.
  }, [key, load]);

  const refresh = useCallback(() => {
    dispatch({ type: "refreshed", query });
    return load(query);
  }, [key, load]);

  useReturn((reason) => {
    const isOld = Date.now() - Date.parse(state.shown?.forecast.generated_at ?? "") > REFRESH_AFTER_MS;
    const failedOffline = state.error?.kind === "offline";
    if (!state.isWorking && (reason === "online" ? failedOffline : isOld)) void refresh();
  });

  return { ...state, refresh };
}
