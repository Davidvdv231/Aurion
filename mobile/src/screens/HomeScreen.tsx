import React, { useCallback, useMemo, useState } from "react";
import { FlatList, Keyboard, Pressable, View } from "react-native";

import type { AssetType } from "@/api/types";
import { AssetRow, GhostRow } from "@/components/AssetRow";
import { Copy, Heading } from "@/components/Copy";
import { FailureNote } from "@/components/FailureNote";
import { Masthead } from "@/components/Masthead";
import { SearchField } from "@/components/SearchField";
import { SearchResults } from "@/components/SearchResults";
import { TextToggle } from "@/components/TextToggle";
import { WatchButton } from "@/components/WatchButton";
import { useLayout } from "@/hooks/useLayout";
import { useOpenedRecently } from "@/hooks/useOpenedRecently";
import { useOpenForecast } from "@/hooks/useOpenForecast";
import { usePull } from "@/hooks/usePull";
import { useRows, type Row } from "@/hooks/useRows";
import { useSearch } from "@/hooks/useSearch";
import { useSeen } from "@/hooks/useSeen";
import { useSuggestions } from "@/hooks/useSuggestions";
import { makeStyles } from "@/theme/theme";
import { moment } from "@/utils/format";
import { resolveText, type Asset } from "@/utils/matching";
import { assetKey, shownSymbol } from "@/utils/symbols";

const LEAD = "How far each price could move in the next 30 trading days, and how often such a range held.";
const KINDS = [{ value: "stock" as const, label: "Stocks" }, { value: "crypto" as const, label: "Crypto" }];
const NOTES: Record<AssetType, string> = {
  stock: "Trending on Yahoo Finance today.",
  crypto: "The largest coins by value.",
};
const LEFT_OUT = "Coins tied to a currency, such as Tether, are left out. Search still finds them.";
const GHOSTS = 6;
const NO_ASSETS: Asset[] = [];

const watchButton = ({ assetType, symbol }: Asset, name: string) => <WatchButton assetType={assetType} symbol={symbol} name={name} />;

export function HomeScreen() {
  const [typed, setTyped] = useState("");
  // Counts the retries: a new number asks the same question again.
  const [attempt, setAttempt] = useState(0);
  const search = useSearch(typed, attempt);
  const open = useOpenForecast();
  const isSeen = useSeen();
  const styles = useStyles();

  const openAsset = useCallback((asset: Asset) => {
    Keyboard.dismiss();
    setTyped("");
    open(asset);
  }, [open]);
  const submit = () => {
    const asset = resolveText(typed, search.matches);
    if (asset) openAsset(asset);
  };
  return (
    <View style={styles.screen}>
      <Masthead><SearchField value={typed} onChange={setTyped} onSubmit={submit} /></Masthead>
      {typed.trim() === ""
        ? isSeen && <Suggested onOpen={openAsset} />
        : <SearchResults typed={typed} search={search} onOpen={openAsset} onRetry={() => setAttempt(attempt + 1)} />}
    </View>
  );
}

function Suggested({ onOpen }: { onOpen: (asset: Asset) => void }) {
  const styles = useStyles();
  const { gutter, isLargeText } = useLayout();
  const [assetType, setAssetType] = useState<AssetType>("stock");
  const suggestions = useSuggestions(assetType);
  const { rows, error, savedAt, refresh, retryRow } = useRows(suggestions.assets ?? NO_ASSETS);

  const failure = suggestions.error ?? error;
  const retry = useCallback(() => (suggestions.error ? suggestions.retry() : refresh()), [suggestions, refresh]);
  const pull = usePull(retry);
  const renderRow = useCallback(({ item }: { item: Row }) => (
    <AssetRow row={item} isStacked={isLargeText} onOpen={onOpen} onRetry={retryRow} renderAction={watchButton} />
  ), [isLargeText, onOpen, retryRow]);
  const header = useMemo(() => (
    <View style={styles.head}>
      <Heading level={1}>Markets</Heading>
      <Copy>{LEAD}</Copy>
      <OpenedRecently onOpen={onOpen} />
      <View style={styles.choice}>
        <TextToggle legend="Suggested" options={KINDS} value={assetType} onChange={setAssetType} />
        <Copy size="small" tone="ink2">{NOTES[assetType]}</Copy>
        {assetType === "crypto" && <Copy size="small" tone="ink2">{LEFT_OUT}</Copy>}
      </View>
      {failure && (
        <FailureNote error={failure} onRetry={retry} instead={savedAt ? `These rows were saved on ${moment(savedAt)}.` : undefined} />
      )}
    </View>
  ), [styles, onOpen, assetType, failure, retry, savedAt]);

  return (
    <FlatList
      data={rows}
      keyExtractor={({ asset }) => assetKey(asset)}
      renderItem={renderRow}
      ListHeaderComponent={header}
      ListEmptyComponent={suggestions.assets ? undefined : <Ghosts />}
      contentContainerStyle={{ paddingHorizontal: gutter, paddingBottom: 32 }}
      initialNumToRender={6}
      windowSize={7}
      keyboardShouldPersistTaps="handled"
      refreshControl={pull}
      testID="markets"
    />
  );
}

const Ghosts = () => <>{Array.from({ length: GHOSTS }, (_, index) => <GhostRow key={index} />)}</>;

function OpenedRecently({ onOpen }: { onOpen: (asset: Asset) => void }) {
  const styles = useStyles();
  const assets = useOpenedRecently();
  if (assets.length === 0) return null;
  return (
    <View testID="opened-recently">
      <Copy size="small" tone="ink2">Opened recently</Copy>
      <View style={styles.recent}>
        {assets.map((asset) => (
          <Pressable key={assetKey(asset)} role="link" onPress={() => onOpen(asset)} style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
            <Copy style={styles.linkText}>{asset.name ?? shownSymbol(asset.symbol)}</Copy>
          </Pressable>
        ))}
      </View>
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
    paddingTop: theme.space.xl,
    paddingBottom: theme.space.lg,
  },
  choice: {
    paddingTop: theme.space.sm,
    gap: theme.space.sm,
  },
  recent: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: theme.space.xl,
  },
  link: {
    minHeight: theme.target,
    justifyContent: "center",
  },
  linkText: {
    textDecorationLine: "underline",
  },
  pressed: {
    opacity: 0.6,
  },
}));
