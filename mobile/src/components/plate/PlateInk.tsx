import React, { memo } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, G, Path } from "react-native-svg";

import { Reveal } from "@/components/plate/Reveal";
import { xOf, yOf, type PlateLayout } from "@/figure/plate";
import { useTheme } from "@/theme/theme";

/** Room for the ends of the edges and their halo outside the first and last column. */
const BLEED = 3;

interface PlateInkProps {
  layout: PlateLayout;
  lastClose: number;
  stamp: string;
}

export function InkLayers({ ink }: Pick<PlateLayout, "ink">) {
  const { colors } = useTheme();
  return <>{ink.map(({ opacity, path }, index) => <Path key={index} d={path} fill={colors.ink} fillOpacity={opacity} />)}</>;
}

/** The dashes ink the share of each edge on which the range held. The halo keeps the gaps visible. */
export function Edges({ edges }: Pick<PlateLayout, "edges">) {
  const { colors } = useTheme();
  return (
    <G fill="none">
      {edges.map(({ path }) => <Path key={`${path} halo`} d={path} stroke={colors.plate} strokeWidth={4} />)}
      {edges.map(({ path, dash }) => (
        <Path key={path} d={path} stroke={colors.ink} strokeWidth={1.75} strokeDasharray={dash.pattern} strokeDashoffset={dash.offset} />
      ))}
    </G>
  );
}

/** Everything that does not change while someone reads the chart. */
export const PlateInk = memo(function PlateInk({ layout, lastClose, stamp }: PlateInkProps) {
  const { colors } = useTheme();
  const { width, height, inkLeft, inkRight, ink, edges } = layout;
  const left = inkLeft - BLEED;
  const inkWidth = inkRight - inkLeft + BLEED * 2;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
      <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
        <Path d={layout.crosses} stroke={colors.rule} strokeWidth={1} />
      </Svg>
      <Reveal left={left} width={inkWidth} height={height} stamp={stamp}>
        <Svg width={inkWidth} height={height} viewBox={`${left} 0 ${inkWidth} ${height}`}>
          <InkLayers ink={ink} />
          <Edges edges={edges} />
        </Svg>
      </Reveal>
      <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
        <G fill="none" strokeLinejoin="round">
          <Path d={layout.line} stroke={colors.ink} strokeWidth={2} />
          {layout.overlay && <Path d={layout.overlay} stroke={colors.plate} strokeWidth={5} />}
          {layout.overlay && <Path d={layout.overlay} stroke={colors.mark} strokeWidth={2.25} />}
        </G>
        <Circle cx={xOf(layout, 0)} cy={yOf(layout, lastClose)} r={4} fill={colors.ink} stroke={colors.plate} strokeWidth={1.5} />
      </Svg>
    </View>
  );
});
