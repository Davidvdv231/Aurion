import React, { useEffect, useState } from "react";
import { Pressable, View } from "react-native";

import type { ForecastQuery } from "@/api/client";
import type { ApiError } from "@/api/errors";
import { Button } from "@/components/Button";
import { Copy } from "@/components/Copy";
import { FailureNote } from "@/components/FailureNote";
import type { ForecastParams } from "@/navigation/links";
import { market } from "@/services/marketService";
import type { SavedEntry } from "@/storage/savedForecasts";
import { makeStyles } from "@/theme/theme";
import { days, moment } from "@/utils/format";
import { canonicalSymbol, plainSymbol, shownSymbol } from "@/utils/symbols";

interface NoForecastProps {
  error: ApiError;
  query: ForecastQuery;
  onRetry: () => void;
  onOpen: (params: ForecastParams) => void;
  onLeave: () => void;
}

/** Nothing to show for this question: why, and where to go from here. */
export function NoForecast({ error, query, onRetry, onOpen, onLeave }: NoForecastProps) {
  const plain = plainSymbol(query.symbol);
  const other = query.assetType === "stock" ? "crypto" : "stock";
  const lookElsewhere = () => onOpen({
    assetType: other, symbol: other === "crypto" ? canonicalSymbol(other, query.symbol) : plain, days: query.days, midpoint: "last",
  });
  return (
    <>
      <FailureNote error={error} asset={query} onRetry={onRetry}>
        {error.code === "not_found" && (
          <Button label={other === "crypto" ? `Look for a coin called ${plain}` : `Look for a stock called ${plain}`} onPress={lookElsewhere} />
        )}
        {error.code === "wrong_asset_type" && (
          <Button label={other === "crypto" ? `Open the coin ${plain}` : `Open the stock ${plain}`} onPress={lookElsewhere} />
        )}
        {!error.retryable && <Button label="Back to the markets" kind="quiet" onPress={onLeave} />}
      </FailureNote>
      {error.kind === "offline" && <SavedList onOpen={onOpen} />}
    </>
  );
}

function SavedList({ onOpen }: { onOpen: (params: ForecastParams) => void }) {
  const styles = useStyles();
  const [entries, setEntries] = useState<SavedEntry[]>([]);
  useEffect(() => {
    let isActive = true;
    market.savedForecasts().then((saved) => { if (isActive) setEntries(saved); });
    return () => { isActive = false; };
  }, []);
  if (entries.length === 0) return null;
  return (
    <View testID="saved-forecasts">
      <Copy tone="ink2">Saved on this device:</Copy>
      {entries.map((entry) => (
        <Pressable
          key={entry.key}
          role="link"
          onPress={() => onOpen({
            assetType: entry.assetType, symbol: entry.symbol, days: entry.days,
            midpoint: entry.engine === "ml" ? "similar" : "last", currency: entry.currency,
          })}
          style={({ pressed }) => [styles.entry, pressed && styles.pressed]}
        >
          <Copy strong>{`${entry.name ?? shownSymbol(entry.symbol)}, ${days(entry.days, entry.assetType)}`}</Copy>
          <Copy size="small" tone="ink2">{`Made on ${moment(entry.madeAt)}`}</Copy>
        </Pressable>
      ))}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  entry: {
    minHeight: 60,
    justifyContent: "center",
    paddingVertical: theme.space.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.rule,
  },
  pressed: {
    opacity: 0.6,
  },
}));
