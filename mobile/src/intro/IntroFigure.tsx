import React, { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { G, Path } from "react-native-svg";

import type { ForecastPoint } from "@/api/types";
import { Copy } from "@/components/Copy";
import { Edges, InkLayers } from "@/components/plate/PlateInk";
import { MAX_LABEL_SCALE } from "@/components/plate/PlateLabels";
import { Reveal } from "@/components/plate/Reveal";
import { layoutPlate, xOf, yOf } from "@/figure/plate";
import { insideAndOutside } from "@/intro/pieces";
import { replay } from "@/intro/replay";
import { makeStyles, useTheme } from "@/theme/theme";
import { change } from "@/utils/format";

const BASE = 100;
const MARGINS = { top: 12, right: 58, bottom: 12, left: 0 };
const TICKS = [0, -10, -20, -30];
/** What the range before this day had held in tests, so its edges are dashed like any other. */
const HELD = 0.8;

const level = (move: number) => BASE * (1 + move / 100);

function replayForecast(): ForecastPoint[] {
  return replay.after.map((_, index) => ({
    date: "",
    predicted: BASE,
    lower: level(replay.lower[80][index]),
    upper: level(replay.upper[80][index]),
    lower_50: level(replay.lower[50][index]),
    upper_50: level(replay.upper[50][index]),
    lower_95: level(replay.lower[95][index]),
    upper_95: level(replay.upper[95][index]),
  }));
}

/** A real range that failed: the ink of 19 February 2020 and the price that left it. */
export function IntroFigure({ width, height }: { width: number; height: number }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { layout, inside, outside } = useMemo(() => {
    const after = replay.after.map(level);
    const drawn = layoutPlate({
      history: replay.past.map((move) => ({ date: "", close: level(move) })),
      forecast: replayForecast(),
      lastClose: BASE,
      held: HELD,
      // Only makes room for the fall; the line itself is drawn below in two colours.
      overlay: { before: [BASE], after },
      width, height, margins: MARGINS,
    });
    return { layout: drawn, ...insideAndOutside(drawn, [BASE, ...after], replay.lower[80].map(level)) };
  }, [width, height]);
  return (
    <View style={[styles.plate, { width, height }]} accessible role="img" aria-label="A chart of an S&P 500 fund in early 2020. The price falls out of the range two trading days after it was drawn and ends far below it.">
      <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
        <Path d={layout.crosses} stroke={colors.rule} strokeWidth={1} />
        <InkLayers ink={layout.ink} />
        <Edges edges={layout.edges} />
        <Path d={layout.line} fill="none" stroke={colors.ink} strokeWidth={2} strokeLinejoin="round" />
      </Svg>
      <Reveal left={0} width={width} height={height} stamp="intro">
        <Svg width={width} height={height}>
          <G fill="none" strokeLinejoin="round">
            <Path d={inside} stroke={colors.plate} strokeWidth={4.5} />
            <Path d={inside} stroke={colors.ink} strokeWidth={2} />
            <Path d={outside} stroke={colors.miss} strokeWidth={2.5} />
          </G>
        </Svg>
      </Reveal>
      <View style={StyleSheet.absoluteFill} aria-hidden>
        {TICKS.map((move) => (
          <Copy key={move} size="fine" tone="ink2" tabular numberOfLines={1} most={MAX_LABEL_SCALE}
            style={[styles.tick, { top: yOf(layout, level(move)) - 9, left: xOf(layout, layout.daysAhead) + 10 }]}
          >
            {move === 0 ? "0%" : change(move, 0)}
          </Copy>
        ))}
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  plate: {
    backgroundColor: theme.colors.plate,
  },
  tick: {
    position: "absolute",
  },
}));
