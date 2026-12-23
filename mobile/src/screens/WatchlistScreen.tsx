import React, { useCallback, useMemo, useState } from "react";
import { FlatList, View, type ListViewToken } from "react-native";

import { MAX_QUOTES } from "@/api/client";
import { AssetRow } from "@/components/AssetRow";
import { Copy, Heading } from "@/components/Copy";
import { FailureNote } from "@/components/FailureNote";
import { Masthead } from "@/components/Masthead";
import { WatchButton } from "@/components/WatchButton";
import { useWatchlist } from "@/context/WatchlistContext";
import { useLayout } from "@/hooks/useLayout";
import { useOpenForecast } from "@/hooks/useOpenForecast";
import { usePull } from "@/hooks/usePull";
import { useRows, type Row } from "@/hooks/useRows";
import { makeStyles } from "@/theme/theme";
import { moment } from "@/utils/format";
import type { Asset } from "@/utils/matching";
import { assetKey } from "@/utils/symbols";

const EMPTY = "Nothing saved yet. Add an asset with the bookmark at the end of its row, or at the top of its forecast.";
const FILLED = "Kept on this device. The bookmark takes an asset off the list.";

/** Rows count once they have been in view this long, so a fast scroll does not ask for all it passes. */
const IN_VIEW = { itemVisiblePercentThreshold: 10, minimumViewTime: 150 };
/** How far below the screen the rows are already asked for. */
const ROWS_AHEAD = 3;

/** Enough whole requests to hold `count` rows. */
const wholeRequests = (count: number) => Math.ceil(count / MAX_QUOTES) * MAX_QUOTES;

const watchButton = ({ assetType, symbol }: Asset, name: string) => <WatchButton assetType={assetType} symbol={symbol} name={name} />;

export function WatchlistScreen() {
  const styles = useStyles();
  const { gutter, isLargeText } = useLayout();
  const { items, isReady } = useWatchlist();
  const open = useOpenForecast();
  // One request holds 12 assets, so a long list asks for more only when someone scrolls there.
  const [wanted, setWanted] = useState(MAX_QUOTES);
  // A list may not get another function here later on, so this one knows nothing of the screen.
  const look = useCallback(({ viewableItems }: { viewableItems: ListViewToken[] }) => {
    const last = Math.max(0, ...viewableItems.map(({ index }) => index ?? 0));
    setWanted((before) => Math.max(before, wholeRequests(last + 1 + ROWS_AHEAD)));
  }, []);
  const assets = useMemo(() => items.map(({ assetType, symbol, name }) => ({ assetType, symbol, name })), [items]);
  const asked = useMemo(() => assets.slice(0, wanted), [assets, wanted]);
  const { rows, error, savedAt, refresh, retryRow } = useRows(asked);
  const pull = usePull(refresh);
  const all = useMemo<Row[]>(() => [...rows, ...assets.slice(wanted).map((asset) => ({ asset }))], [rows, assets, wanted]);

  const renderRow = useCallback(({ item }: { item: Row }) => (
    <AssetRow row={item} isStacked={isLargeText} onOpen={open} onRetry={retryRow} renderAction={watchButton} />
  ), [isLargeText, open, retryRow]);
  return (
    <View style={styles.screen}>
      <Masthead />
      <FlatList
        data={all}
        keyExtractor={({ asset }) => assetKey(asset)}
        renderItem={renderRow}
        onViewableItemsChanged={look}
        viewabilityConfig={IN_VIEW}
        initialNumToRender={6}
        windowSize={7}
        contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: 32 }}
        testID="watchlist"
        refreshControl={pull}
        ListHeaderComponent={(
          <View style={styles.head}>
            <Heading level={1}>Your watchlist</Heading>
            {isReady && <Copy tone="ink2">{items.length === 0 ? EMPTY : FILLED}</Copy>}
            {error && (
              <FailureNote error={error} onRetry={refresh} instead={savedAt ? `These rows were saved on ${moment(savedAt)}.` : undefined} />
            )}
          </View>
        )}
      />
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.page,
  },
  head: {
    gap: theme.space.md,
    paddingTop: theme.space.lg,
    paddingBottom: theme.space.lg,
  },
}));
