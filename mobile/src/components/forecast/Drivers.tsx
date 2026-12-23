import React, { memo } from "react";
import { View } from "react-native";

import type { MarketConditions, PredictResponse } from "@/api/types";
import { Copy, Heading } from "@/components/Copy";
import { Bars } from "@/components/forecast/Bars";
import { Section } from "@/components/SectionHeader";
import { makeStyles } from "@/theme/theme";
import { percent } from "@/utils/format";
import { adjustmentWords, CONDITIONS } from "@/utils/words";

const WHAT = "How much the price has moved lately, how much it usually moves, and for shares whether it has just fallen. Nothing else.";

/** Not a cause of the width, and it says so: it stands next to two that are. */
const rankText = ({ percentile }: MarketConditions): string =>
  `They moved more than ${percentile} of 100 earlier 20-day stretches in the prices used here. This is only for comparison: it does not set the width.`;

export const Drivers = memo(function Drivers({ forecast }: { forecast: PredictResponse }) {
  const { drivers } = forecast.explanation;
  const { conditions, asset_type: assetType } = forecast;
  const fall = adjustmentWords(drivers.fall_adjustment_pct, assetType);
  return (
    <Section title="What sets the width" texts={[WHAT]} testID="drivers">
      <Driver title="How much the price moves in a day">
        <Bars bars={[
          { label: "Lately", value: drivers.recent_daily_move_pct, text: percent(drivers.recent_daily_move_pct, 2) },
          { label: "Usually", value: drivers.usual_daily_move_pct, text: percent(drivers.usual_daily_move_pct, 2) },
        ]} />
      </Driver>
      <Driver title="Whether it has just fallen" value={fall.value} text={fall.text} />
      {conditions && <Driver title="How the last 20 days rank" value={CONDITIONS[conditions.state]} text={rankText(conditions)} />}
    </Section>
  );
});

function Driver({ title, value, text, children }: { title: string; value?: string; text?: string; children?: React.ReactNode }) {
  const styles = useStyles();
  return (
    <View style={styles.driver}>
      <Heading level={3} size="body">{title}</Heading>
      {children}
      {value && <Copy>{value}</Copy>}
      {text && <Copy size="small" tone="ink2">{text}</Copy>}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  driver: {
    gap: theme.space.xs,
    paddingTop: theme.space.sm,
  },
}));
