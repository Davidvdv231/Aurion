// One day of the chart in words: what it closed at, or what the forecast says about it.

import type { PredictResponse } from "@/api/types";
import { day as dayText, days, price, shortDay } from "@/utils/format";
import { rangeEnds } from "@/utils/words";

export interface Reading {
  title: string;
  text: string;
  /** Where to put a dot on the chart. */
  prices: number[];
}

/** `day` counts from the last close: 0 is that close, 1 the first forecast day. */
export function readDay(forecast: PredictResponse, day: number): Reading {
  const { display_currency: currency, asset_type: assetType, history } = forecast;
  if (day <= 0) {
    const point = history[history.length - 1 + day];
    if (!point) return { title: "Unknown", text: "", prices: [] };
    return { title: shortDay(point.date), text: `Closed at ${price(point.close, currency)}.`, prices: [point.close] };
  }
  const point = forecast.forecast[Math.min(day, forecast.forecast.length) - 1];
  const [low, high] = rangeEnds(point.lower, point.upper, currency);
  const [innerLow, innerHigh] = rangeEnds(point.lower_50, point.upper_50, currency);
  return {
    title: `${dayText(point.date, point.date)}, ${days(day, assetType)} ahead`,
    text: `Range ${low} to ${high}. The middle half: ${innerLow} to ${innerHigh}.`,
    prices: [point.lower, point.upper],
  };
}
