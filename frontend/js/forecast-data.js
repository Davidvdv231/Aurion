// Forecasts for the asset view: from memory, from the API, or from a copy on this device.

import { fetchForecast } from "./api.js";
import { askEarly, askOnce } from "./early.js";
import { forecastKey, rememberAsset, savedForecast, saveForecast } from "./library.js";
import { NATIVE } from "./router.js";
import { assetName } from "./words.js";

const MAX_AGE = 5 * 60_000;
const memory = new Map();

/** The question as the answer settles it: "INGA" is "INGA.AS", and dollars are "as traded" for a dollar asset. */
export function answeredRoute(asked, forecast) {
  const currency = asked.currency === forecast.native_currency ? NATIVE : asked.currency;
  return { ...asked, symbol: forecast.symbol, currency };
}

/** A forecast from the last few minutes, or null. */
export function recentForecast(route) {
  const known = memory.get(forecastKey(route));
  return known && Date.now() - known.at < MAX_AGE ? known.forecast : null;
}

/** The copy on this device that answers `asked`, or null. Dollars for a dollar asset are kept "as traded". */
export function savedAnswer(asked) {
  const copy = savedForecast(asked);
  if (copy || asked.currency === NATIVE) return copy;
  const native = savedForecast({ ...asked, currency: NATIVE });
  return native?.display_currency === asked.currency ? native : null;
}

/** Asks for the forecast of the first address while its view still loads. */
export function expectForecast(route) {
  askEarly(forecastKey(route), (signal) => fetchForecast(route, signal));
}

/** Ask for a forecast and keep it for Back and for when there is no connection. */
export async function loadForecast(route, signal) {
  const forecast = await askOnce(forecastKey(route), (own) => fetchForecast(route, own), signal);
  const resolved = answeredRoute(route, forecast);
  memory.set(forecastKey(resolved), { forecast, at: Date.now() });
  rememberAsset({ assetType: route.assetType, symbol: forecast.symbol, name: assetName(forecast) });
  saveForecast(resolved, forecast);
  return forecast;
}
