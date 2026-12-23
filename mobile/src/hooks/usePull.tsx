import React, { useState } from "react";
import { RefreshControl } from "react-native";

import { useTheme } from "@/theme/theme";

/** Pull to refresh. The spinner is only for a pull; other loading has its own words. */
export function usePull(refresh: () => Promise<void>): React.ReactElement<React.ComponentProps<typeof RefreshControl>> {
  const { colors } = useTheme();
  const [isPulled, setPulled] = useState(false);
  const pull = async () => {
    setPulled(true);
    try {
      await refresh();
    } finally {
      setPulled(false);
    }
  };
  return (
    <RefreshControl
      refreshing={isPulled}
      onRefresh={pull}
      tintColor={colors.ink2}
      colors={[colors.ink]}
      progressBackgroundColor={colors.page}
    />
  );
}
