import React from "react";
import { View } from "react-native";

import { Copy } from "@/components/Copy";
import { Icon } from "@/components/Icon";
import { makeStyles } from "@/theme/theme";
import type { CheckWords } from "@/utils/words";

/** Each check with its numbers. The sign and the word both say how it went. */
export function Checks({ checks }: { checks: readonly CheckWords[] }) {
  const styles = useStyles();
  return (
    <View style={styles.checks} role="list">
      {checks.map(({ label, text, passed }) => (
        <View key={label} style={styles.check} role="listitem">
          <View style={styles.sign}><Icon name={passed ? "pass" : "fail"} size={18} /></View>
          <Copy size="small" tone="ink2" style={styles.text}>
            <Copy size="small" strong>{`${label}: ${passed ? "passed" : "failed"}.`}</Copy>{` ${text}`}
          </Copy>
        </View>
      ))}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  checks: {
    gap: theme.space.sm,
  },
  check: {
    flexDirection: "row",
    gap: theme.space.sm,
  },
  sign: {
    paddingTop: 1,
  },
  text: {
    flex: 1,
  },
}));
