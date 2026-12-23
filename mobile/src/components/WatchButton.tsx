import React from "react";

import type { AssetId } from "@/api/client";
import { IconButton } from "@/components/Button";
import { useWatchlist } from "@/context/WatchlistContext";
import { shownName } from "@/utils/symbols";

/** The bookmark. Its name says what a press will do. */
export function WatchButton({ assetType, symbol, name }: AssetId & { name: string }) {
  const { isReady, isWatched, add, remove } = useWatchlist();
  const watched = isWatched({ assetType, symbol });
  const called = shownName({ symbol, name });
  const toggle = () => {
    if (!isReady) return;
    if (watched) remove({ assetType, symbol });
    else add({ assetType, symbol, name });
  };
  return (
    <IconButton
      icon="bookmark"
      filled={watched}
      label={watched ? `Remove ${called} from your watchlist` : `Add ${called} to your watchlist`}
      onPress={toggle}
      testID={`watch-${symbol}`}
    />
  );
}
