import React from "react";
import { Text, type TextProps } from "react-native";

import { useTheme, WEB_TEXT_SCALE, type TextSize } from "@/theme/theme";

interface CopyProps extends Omit<TextProps, "maxFontSizeMultiplier"> {
  size?: TextSize;
  tone?: "ink" | "ink2" | "ink3" | "miss" | "mark" | "page";
  strong?: boolean;
  /** Aurion's own estimates get their own typeface. Measured numbers never do. */
  estimate?: boolean;
  /** Digits of equal width, for numbers under each other or numbers that change. */
  tabular?: boolean;
  /** How far it may grow with the text setting, where there is no room for more. */
  most?: number;
}

/** All text in the app: one place that ties sizes, faces and colours together. */
export function Copy({ size = "body", tone = "ink", strong, estimate, tabular, most, style, ...props }: CopyProps) {
  const { colors, fonts, text } = useTheme();
  const face = estimate ? fonts.estimate : strong ? fonts.strong : fonts.measured;
  return (
    <Text
      {...props}
      maxFontSizeMultiplier={most}
      style={[text[size], { fontFamily: face, color: colors[tone] }, most !== undefined && limited(text[size], most), tabular && TABULAR, style]}
    />
  );
}

const TABULAR = { fontVariant: ["tabular-nums" as const] };

/** The browser has no such limit of its own, so there the size itself is taken back. */
function limited({ fontSize, lineHeight }: { fontSize: number; lineHeight: number }, most: number) {
  const shrink = Math.min(1, most / WEB_TEXT_SCALE);
  return { fontSize: fontSize * shrink, lineHeight: lineHeight * shrink };
}

interface HeadingProps extends Omit<CopyProps, "role"> {
  level?: 1 | 2 | 3;
}

export function Heading({ level = 2, size = "title", strong = true, ...props }: HeadingProps) {
  return <Copy {...props} size={size} strong={strong} role="heading" aria-level={level} />;
}
