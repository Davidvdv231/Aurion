import React from "react";
import { View } from "react-native";

import { makeStyles } from "@/theme/theme";

const TARGET = "80%";

/** The record of a range as a bar: tall for tests that ended inside, short for the others, with a mark at 80. */
export function HeldBar({ held }: { held: number }) {
  const styles = useStyles();
  return (
    <View style={styles.bar} aria-hidden>
      <View style={[styles.held, { flex: held }]} />
      <View style={[styles.missed, { flex: 1 - held }]} />
      <View style={styles.target} />
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    height: 14,
    maxWidth: 220,
  },
  held: {
    height: 9,
    backgroundColor: theme.colors.ink,
  },
  missed: {
    height: 4,
    backgroundColor: theme.colors.miss,
  },
  target: {
    position: "absolute",
    left: TARGET,
    top: 0,
    bottom: 0,
    width: 5,
    marginLeft: -2.5,
    borderLeftWidth: 1.75,
    borderRightWidth: 1.75,
    borderColor: theme.colors.page,
    backgroundColor: theme.colors.ink,
  },
}));
