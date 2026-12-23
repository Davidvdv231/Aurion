// What is being worked out, and that the numbers on the screen are still the earlier ones.

import type { ForecastState } from "@/hooks/forecastState";
import { currencyName, days, moment } from "@/utils/format";

export const FIRST = "Collecting prices and testing the range.";
export const SLOW = "Still working. Two years of prices are being collected and tested.";

export function progressText({ query, shown, isWorking }: ForecastState): string | null {
  if (!isWorking) return null;
  if (!shown) return FIRST;
  const { query: from, forecast } = shown;
  if (from.days !== query.days) {
    return `Working out ${days(query.days, query.assetType)} ahead. This is still the range for ${from.days}.`;
  }
  if (from.engine !== query.engine) return "Working out the new middle. This is still the earlier range.";
  if (from.currency !== query.currency) {
    return `Converting. These prices are still in ${currencyName(forecast.display_currency)}.`;
  }
  return `Checking for newer prices. This range was made on ${moment(forecast.generated_at)}.`;
}
