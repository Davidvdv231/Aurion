import React from "react";
import { View } from "react-native";

import type { PredictionEvaluation, PredictResponse } from "@/api/types";
import { Copy, Heading } from "@/components/Copy";
import { Tally } from "@/components/Tally";
import { useLayout } from "@/hooks/useLayout";
import { makeStyles } from "@/theme/theme";
import { fittingSize } from "@/utils/textWidth";
import { distance, record, statement } from "@/utils/words";

const LARGEST = { phone: 50, tablet: 68 };
const NO_BREAK = "\u00a0";
const keep = (text: string) => text.replaceAll(" ", NO_BREAK);

interface StatementProps {
  forecast: PredictResponse;
  /** What is being worked out while this answer is still the earlier one. */
  updating: string | null;
}

/** The forecast in one sentence. */
export function Statement({ forecast, updating }: StatementProps) {
  const styles = useStyles();
  const { width, gutter, isTablet } = useLayout();
  const { low, high, date } = statement(forecast);
  const { range_low_pct: lower, range_high_pct: upper } = forecast.summary;
  const lines = [`Between ${low}`, `and ${high}`, `on ${date}`];
  // As large as the screen allows, whatever the text setting: larger would break inside a price.
  const fontSize = fittingSize(lines, width - 2 * gutter, isTablet ? LARGEST.tablet : LARGEST.phone);
  return (
    <View style={styles.block}>
      <Heading
        size="figure" strong={false} estimate allowFontScaling={false} testID="statement"
        style={[styles.statement, { fontSize, lineHeight: Math.round(fontSize * 1.06) }, updating !== null && styles.earlier]}
      >
        {lines.map(keep).join(" ")}
      </Heading>
      <Copy tone={updating ? "ink" : "ink2"} testID="statement-note">
        {updating ?? `That is ${distance(lower, upper)} the last close.`}
      </Copy>
    </View>
  );
}

/** How often such a range held on this asset's own past. */
export function Record({ evaluation }: { evaluation: PredictionEvaluation }) {
  const styles = useStyles();
  const { title, held, target, detail } = record(evaluation);
  return (
    <View style={styles.record}>
      <Heading size="lead" testID="verdict">{title}</Heading>
      {held !== null && <Tally held={held} target={target} />}
      {held !== null && (
        <Copy testID="held">It held on <Copy strong>{`${held} of 100`}</Copy>{` test days. It is built to hold on ${target}.`}</Copy>
      )}
      <Copy size="small" tone="ink2">{detail}</Copy>
    </View>
  );
}

/** Blocks where the statement and the record will come. */
export function GhostLead() {
  const styles = useStyles();
  return (
    <View style={styles.ghosts} aria-hidden>
      <View style={[styles.ghost, { width: "88%", height: 38 }]} />
      <View style={[styles.ghost, { width: "70%", height: 38 }]} />
      <View style={[styles.ghost, { width: "78%", height: 38 }]} />
      <View style={[styles.ghost, { width: "100%", height: 30, marginTop: 24 }]} />
      <View style={[styles.ghost, { width: "60%", height: 16 }]} />
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  block: {
    gap: theme.space.md,
  },
  statement: {
    letterSpacing: -0.9,
  },
  earlier: {
    // Still more than 4.5:1 against the page.
    opacity: 0.62,
  },
  record: {
    gap: theme.space.sm,
  },
  ghosts: {
    gap: theme.space.md,
  },
  ghost: {
    backgroundColor: theme.colors.plate,
  },
}));
