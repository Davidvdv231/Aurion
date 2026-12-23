// Ties the addresses in links.ts to React Navigation, on phones and in the web export.

import type { LinkingOptions, NavigationState, PartialState } from "@react-navigation/native";

import { formatLink, parseLink, readForecastParams, type LinkTarget } from "@/navigation/links";
import type { RootStackParamList } from "@/navigation/types";

type AnyState = NavigationState | PartialState<NavigationState>;

/** A forecast always has the markets under it, so Back leads somewhere from any link. */
export function stateFor(target: LinkTarget): PartialState<NavigationState> {
  if (target.screen !== "Forecast") {
    return { routes: [{ name: "Tabs", state: { routes: [{ name: target.screen }] } }] };
  }
  return {
    index: 1,
    routes: [{ name: "Tabs", state: { routes: [{ name: "Markets" }] } }, { name: "Forecast", params: target.params }],
  };
}

export function targetOf(state: AnyState): LinkTarget {
  const route = state.routes[state.index ?? state.routes.length - 1];
  if (route.name === "Forecast") {
    const params = readForecastParams((route.params ?? {}) as Record<string, unknown>);
    if (params) return { screen: "Forecast", params };
  }
  const tabs = route.state;
  const tab = tabs?.routes[tabs.index ?? tabs.routes.length - 1]?.name
    ?? (route.params as { screen?: string } | undefined)?.screen;
  return { screen: tab === "Watchlist" || tab === "About" ? tab : "Markets" };
}

export function createLinking(isIntroduced: () => boolean): LinkingOptions<RootStackParamList> {
  return {
    prefixes: ["aurion://"],
    getStateFromPath(path) {
      const target = parseLink(path);
      // The introduction comes first, but it never stands in front of a forecast someone shared.
      return target.screen === "Markets" && !isIntroduced() ? undefined : stateFor(target);
    },
    getPathFromState: (state) => formatLink(targetOf(state)),
  };
}
