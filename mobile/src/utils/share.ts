import { Platform, Share } from "react-native";

import { apiBaseUrl } from "@/api/client";
import type { PredictResponse } from "@/api/types";
import { webAppLink, type ForecastParams } from "@/navigation/links";
import { assetName, record, statement } from "@/utils/words";

/** The forecast in two sentences. The record goes along, so the range never travels alone. */
export function shareText(forecast: PredictResponse): string {
  const { text } = statement(forecast);
  const { held, title } = record(forecast.evaluation);
  const tested = held === null ? title : `In tests, the price ended inside such a range ${held} times in 100`;
  return `${assetName(forecast)}: ${text.charAt(0).toLowerCase()}${text.slice(1)}. ${tested}.`;
}

export type ShareResult = "shared" | "copied" | "failed";

async function shareInBrowser(message: string, url: string): Promise<ShareResult> {
  try {
    if (typeof navigator.share === "function") {
      await navigator.share({ text: message, url });
      return "shared";
    }
    await navigator.clipboard.writeText(`${message} ${url}`);
    return "copied";
  } catch (error: unknown) {
    // Closing the share menu is a choice, not a failure.
    return error instanceof Error && error.name === "AbortError" ? "shared" : "failed";
  }
}

export async function shareForecast(forecast: PredictResponse, params: ForecastParams): Promise<ShareResult> {
  const message = shareText(forecast);
  const url = webAppLink(apiBaseUrl(), params);
  if (Platform.OS === "web") return shareInBrowser(message, url);
  try {
    // Android only knows `message`; iOS shows the link as one when it is given apart.
    await Share.share(Platform.OS === "ios" ? { message, url } : { message: `${message} ${url}` });
    return "shared";
  } catch {
    return "failed";
  }
}
