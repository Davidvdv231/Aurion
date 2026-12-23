// Colours, type and spacing come from design/tokens.json, which the web app reads as well.
import { createContext, useContext } from "react";
import { Platform, StyleSheet } from "react-native";

import { tokens } from "@/theme/tokens";

export type Scheme = "light" | "dark";
export type ThemeColors = Record<keyof typeof tokens.color.light, string>;

// Each weight is its own family, so Android never draws a fake bold. The web export gets a system
// font behind it in case the font files do not load.
function family(name: string, fallback: string): string {
  return Platform.OS === "web" ? `${name}, ${fallback}` : name;
}

export const fonts = {
  /** Aurion's own estimates, and nothing else. */
  estimate: family("AveriaSerifLibre_300Light", "Georgia, serif"),
  /** Measured numbers and the interface. */
  measured: family("Overpass_400Regular", 'system-ui, "Segoe UI", sans-serif'),
  strong: family("Overpass_600SemiBold", 'system-ui, "Segoe UI", sans-serif'),
};

const DEFAULT_ROOT_SIZE = 16;
const MAX_WEB_SCALE = 2;

/**
 * How much larger the reader wants text in the browser. Phones scale text themselves, but the web
 * export writes sizes in pixels, which would ignore the setting.
 */
function browserTextScale(): number {
  if (Platform.OS !== "web" || typeof document === "undefined") return 1;
  const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) ? Math.min(MAX_WEB_SCALE, Math.max(1, size / DEFAULT_ROOT_SIZE)) : 1;
}

export const WEB_TEXT_SCALE = browserTextScale();

const textSize = ({ size, line }: { size: number; line: number }) => ({
  fontSize: size * WEB_TEXT_SCALE,
  lineHeight: line * WEB_TEXT_SCALE,
});

const shared = {
  fonts,
  space: {
    xs: tokens.space[1],
    sm: tokens.space[2],
    md: tokens.space[3],
    lg: tokens.space[4],
    xl: tokens.space[5],
    xxl: tokens.space[6],
    section: tokens.space[7],
  },
  radius: tokens.size.radius,
  /** 48 on Android, 44 elsewhere: what each platform asks for. */
  target: Platform.OS === "android" ? 48 : tokens.size.target,
  /** Overpass sits high in its line. This much padding on top centres it in a control. */
  lift: 3,
  text: {
    fine: textSize(tokens.text.fine),
    small: textSize(tokens.text.small),
    body: textSize(tokens.text.body),
    lead: textSize(tokens.text.lead),
    title: textSize(tokens.text.title),
    figure: textSize(tokens.text.figure),
  },
};

export type TextSize = keyof typeof shared.text;

export const themes = {
  light: { scheme: "light" as Scheme, colors: tokens.color.light as ThemeColors, ...shared },
  dark: { scheme: "dark" as Scheme, colors: tokens.color.dark as ThemeColors, ...shared },
};

export type Theme = typeof themes.light;

export const SchemeContext = createContext<Scheme>("light");

export function useTheme(): Theme {
  return themes[useContext(SchemeContext)];
}

type NamedStyles = Parameters<typeof StyleSheet.create>[0];

/** Styles are built once per colour scheme, so components can use them like a plain StyleSheet. */
export function makeStyles<S extends NamedStyles>(factory: (theme: Theme) => S) {
  const cache: Partial<Record<Scheme, Readonly<S>>> = {};
  return function useStyles(): Readonly<S> {
    const theme = useTheme();
    return (cache[theme.scheme] ??= StyleSheet.create(factory(theme)));
  };
}
