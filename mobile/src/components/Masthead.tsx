import React from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AurionSymbol, Wordmark } from "@/components/Brand";
import { useLayout } from "@/hooks/useLayout";
import { makeStyles } from "@/theme/theme";

/** Symbol and name at the top of a tab, with room for what stays in view under it. */
export function Masthead({ children }: { children?: React.ReactNode }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { gutter } = useLayout();
  return (
    <View style={{ paddingTop: insets.top, paddingHorizontal: gutter }}>
      <View style={styles.brand} accessible role="img" aria-label="Aurion">
        <AurionSymbol size={22} />
        <Wordmark height={20} />
      </View>
      {children}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  brand: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 9,
    minHeight: theme.target,
  },
}));
