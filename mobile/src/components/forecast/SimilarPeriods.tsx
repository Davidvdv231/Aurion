import React, { memo, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import type { PredictResponse, SimilarPeriod } from "@/api/types";
import { Button } from "@/components/Button";
import { Copy } from "@/components/Copy";
import { Section } from "@/components/SectionHeader";
import { sparkPath } from "@/figure/spark";
import { makeStyles, useTheme } from "@/theme/theme";
import { change, count, days, shortDay } from "@/utils/format";
import { tick } from "@/utils/haptics";
import { webKeys } from "@/utils/webKeys";
import { assetName } from "@/utils/words";

const SHOWN_AT_FIRST = 5;
const SPARK = { width: 84, height: 34 };
const TO_EXPLORE = "They are here to explore, not to follow. In tests they did no better than periods picked at random, and they do not set the range.";

interface SimilarPeriodsProps {
  forecast: PredictResponse;
  picked: SimilarPeriod | null;
  onPick: (period: SimilarPeriod | null) => void;
  onShowChart: () => void;
}

function whatCame({ share_higher: higher, periods }: { share_higher: number; periods: SimilarPeriod[] }, ahead: string): string {
  const up = Math.round(higher * periods.length);
  return `${ahead} later, ${up} of the ${periods.length} stood higher and ${periods.length - up} stood lower.`;
}

export const SimilarPeriods = memo(function SimilarPeriods({ forecast, picked, onPick, onShowChart }: SimilarPeriodsProps) {
  const styles = useStyles();
  const [showsAll, setShowsAll] = useState(false);
  const { similar } = forecast.explanation;
  const limits = useMemo(() => {
    const moves = similar?.periods.flatMap((period) => period.path) ?? [];
    return { low: Math.min(0, ...moves), high: Math.max(0, ...moves) };
  }, [similar]);
  if (!similar || similar.periods.length === 0) return null;

  const { periods } = similar;
  const ahead = days(forecast.horizon_days, forecast.asset_type);
  const unit = forecast.asset_type === "crypto" ? "days" : "trading days";
  const what = `${count(periods.length)} stretches of ${assetName(forecast)}'s own past that looked most like the last 60 ${unit}, and what came after. Pick one to lay it over the chart.`;
  const shown = showsAll ? periods : periods.slice(0, SHOWN_AT_FIRST);
  return (
    <Section title="Similar periods" texts={[what, TO_EXPLORE, whatCame(similar, ahead.replace(/^one/, "One"))]} testID="similar">
      <View role="radiogroup" aria-label="Similar periods, closest match first">
        {shown.map((period) => (
          <PeriodRow key={period.end} period={period} ahead={ahead} limits={limits} isPicked={picked?.end === period.end} onPick={onPick} />
        ))}
      </View>
      <View style={styles.actions}>
        {picked && <Button label="Show the chart" onPress={onShowChart} />}
        {picked && <Button label="Clear" kind="quiet" onPress={() => onPick(null)} />}
        {!showsAll && periods.length > SHOWN_AT_FIRST && (
          <Button label={`Show all ${periods.length}`} kind={picked ? "quiet" : "outline"} onPress={() => setShowsAll(true)} />
        )}
      </View>
    </Section>
  );
});

interface PeriodRowProps {
  period: SimilarPeriod;
  ahead: string;
  limits: { low: number; high: number };
  isPicked: boolean;
  onPick: (period: SimilarPeriod | null) => void;
}

const PeriodRow = memo(function PeriodRow({ period, ahead, limits, isPicked, onPick }: PeriodRowProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const moved = change(period.path[period.path.length - 1] * 100);
  const path = useMemo(() => sparkPath(period.path, limits, SPARK.width, SPARK.height), [period, limits]);
  const pick = () => {
    tick();
    onPick(isPicked ? null : period);
  };
  return (
    <Pressable
      role="radio"
      aria-checked={isPicked}
      aria-label={`Up to ${shortDay(period.end)}. ${moved} after ${ahead}`}
      onPress={pick}
      {...webKeys({ " ": pick })}
      style={({ pressed }) => [styles.period, isPicked && styles.picked, pressed && styles.pressed]}
    >
      <Copy size="small" strong={isPicked} tabular style={styles.date}>{`Up to ${shortDay(period.end)}`}</Copy>
      <Svg width={SPARK.width} height={SPARK.height} aria-hidden>
        <Path d={path.zero} stroke={colors.rule} strokeWidth={1} />
        <Path d={path.line} fill="none" stroke={isPicked ? colors.mark : colors.ink} strokeWidth={isPicked ? 2.25 : 1.5} strokeLinejoin="round" />
      </Svg>
      <Copy size="small" strong={isPicked} tabular style={styles.moved}>{moved}</Copy>
    </Pressable>
  );
});

const useStyles = makeStyles((theme) => ({
  period: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    alignContent: "center",
    columnGap: theme.space.md,
    minHeight: 54,
    paddingLeft: theme.space.md,
    borderTopWidth: 1,
    borderTopColor: theme.colors.rule,
    borderLeftWidth: 3,
    borderLeftColor: "transparent",
  },
  picked: {
    borderLeftColor: theme.colors.mark,
  },
  pressed: {
    opacity: 0.6,
  },
  date: {
    flex: 1,
    minWidth: 130,
  },
  moved: {
    minWidth: 62,
    textAlign: "right",
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.space.sm,
  },
}));
