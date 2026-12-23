import React from "react";
import { View } from "react-native";

import { Copy } from "@/components/Copy";
import { makeStyles } from "@/theme/theme";

export interface Bar {
  label: string;
  value: number;
  text: string;
  /** Says more about this one: "used here". */
  note?: string;
  /** An outline instead of ink, for the one that is not in use. */
  hollow?: boolean;
}

/** A few measured numbers as lengths next to each other, from zero. */
export function Bars({ bars }: { bars: readonly Bar[] }) {
  const styles = useStyles();
  const longest = Math.max(...bars.map((bar) => bar.value));
  return (
    <View style={styles.bars}>
      {bars.map(({ label, value, text, note, hollow }) => (
        <View key={label} style={styles.bar} accessible aria-label={[label, text, note].filter(Boolean).join(", ")}>
          <View style={styles.line}>
            <Copy size="small" style={styles.label}>{label}{note && <Copy size="small" tone="ink2">{`, ${note}`}</Copy>}</Copy>
            <Copy size="small" strong tabular>{text}</Copy>
          </View>
          <View style={[styles.length, hollow && styles.hollow, { width: `${longest > 0 ? (value / longest) * 100 : 0}%` }]} />
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  bars: {
    gap: theme.space.lg,
    paddingTop: theme.space.xs,
  },
  bar: {
    gap: 5,
  },
  line: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: theme.space.md,
  },
  label: {
    flex: 1,
  },
  length: {
    height: 10,
    minWidth: 2,
    borderWidth: 1.5,
    borderColor: theme.colors.ink,
    backgroundColor: theme.colors.ink,
  },
  hollow: {
    backgroundColor: "transparent",
  },
}));
