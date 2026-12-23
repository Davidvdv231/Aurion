import React, { useEffect, useMemo, useRef } from "react";
import { PanResponder, Platform, Pressable, StyleSheet, View, type AccessibilityActionEvent } from "react-native";

import { dayAt, type PlateLayout } from "@/figure/plate";
import { webKeys } from "@/utils/webKeys";

/** Movement before a drag counts as reading and not as the start of a scroll. */
const SLOP = 5;
const WEEK = 5;

interface DayReaderProps {
  layout: PlateLayout;
  /** The day being read, or null before anyone has touched the chart. */
  day: number | null;
  /** That day in words, for screen readers. */
  text: string;
  onRead: (day: number) => void;
}

/** Drag, tap, arrow keys or a screen reader's swipe: each picks the day to read. */
export function DayReader({ layout, day, text, onRead }: DayReaderProps) {
  const latest = useRef({ layout, onRead });
  useEffect(() => {
    latest.current = { layout, onRead };
  });

  const pan = useMemo(() => {
    let offset = 0;
    const read = (x: number) => latest.current.onRead(dayAt(latest.current.layout, x));
    return PanResponder.create({
      // Only sideways: up and down still scrolls the page.
      onMoveShouldSetPanResponderCapture: (_, { dx, dy }) => Math.abs(dx) > SLOP && Math.abs(dx) > Math.abs(dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: ({ nativeEvent }) => {
        offset = nativeEvent.locationX - nativeEvent.pageX;
        read(nativeEvent.locationX);
      },
      onPanResponderMove: ({ nativeEvent }) => read(nativeEvent.pageX + offset),
    });
  }, []);

  const [first, last] = [1 - layout.daysBack, layout.daysAhead];
  const now = day ?? last;
  const go = (to: number) => onRead(Math.max(first, Math.min(last, to)));
  const onAction = ({ nativeEvent }: AccessibilityActionEvent) => go(nativeEvent.actionName === "increment" ? now + 1 : now - 1);
  const keys = webKeys({
    ArrowRight: () => go(now + 1),
    ArrowUp: () => go(now + 1),
    ArrowLeft: () => go(now - 1),
    ArrowDown: () => go(now - 1),
    PageUp: () => go(now + WEEK),
    PageDown: () => go(now - WEEK),
    Home: () => go(first),
    End: () => go(last),
  });
  return (
    <View {...pan.panHandlers} style={[StyleSheet.absoluteFill, SIDEWAYS_ONLY]}>
      <Pressable
        role="slider"
        aria-label="Price chart, one day at a time"
        aria-valuemin={first}
        aria-valuemax={last}
        aria-valuenow={now}
        aria-valuetext={text}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={onAction}
        onPress={({ nativeEvent: { locationX } }) => { if (Number.isFinite(locationX)) onRead(dayAt(layout, locationX)); }}
        testID="day-reader"
        style={StyleSheet.absoluteFill}
        {...keys}
      />
    </View>
  );
}

const SIDEWAYS_ONLY = Platform.OS === "web" ? ({ touchAction: "pan-y" } as object) : undefined;
