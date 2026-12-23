import React from "react";
import { View } from "react-native";

import { Copy } from "@/components/Copy";
import { makeStyles } from "@/theme/theme";

/** Terms with what they are, one under the other. */
export function Facts({ facts }: { facts: readonly (readonly [string, string])[] }) {
  const styles = useStyles();
  return (
    <View>
      {facts.map(([term, text]) => (
        <View key={term} style={styles.fact} accessible aria-label={`${term}: ${text}`}>
          <Copy size="fine" tone="ink2">{term}</Copy>
          <Copy>{text}</Copy>
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  fact: {
    paddingVertical: theme.space.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.rule,
  },
}));
