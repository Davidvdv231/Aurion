import React from "react";
import Svg, { Path } from "react-native-svg";

import { useTheme } from "@/theme/theme";

const PATHS = {
  bookmark: "M5 3.75h10v13l-5-3.6-5 3.6z",
  notice: "M10 5.2v6.2M10 14v1.4",
  pass: "M4.5 10.6l3.6 3.6 7.4-8.4",
  fail: "M5.5 5.5l9 9M14.5 5.5l-9 9",
  search: "M9 15.2a6.2 6.2 0 1 0 0-12.4 6.2 6.2 0 0 0 0 12.4M13.6 13.6l4 4",
  share: "M10 12.6V3M6.4 6.2L10 2.7l3.6 3.5M6.6 9H4.2v8h11.6V9h-2.4",
  back: "M12.6 3.8L6.4 10l6.2 6.2",
} as const;

/** Large text next to it may not squeeze it. */
const KEEP_SIZE = { flexShrink: 0 };

export type IconName = keyof typeof PATHS;

interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
  filled?: boolean;
}

/** Decoration next to a text or inside a control that has a name of its own. */
export function Icon({ name, size = 20, color, filled = false }: IconProps) {
  const { colors } = useTheme();
  const ink = color ?? colors.ink;
  return (
    <Svg width={size} height={size} viewBox="0 0 20 20" aria-hidden style={KEEP_SIZE}>
      <Path d={PATHS[name]} fill={filled ? ink : "none"} stroke={ink} strokeWidth={1.7} />
    </Svg>
  );
}
