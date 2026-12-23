import React, { memo } from "react";
import { View } from "react-native";

import type { MethodScore, PredictResponse } from "@/api/types";
import { Copy, Heading } from "@/components/Copy";
import { Bars } from "@/components/forecast/Bars";
import { Checks } from "@/components/forecast/Checks";
import { Section } from "@/components/SectionHeader";
import { makeStyles } from "@/theme/theme";
import { count, percent } from "@/utils/format";
import { checkWords, COMPARISON_TITLE, directionWords } from "@/utils/words";

const WHAT = [
  "Both were tried on the same past days of this asset. The checks decide whether similar periods may be used when you ask for them.",
  "Across 48 assets, similar periods missed by 2.1% more than the last price, and pointed the right way about half of the time.",
];

const NAMES: Record<MethodScore["method"], string> = {
  last_price: "Last price",
  similar_periods: "Similar periods",
};

/** "6.0% larger": relative, like the number for all 48 assets above it. */
const moreWords = (share: number): string => `${percent(share * 100, share < 0.095 ? 1 : 0)} larger`;

export const Comparison = memo(function Comparison({ forecast }: { forecast: PredictResponse }) {
  const styles = useStyles();
  const { comparison, checks } = forecast;
  if (comparison.length === 0) return null;
  const words = checkWords(checks, comparison);
  const least = Math.min(...comparison.map(({ mape }) => mape));
  return (
    <Section title={COMPARISON_TITLE} texts={WHAT} testID="comparison">
      <Bars bars={comparison.map(({ method, mape, served }) => ({
        label: NAMES[method], value: mape, text: percent(mape, 2), hollow: !served,
        note: [served && "used here", least > 0 && mape > least && moreWords(mape / least - 1)].filter(Boolean).join(", "),
      }))} />
      <Copy size="small" tone="ink2">{`The average miss over ${count(comparison[0].windows)} past forecasts. Shorter is better.`}</Copy>
      <View style={styles.part}>
        <Heading level={3} size="body">Direction</Heading>
        <Copy size="small" tone="ink2">{directionWords(forecast)}</Copy>
      </View>
      {words.length > 0 && (
        <View style={styles.part}>
          <Heading level={3} size="body">Checks for similar periods</Heading>
          <Checks checks={words} />
        </View>
      )}
    </Section>
  );
});

const useStyles = makeStyles((theme) => ({
  part: {
    gap: theme.space.sm,
    paddingTop: theme.space.md,
  },
}));
