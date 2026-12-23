import type { NavigatorScreenParams } from "@react-navigation/native";

import type { ForecastParams } from "@/navigation/links";

export type TabParamList = {
  Markets: undefined;
  Watchlist: undefined;
  About: undefined;
};

export type RootStackParamList = {
  Intro: undefined;
  Tabs: NavigatorScreenParams<TabParamList> | undefined;
  /** `name` is only what to call it until the forecast arrives. */
  Forecast: ForecastParams & { name?: string };
};
