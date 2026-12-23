import React, { useEffect, useState } from "react";
import { RefreshControl } from "react-native";

import { useTheme } from "@/theme/theme";

/** Pull to refresh. The spinner is only for a pull; other loading has its own words. */
export function usePull(isWorking: boolean, refresh: () => void): React.ReactElement<React.ComponentProps<typeof RefreshControl>> {
  const { colors } = useTheme();
  const [isPulled, setPulled] = useState(false);
  useEffect(() => {
    if (!isWorking) setPulled(false);
  }, [isWorking]);
  const pull = () => {
    setPulled(true);
    refresh();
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
