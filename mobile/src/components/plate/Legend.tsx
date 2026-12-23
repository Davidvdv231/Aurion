import React from "react";
import { View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

import type { SimilarPeriod } from "@/api/types";
import { Copy } from "@/components/Copy";
import { dashFor } from "@/figure/scale";
import { makeStyles, useTheme } from "@/theme/theme";
import { share, shortDay } from "@/utils/format";

const KEY = { width: 42, height: 14 };
const TONES = [0.16, 0.38, 0.64, 0.92];

/** What each mark on the plate stands for. */
export function Legend({ held, picked }: { held: number | null; picked: SimilarPeriod | null }) {
  const styles = useStyles();
  const { colors } = useTheme();
  const middle = `M0 ${KEY.height / 2}h${KEY.width}`;
  const edge = held === null
    ? "Edge of the range, dotted because it could not be tested"
    : `Edge of the range, inked for ${share(held)} of its length: the share of test days on which it held`;
  const { pattern, offset } = dashFor(KEY.width, held, KEY.width / 3);
  const entries = [
    { text: "Daily closing prices", mark: <Path d={middle} stroke={colors.ink} strokeWidth={2} /> },
    {
      text: "The denser the ink, the more likely a price is on that day",
      mark: TONES.map((tone, index) => (
        <Rect key={tone} x={index * 10.5} y={1} width={9.5} height={12} fill={colors.ink} fillOpacity={tone} />
      )),
    },
    { text: edge, mark: <Path d={middle} stroke={colors.ink} strokeWidth={1.75} strokeDasharray={pattern} strokeDashoffset={offset} /> },
    ...(picked ? [{
      text: `The period that ended on ${shortDay(picked.end)}, and what came after it`,
      mark: <Path d={middle} stroke={colors.mark} strokeWidth={2.25} />,
    }] : []),
  ];
  return (
    <View style={styles.legend}>
      {entries.map(({ text, mark }) => (
        <View key={text} style={styles.entry}>
          <Svg width={KEY.width} height={KEY.height} aria-hidden style={styles.key}>{mark}</Svg>
          <Copy size="fine" tone="ink2" style={styles.text}>{text}</Copy>
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  legend: {
    gap: theme.space.xs,
  },
  entry: {
    flexDirection: "row",
    gap: theme.space.md,
  },
  key: {
    marginTop: 3,
  },
  text: {
    flex: 1,
  },
}));
