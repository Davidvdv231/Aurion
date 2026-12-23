import React from "react";
import { StyleSheet, View } from "react-native";

import { xOf, yOf, type PlateLayout } from "@/figure/plate";
import { makeStyles } from "@/theme/theme";

const DOT = 8;

/** The day being read, in the one colour that means "you picked this". */
export function Hairline({ layout, day, prices }: { layout: PlateLayout; day: number; prices: readonly number[] }) {
  const styles = useStyles();
  const x = xOf(layout, day);
  const { margins, height } = layout;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
      <View style={[styles.line, { left: x - 0.75, top: margins.top, height: height - margins.top - margins.bottom }]} />
      {prices.map((price) => (
        <View key={price} style={[styles.dot, { left: x - DOT / 2, top: yOf(layout, price) - DOT / 2 }]} />
      ))}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  line: {
    position: "absolute",
    width: 1.5,
    backgroundColor: theme.colors.mark,
  },
  dot: {
    position: "absolute",
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
    borderWidth: 1.5,
    borderColor: theme.colors.plate,
    backgroundColor: theme.colors.mark,
  },
}));
