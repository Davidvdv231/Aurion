import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";

import type { PredictResponse, SimilarPeriod } from "@/api/types";
import { Copy } from "@/components/Copy";
import { DayReader } from "@/components/plate/DayReader";
import { Hairline } from "@/components/plate/Hairline";
import { Legend } from "@/components/plate/Legend";
import { PlateInk } from "@/components/plate/PlateInk";
import { MAX_LABEL_SCALE, PlateLabels } from "@/components/plate/PlateLabels";
import { layoutPlate, overlayOf, type PlateLayout } from "@/figure/plate";
import { readDay } from "@/figure/reading";
import { useLayout } from "@/hooks/useLayout";
import { makeStyles } from "@/theme/theme";
import { tokens } from "@/theme/tokens";
import { tick } from "@/utils/haptics";
import { widthInEm } from "@/utils/textWidth";
import { rangeEnds } from "@/utils/words";

const MARGIN_TOP = 34;
const MARGIN_BOTTOM = 28;
/** Between the last column and the edge of the screen, apart from the price itself. */
const PRICE_GAP = 18;
const { small, body } = tokens.text;
const IDLE = { title: "Drag across the chart to read one day.", text: "The denser the ink, the more likely a price is on that day." };
/** How wide the interface typeface runs, in parts of its size. A little generous. */
const LETTER = 0.5;
const NO_HISTORY = "There is no price history to draw this forecast with. Every day is in the table further down.";

interface ForecastChartProps {
  forecast: PredictResponse;
  /** A similar period laid over the chart. */
  picked: SimilarPeriod | null;
}

function usePlateLayout({ forecast, picked }: ForecastChartProps, width: number): PlateLayout | null {
  const { height: screen, isTablet, gutter, textScale } = useLayout();
  const height = Math.round(Math.max(300, Math.min(isTablet ? 460 : 380, screen * 0.46)));
  return useMemo(() => {
    const { history, forecast: points, display_currency: currency } = forecast;
    const { last_close: lastClose } = forecast.stats;
    if (width === 0 || history.length === 0) return null;
    const end = points[points.length - 1];
    const price = Math.max(...rangeEnds(end.lower, end.upper, currency).map(widthInEm)) * body.size * Math.min(textScale, MAX_LABEL_SCALE);
    const margins = { top: MARGIN_TOP, right: Math.ceil(price) + PRICE_GAP, bottom: MARGIN_BOTTOM, left: isTablet ? gutter : 0 };
    const overlay = picked && overlayOf(picked, history, lastClose);
    return layoutPlate({ history, forecast: points, lastClose, held: forecast.evaluation.range_held, overlay, width, height, margins });
  }, [forecast, picked, width, height, isTablet, gutter, textScale]);
}

/** The height that every reading fits in, so the chart stays put while someone reads it. */
function useReadoutHeight(forecast: PredictResponse): number {
  const { width, gutter, textScale } = useLayout();
  return useMemo(() => {
    const { title, text } = readDay(forecast, forecast.forecast.length);
    const perLine = (width - 2 * gutter) / (small.size * textScale * LETTER);
    const lines = (words: string) => Math.ceil(words.length / perLine);
    const most = Math.max(lines(IDLE.title), lines(title)) + Math.max(lines(IDLE.text), lines(text));
    return most * small.line * textScale;
  }, [forecast, width, gutter, textScale]);
}

/** The forecast as ink: every day holds the same amount, so the further out, the thinner. */
export function ForecastChart({ forecast, picked }: ForecastChartProps) {
  const styles = useStyles();
  const { gutter } = useLayout();
  const [width, setWidth] = useState(0);
  const [day, setDay] = useState<number | null>(null);
  const layout = usePlateLayout({ forecast, picked }, width);
  const readoutHeight = useReadoutHeight(forecast);
  const stamp = [forecast.symbol, forecast.horizon_days, forecast.source.as_of, forecast.summary.range_high].join("|");
  const lastRead = useRef<number | null>(null);
  useEffect(() => {
    lastRead.current = null;
    setDay(null);
  }, [stamp]);

  const read = useCallback((next: number) => {
    if (next === lastRead.current) return;
    lastRead.current = next;
    tick();
    setDay(next);
  }, []);
  const reading = useMemo(() => readDay(forecast, day ?? forecast.forecast.length), [forecast, day]);
  const measure = ({ nativeEvent }: LayoutChangeEvent) => setWidth(Math.round(nativeEvent.layout.width));

  if (forecast.history.length === 0) {
    return <View style={[styles.surface, { padding: gutter }]}><Copy tone="ink2">{NO_HISTORY}</Copy></View>;
  }
  return (
    <View style={styles.surface} testID="plate">
      <View style={{ paddingHorizontal: gutter, minHeight: readoutHeight }} aria-hidden testID="readout">
        <Copy size="small" strong tabular>{day === null ? IDLE.title : reading.title}</Copy>
        <Copy size="small" tone="ink2" tabular>{day === null ? IDLE.text : reading.text}</Copy>
      </View>
      <View onLayout={measure} style={layout && { height: layout.height }}>
        {layout && (
          <>
            <PlateInk layout={layout} lastClose={forecast.stats.last_close} stamp={stamp} />
            <PlateLabels layout={layout} forecast={forecast} />
            {day !== null && <Hairline layout={layout} day={day} prices={reading.prices} />}
            <DayReader layout={layout} day={day} text={`${reading.title}. ${reading.text}`} onRead={read} />
          </>
        )}
      </View>
      <View style={{ paddingHorizontal: gutter }}><Legend held={forecast.evaluation.range_held} picked={picked} /></View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  surface: {
    paddingTop: theme.space.lg,
    paddingBottom: theme.space.xl,
    gap: theme.space.md,
    backgroundColor: theme.colors.plate,
  },
}));
