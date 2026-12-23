import React, { memo } from "react";
import { Pressable, View } from "react-native";

import type { Quote } from "@/api/types";
import { ApiError } from "@/api/errors";
import { Button } from "@/components/Button";
import { Copy } from "@/components/Copy";
import { HeldBar } from "@/components/HeldBar";
import { MiniPlate } from "@/components/MiniPlate";
import type { Row } from "@/hooks/useRows";
import type { RowResult } from "@/services/marketService";
import { makeStyles } from "@/theme/theme";
import { describeFailure } from "@/utils/failures";
import { day, price, shortDay } from "@/utils/format";
import type { Asset } from "@/utils/matching";
import { shownName, shownSymbol } from "@/utils/symbols";
import { assetName, conditionWords, distance, rangeEnds, shortRecord } from "@/utils/words";

const MINI = { width: 124, height: 72 };
const NO_PRICE = "no price yet";

interface AssetRowProps {
  row: Row;
  /** Under each other instead of side by side, for large text. */
  isStacked: boolean;
  onOpen: (asset: Asset) => void;
  onRetry: (asset: Asset) => void;
  /** A control at the end of the first line, such as the bookmark. */
  renderAction: (asset: Asset, name: string) => React.ReactNode;
}

/** One asset: what it cost, how far it could move, and how often such a range held. */
export const AssetRow = memo(function AssetRow({ row, isStacked, onOpen, onRetry, renderAction }: AssetRowProps) {
  const styles = useStyles();
  const { asset, result } = row;
  const name = result?.quote ? assetName(result.quote) : shownName(asset);
  return (
    <View style={styles.row} testID={`row-${asset.symbol}`}>
      <Pressable
        role="link"
        aria-label={rowLabel(name, row)}
        onPress={() => onOpen(result?.quote ? { ...asset, name } : asset)}
        style={({ pressed }) => [styles.press, pressed && styles.pressed]}
      >
        <View style={styles.identity}>
          <Copy size="lead" strong numberOfLines={isStacked ? undefined : 1}>{name}</Copy>
          <Identity row={row} />
        </View>
        {result?.quote && <Forecast quote={result.quote} isStacked={isStacked} />}
        {!result && <GhostForecast />}
      </Pressable>
      <View style={styles.action}>{renderAction(asset, name)}</View>
      {result?.failure?.retryable && (
        <View style={styles.retry}><Button label="Try again" onPress={() => onRetry(asset)} /></View>
      )}
    </View>
  );
});

function Identity({ row: { asset, result, isLate } }: { row: Row }) {
  if (result?.failure) return <Copy size="small" tone="ink2">{failureTitle(asset, result.failure)}</Copy>;
  if (!result?.quote) return <Copy size="small" tone="ink2">{`${shownSymbol(asset.symbol)}${isLate ? `, ${NO_PRICE}` : ""}`}</Copy>;
  const { symbol, last_close: close, currency, as_of: asOf, stale } = result.quote;
  return (
    <Copy size="small" tone="ink2" tabular>
      {`${shownSymbol(symbol)}, `}
      <Copy size="small" strong>{price(close, currency)}</Copy>
      {stale ? ". " : ` on ${shortDay(asOf)}`}
      {stale && <Copy size="small" strong>{`Old: ${shortDay(asOf)}`}</Copy>}
    </Copy>
  );
}

function Forecast({ quote, isStacked }: { quote: Quote; isStacked: boolean }) {
  const styles = useStyles();
  const { range, currency, conditions } = quote;
  const [low, high] = rangeEnds(range.lower, range.upper, currency);
  const { held, verdict } = shortRecord(range);
  return (
    <View style={isStacked ? styles.stacked : styles.beside}>
      <MiniPlate quote={quote} width={MINI.width} height={MINI.height} />
      <View style={isStacked ? undefined : styles.words}>
        <Copy estimate style={styles.range}>{`${low} to ${high}`}</Copy>
        <Copy size="fine" tone="ink2">{`on ${day(range.until, range.until)}`}</Copy>
        {held !== null && range.held_last_day !== null && <View style={styles.held}><HeldBar held={range.held_last_day} /></View>}
        <Copy size="fine">{held ?? verdict}</Copy>
        <Copy size="fine" tone="ink2">{[held && verdict, conditionWords(conditions)].filter(Boolean).join(". ")}</Copy>
      </View>
    </View>
  );
}

function GhostForecast() {
  const styles = useStyles();
  return (
    <View style={styles.beside} aria-hidden>
      <View style={[styles.ghost, MINI]} />
      <View style={[styles.words, styles.ghostWords]}>
        <View style={[styles.ghost, styles.ghostRange]} />
        <View style={[styles.ghost, styles.ghostLine]} />
      </View>
    </View>
  );
}

/** Placeholder for a row whose asset is not known yet. */
export function GhostRow() {
  const styles = useStyles();
  return (
    <View style={styles.row} aria-hidden>
      <View style={styles.press}>
        <View style={styles.identity}>
          <View style={[styles.ghost, styles.ghostName]} />
          <View style={[styles.ghost, styles.ghostLine]} />
        </View>
        <GhostForecast />
      </View>
    </View>
  );
}

function failureTitle(asset: Asset, { code, message, retryable }: NonNullable<RowResult["failure"]>): string {
  return describeFailure(new ApiError({ kind: "http", code, message, retryable }), { asset }).title;
}

/** Everything the row shows, for a screen reader: a label takes the place of the text inside it. */
function rowLabel(name: string, { asset, result, isLate }: Row): string {
  if (result?.failure) return `${name}. ${failureTitle(asset, result.failure)}`;
  if (!result?.quote) return isLate ? `${name}, ${NO_PRICE}` : name;
  return quoteLabel(name, result.quote);
}

function quoteLabel(name: string, quote: Quote): string {
  const { range, currency } = quote;
  const [low, high] = rangeEnds(range.lower, range.upper, currency);
  const { held, verdict } = shortRecord(range);
  return [
    name,
    `Closed at ${price(quote.last_close, currency)} on ${shortDay(quote.as_of)}`,
    quote.stale && "This price is old",
    `Range ${low} to ${high} on ${day(range.until, range.until)}, ${distance(range.lower_pct, range.upper_pct)} the last close`,
    [held, verdict].filter(Boolean).join(", "),
    conditionWords(quote.conditions),
  ].filter(Boolean).join(". ");
}

const useStyles = makeStyles((theme) => ({
  row: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.rule,
  },
  press: {
    gap: theme.space.md,
    paddingTop: theme.space.md,
    paddingBottom: theme.space.lg,
  },
  pressed: {
    opacity: 0.6,
  },
  identity: {
    paddingRight: theme.target,
  },
  action: {
    position: "absolute",
    top: theme.space.xs,
    right: -11,
  },
  retry: {
    paddingBottom: theme.space.lg,
  },
  beside: {
    flexDirection: "row",
    gap: theme.space.lg,
  },
  stacked: {
    gap: theme.space.sm,
  },
  words: {
    flex: 1,
  },
  range: {
    ...theme.text.title,
    letterSpacing: -0.2,
  },
  held: {
    marginTop: theme.space.xs,
  },
  ghost: {
    backgroundColor: theme.colors.plate,
  },
  ghostWords: {
    gap: theme.space.sm,
  },
  ghostName: {
    width: "45%",
    height: 18,
    marginVertical: 4,
  },
  ghostRange: {
    width: "80%",
    height: 24,
  },
  ghostLine: {
    width: "55%",
    height: 14,
    marginVertical: 4,
  },
}));
