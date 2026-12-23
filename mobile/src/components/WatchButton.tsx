import React from "react";

import type { AssetId } from "@/api/client";
import { IconButton } from "@/components/Button";
import { useWatchlist } from "@/context/WatchlistContext";

/** The bookmark. Its name says what a press will do. */
export function WatchButton({ assetType, symbol, name }: AssetId & { name: string }) {
  const { isReady, isWatched, add, remove } = useWatchlist();
  const watched = isWatched({ assetType, symbol });
  const toggle = () => {
    if (!isReady) return;
    if (watched) remove({ assetType, symbol });
    else add({ assetType, symbol, name });
  };
  return (
    <IconButton
      icon="bookmark"
      filled={watched}
      label={watched ? `Remove ${name} from your watchlist` : `Add ${name} to your watchlist`}
      onPress={toggle}
      testID={`watch-${symbol}`}
    />
  );
}
