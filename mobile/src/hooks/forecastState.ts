// What the forecast screen shows while an answer is asked for, arrives or fails. Pure, so every
// step can be tested without a phone.

import type { ForecastQuery } from "@/api/client";
import { mayUseSavedCopy, type ApiError } from "@/api/errors";
import type { PredictResponse } from "@/api/types";
import { forecastKey } from "@/storage/savedForecasts";
import { isSameAsset } from "@/utils/symbols";

export interface ShownForecast {
  /** The question it answers, which can be an earlier one while the next answer is on its way. */
  query: ForecastQuery;
  forecast: PredictResponse;
  /** Read from the phone, not just received. */
  isSavedCopy: boolean;
}

export interface ForecastState {
  query: ForecastQuery;
  shown: ShownForecast | null;
  isWorking: boolean;
  error: ApiError | null;
}

export type ForecastEvent =
  | { type: "asked"; query: ForecastQuery; known: PredictResponse | null }
  | { type: "refreshed"; query: ForecastQuery }
  | { type: "found"; query: ForecastQuery; forecast: PredictResponse }
  | { type: "answered"; query: ForecastQuery; forecast: PredictResponse }
  | { type: "failed"; query: ForecastQuery; error: ApiError };

export function startForecast(query: ForecastQuery, known: PredictResponse | null): ForecastState {
  return {
    query,
    shown: known && { query, forecast: known, isSavedCopy: false },
    isWorking: !known,
    error: null,
  };
}

const isSameQuestion = (first: ForecastQuery, second: ForecastQuery): boolean => forecastKey(first) === forecastKey(second);

function afterFailure(state: ForecastState, error: ApiError): ForecastState {
  const isAnswer = state.shown !== null && isSameQuestion(state.shown.query, state.query);
  // Numbers that answer another question must not stay under this one, and a refusal of the
  // question itself says that a saved answer is no longer right.
  const keep = isAnswer && mayUseSavedCopy(error);
  return { ...state, shown: keep ? state.shown : null, isWorking: false, error };
}

export function forecastReducer(state: ForecastState, event: ForecastEvent): ForecastState {
  if (event.type === "asked") {
    if (event.known) return startForecast(event.query, event.known);
    const stays = state.shown !== null && isSameAsset(state.shown.query, event.query);
    return { query: event.query, shown: stays ? state.shown : null, isWorking: true, error: null };
  }
  // An answer to a question that is no longer on the screen.
  if (!isSameQuestion(state.query, event.query)) return state;
  switch (event.type) {
    case "refreshed":
      return { ...state, isWorking: true, error: null };
    case "found":
      if (!state.isWorking && !state.error) return state;
      return { ...state, shown: { query: event.query, forecast: event.forecast, isSavedCopy: true } };
    case "answered":
      return { ...state, shown: { query: event.query, forecast: event.forecast, isSavedCopy: false }, isWorking: false, error: null };
    case "failed":
      return afterFailure(state, event.error);
  }
}
