import { useCallback, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";

import { market } from "@/services/marketService";
import type { Asset } from "@/utils/matching";
import { isSameAsset } from "@/utils/symbols";

const SHOWN = 6;

/** Assets whose forecasts are on this phone, so these open without a connection too. */
export function useOpenedRecently(): Asset[] {
  const [assets, setAssets] = useState<Asset[]>([]);
  useFocusEffect(useCallback(() => {
    let isActive = true;
    market.savedForecasts().then((entries) => {
      if (!isActive) return;
      const unique = entries.filter((entry, index) => entries.findIndex((other) => isSameAsset(entry, other)) === index);
      setAssets(unique.slice(0, SHOWN).map(({ assetType, symbol, name }) => ({ assetType, symbol, name })));
    });
    return () => { isActive = false; };
  }, []));
  return assets;
}
