import React from "react";
import Svg, { Circle, Ellipse, G, Path } from "react-native-svg";

import { useTheme } from "@/theme/theme";

/** A line of closing prices that becomes a forecast: every bar holds the same area. */
export const SYMBOL_PATH =
  "M1.6 12h7v2h-7zM10.2 9h4.25v8H10.2zM15.85 6.5h2.615v13H15.85zM19.865 3.5h1.789v19h-1.789zM23.054 0h1.308v26h-1.308z";

export function AurionSymbol({ size }: { size: number }) {
  const { colors } = useTheme();
  return (
    <Svg width={size} height={size} viewBox="0 0 26 26" aria-hidden>
      <Path d={SYMBOL_PATH} fill={colors.ink} />
    </Svg>
  );
}

const WORDMARK = { width: 172, height: 48 };

/** The name, drawn: its strokes get thinner from left to right like the ink of a forecast. */
export function Wordmark({ height }: { height: number }) {
  const { colors } = useTheme();
  return (
    <Svg width={(height * WORDMARK.width) / WORDMARK.height} height={height} viewBox={`0 0 ${WORDMARK.width} ${WORDMARK.height}`} aria-hidden>
      <G fill="none" stroke={colors.ink} strokeMiterlimit={1.5}>
        <Path strokeWidth={6.4} d="M3.4 44L15.6 5.2h1.8L29.6 44M8.4 31.6h16.2" />
        <Path strokeWidth={5.4} d="M40.7 16v16.2a7.6 7.6 0 0 0 7.6 9.2c5 0 8.6-3.6 8.6-9M56.9 16v28" />
        <Path strokeWidth={4.5} d="M69.3 44V16M69.3 28.6c0-6.6 4-10.6 11-10.6" />
        <Path strokeWidth={3.8} d="M89.4 16v28" />
        <Ellipse strokeWidth={3.1} cx={112.6} cy={30} rx={13.6} ry={12.9} />
        <Path strokeWidth={2.5} d="M138.4 44V16M138.4 29.6c0-7.6 5-12.5 12.6-12.5s12.6 4.9 12.6 12.5V44" />
      </G>
      <Circle cx={89.4} cy={7} r={3.1} fill={colors.ink} />
    </Svg>
  );
}
