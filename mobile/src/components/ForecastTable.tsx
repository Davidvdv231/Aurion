import React, { memo, useState } from "react";
import { View } from "react-native";

import type { ForecastPoint, PredictResponse } from "@/api/types";
import { Button } from "@/components/Button";
import { Copy } from "@/components/Copy";
import { useLayout } from "@/hooks/useLayout";
import { makeStyles } from "@/theme/theme";
import { axisDay, estimate } from "@/utils/format";
import { rangeEnds } from "@/utils/words";

const COLUMNS = ["Day", "Low", "Middle", "High"];

/** The same forecast as numbers, for whoever cannot or would rather not read a chart. */
export const ForecastTable = memo(function ForecastTable({ forecast }: { forecast: PredictResponse }) {
  const styles = useStyles();
  const { gutter, isLargeText } = useLayout();
  const [isOpen, setOpen] = useState(false);
  const { forecast: points, display_currency: currency } = forecast;
  return (
    <View style={[styles.place, { paddingHorizontal: gutter }]} testID="table">
      <Button label={isOpen ? "Hide the table" : "Every day as a table"} onPress={() => setOpen(!isOpen)} />
      {isOpen && (
        <View role="table" aria-label="The range for every day" style={styles.table}>
          {!isLargeText && (
            <View style={[styles.row, styles.head]} role="row">
              {COLUMNS.map((column, index) => (
                <Copy key={column} role="columnheader" size="fine" tone="ink2" style={[styles.cell, index > 0 && styles.number]}>{column}</Copy>
              ))}
            </View>
          )}
          {points.map((point) => <DayRow key={point.date} point={point} currency={currency} isStacked={isLargeText} />)}
        </View>
      )}
    </View>
  );
});

const DayRow = memo(function DayRow({ point, currency, isStacked }: { point: ForecastPoint; currency: string; isStacked: boolean }) {
  const styles = useStyles();
  const [low, high] = rangeEnds(point.lower, point.upper, currency);
  const middle = estimate(point.predicted, currency);
  const spoken = `${axisDay(point.date)}: ${low} to ${high}, middle ${middle}`;
  if (isStacked) return <View style={styles.row}><Copy size="fine" tabular>{spoken}</Copy></View>;
  return (
    <View style={styles.row} role="row" accessible aria-label={spoken}>
      {[axisDay(point.date), low, middle, high].map((text, index) => (
        <Copy key={COLUMNS[index]} role="cell" size="fine" tabular tone={index === 2 ? "ink2" : "ink"} style={[styles.cell, index > 0 && styles.number]}>
          {text}
        </Copy>
      ))}
    </View>
  );
});

const useStyles = makeStyles((theme) => ({
  place: {
    gap: theme.space.lg,
    paddingTop: theme.space.section,
  },
  table: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.rule,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 34,
    paddingVertical: theme.space.xs,
    borderTopWidth: 1,
    borderTopColor: theme.colors.rule,
  },
  head: {
    borderTopWidth: 0,
  },
  cell: {
    flex: 1,
  },
  number: {
    textAlign: "right",
  },
}));
