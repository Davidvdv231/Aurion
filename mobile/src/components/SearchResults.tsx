import React, { memo, useMemo } from "react";
import { FlatList, Pressable, View } from "react-native";

import { FailureNote } from "@/components/FailureNote";
import { Copy } from "@/components/Copy";
import { LiveText } from "@/components/LiveText";
import { useLayout } from "@/hooks/useLayout";
import type { SearchState } from "@/hooks/useSearch";
import { makeStyles } from "@/theme/theme";
import { toAsset, typedChoices, type Asset } from "@/utils/matching";
import { assetKey, shownSymbol } from "@/utils/symbols";

interface Choice {
  key: string;
  asset: Asset;
  title: string;
  detail: string;
}

function choicesFor(typed: string, { matches, isWorking }: SearchState): Choice[] {
  const found = matches.map((item) => ({
    key: assetKey(toAsset(item)),
    asset: toAsset(item),
    title: item.name,
    detail: [shownSymbol(item.symbol), item.asset_type === "crypto" ? "coin" : item.exchange].filter(Boolean).join(", "),
  }));
  // Offered once the list is in: before that it may still hold the same asset under its name.
  const own = isWorking ? [] : typedChoices(typed, matches).map((asset) => ({
    key: `typed-${assetKey(asset)}`,
    asset,
    title: `Open ${asset.symbol} as a ${asset.assetType === "crypto" ? "coin" : "stock or fund"}`,
    detail: "Not in the list, but it may exist",
  }));
  return [...found, ...own];
}

interface SearchResultsProps {
  typed: string;
  search: SearchState;
  onOpen: (asset: Asset) => void;
  onRetry: () => void;
}

export function SearchResults({ typed, search, onOpen, onRetry }: SearchResultsProps) {
  const styles = useStyles();
  const { gutter } = useLayout();
  const choices = useMemo(() => choicesFor(typed, search), [typed, search]);
  const { error, isWorking, matches } = search;
  const status = isWorking ? "Searching." : `${matches.length === 0 ? "Nothing" : matches.length} found for ${search.text}.`;
  return (
    <FlatList
      data={choices}
      keyExtractor={(choice) => choice.key}
      renderItem={({ item }) => <ChoiceRow choice={item} onOpen={onOpen} />}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={[styles.list, { paddingHorizontal: gutter }]}
      testID="search-results"
      ListHeaderComponent={(
        <>
          <LiveText text={error ? "" : status} />
          {error && <View style={styles.note}><FailureNote error={error} onRetry={onRetry} /></View>}
          {!error && !isWorking && matches.length === 0 && (
            <Copy tone="ink2" style={styles.note}>{`Nothing in the list matches "${search.text}".`}</Copy>
          )}
          {isWorking && choices.length === 0 && <Copy tone="ink2" style={styles.note}>Searching.</Copy>}
        </>
      )}
    />
  );
}

const ChoiceRow = memo(function ChoiceRow({ choice, onOpen }: { choice: Choice; onOpen: (asset: Asset) => void }) {
  const styles = useStyles();
  const { asset, title, detail } = choice;
  return (
    <Pressable role="link" onPress={() => onOpen(asset)} style={({ pressed }) => [styles.choice, pressed && styles.pressed]}>
      <Copy strong>{title}</Copy>
      <Copy size="small" tone="ink2">{detail}</Copy>
    </Pressable>
  );
});

const useStyles = makeStyles((theme) => ({
  list: {
    paddingBottom: theme.space.xxl,
  },
  note: {
    paddingVertical: theme.space.lg,
  },
  choice: {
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
