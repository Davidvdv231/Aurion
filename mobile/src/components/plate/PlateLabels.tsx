import React, { memo } from "react";
import { StyleSheet, View } from "react-native";

import type { PredictResponse } from "@/api/types";
import { Copy } from "@/components/Copy";
import { xOf, yOf, type PlateLayout } from "@/figure/plate";
import { tickDecimals } from "@/figure/scale";
import { makeStyles } from "@/theme/theme";
import { axisDay, axisPrice, days } from "@/utils/format";
import { rangeEnds } from "@/utils/words";

const LINE = 20;
/** The figure cannot grow with the text, so its labels stop growing before they collide. */
export const MAX_LABEL_SCALE = 1.2;
const CLEARANCE = 17;
const DATE_WIDTH = 72;
/** The line of the past runs to the edge of a phone; its first date does not. */
const EDGE = 10;

interface PlateLabelsProps {
  layout: PlateLayout;
  forecast: PredictResponse;
}

/** Prices on the right, dates below, and how far ahead the ink reaches. */
export const PlateLabels = memo(function PlateLabels({ layout, forecast }: PlateLabelsProps) {
  const styles = useStyles();
  const { display_currency: currency, forecast: points } = forecast;
  const end = points[points.length - 1];
  const [low, high] = rangeEnds(end.lower, end.upper, currency);
  const digits = tickDecimals(layout.ticks);
  const [top, bottom] = [yOf(layout, end.upper), yOf(layout, end.lower)];
  const ticks = layout.ticks.filter((price) => {
    const y = yOf(layout, price);
    return Math.abs(y - top) > CLEARANCE && Math.abs(y - bottom) > CLEARANCE;
  });
  const right = { left: layout.inkRight + 8 };
  const first = forecast.history[Math.max(0, forecast.history.length - layout.daysBack)];
  const below = { top: layout.height - layout.margins.bottom + 4 };
  const label = { numberOfLines: 1, most: MAX_LABEL_SCALE } as const;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
      <View style={[styles.span, { left: layout.inkLeft, width: layout.inkRight - layout.inkLeft }]} />
      <Copy {...label} size="fine" style={[styles.ahead, { right: layout.width - layout.inkRight }]}>
        {days(points.length, forecast.asset_type)}
      </Copy>
      {ticks.map((price) => (
        <Copy {...label} key={price} size="fine" tone="ink2" tabular style={[styles.label, right, { top: yOf(layout, price) - LINE / 2 + 1 }]}>
          {axisPrice(price, currency, digits)}
        </Copy>
      ))}
      {[[high, top], [low, bottom]].map(([text, y]) => (
        <Copy {...label} key={text} estimate style={[styles.label, right, { top: Number(y) - 12 }]}>{text}</Copy>
      ))}
      <Copy {...label} size="fine" tone="ink2" style={[styles.label, below, { left: Math.max(EDGE, layout.margins.left) }]}>{axisDay(first?.date)}</Copy>
      <Copy {...label} size="fine" tone="ink2" style={[styles.date, below, { left: xOf(layout, 0) - DATE_WIDTH / 2 }]}>
        {axisDay(forecast.source.as_of)}
      </Copy>
      <Copy {...label} size="fine" tone="ink2" style={[styles.label, below, { right: layout.width - layout.inkRight }]}>{axisDay(end.date)}</Copy>
    </View>
  );
});

const useStyles = makeStyles((theme) => ({
  label: {
    position: "absolute",
  },
  date: {
    position: "absolute",
    width: DATE_WIDTH,
    textAlign: "center",
  },
  span: {
    position: "absolute",
    top: 24,
    height: 6,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: theme.colors.ink3,
  },
  ahead: {
    position: "absolute",
    top: 1,
  },
}));
