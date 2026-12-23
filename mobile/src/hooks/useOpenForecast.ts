import { useCallback } from "react";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import { DEFAULT_DAYS } from "@/navigation/links";
import type { RootStackParamList } from "@/navigation/types";
import type { Asset } from "@/utils/matching";

/** Opens the forecast of an asset with the settings everyone starts from. */
export function useOpenForecast(): (asset: Asset) => void {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  return useCallback(({ assetType, symbol, name }: Asset) => {
    navigation.navigate("Forecast", { assetType, symbol, days: DEFAULT_DAYS, midpoint: "last", ...(name ? { name } : {}) });
  }, [navigation]);
}
