import React, { memo } from "react";

import type { AssetType, MarketConditions, PredictResponse, RangeDrivers } from "@/api/types";
import { Copy } from "@/components/Copy";
import { Bars } from "@/components/forecast/Bars";
import { Section } from "@/components/SectionHeader";
import { percent } from "@/utils/format";

const WHAT = "How much the price has moved lately, how much it usually moves, and for shares whether it has just fallen. Nothing else.";
/** Smaller than this is not worth a sentence: it changes the range by less than its rounding. */
const SMALL_ADJUSTMENT = 0.5;

function fallText({ fall_adjustment_pct: adjustment }: RangeDrivers, assetType: AssetType): string {
  if (assetType === "crypto") return "For coins a recent fall makes no difference.";
  if (Math.abs(adjustment) < SMALL_ADJUSTMENT) return "The price has not fallen or risen enough lately to change the width.";
  return adjustment > 0
    ? `The price fell lately, which made the range ${percent(adjustment)} wider.`
    : `The price rose lately, which made the range ${percent(-adjustment)} narrower.`;
}

function conditionText({ state, percentile, daily_move_pct: move }: MarketConditions, assetType: AssetType): string {
  const stretch = `The last 20 ${assetType === "crypto" ? "days" : "trading days"} moved ${percent(move)} a day`;
  const compared = `more than ${percentile} of 100 earlier stretches of the same length`;
  if (state === "calm") return `Calmer than usual. ${stretch}, ${compared}.`;
  if (state === "turbulent") return `Wilder than usual. ${stretch}, ${compared}.`;
  return `About as usual. ${stretch}, ${compared}.`;
}

export const Drivers = memo(function Drivers({ forecast }: { forecast: PredictResponse }) {
  const { drivers } = forecast.explanation;
  const { conditions, asset_type: assetType } = forecast;
  return (
    <Section title="What sets the width" texts={[WHAT]} testID="drivers">
      <Bars bars={[
        { label: "Lately, per day", value: drivers.recent_daily_move_pct, text: percent(drivers.recent_daily_move_pct, 2) },
        { label: "Usually, per day", value: drivers.usual_daily_move_pct, text: percent(drivers.usual_daily_move_pct, 2) },
      ]} />
      <Copy tone="ink2">{fallText(drivers, assetType)}</Copy>
      {conditions && <Copy tone="ink2">{conditionText(conditions, assetType)}</Copy>}
    </Section>
  );
});

