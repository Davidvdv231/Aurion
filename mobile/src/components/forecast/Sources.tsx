import React, { memo } from "react";

import type { PredictionSource, PredictResponse } from "@/api/types";
import { Copy } from "@/components/Copy";
import { Facts } from "@/components/Facts";
import { Section } from "@/components/SectionHeader";
import { count, currencyName, day, moment, sentence } from "@/utils/format";
import { LAST_CLOSE_USED, WILD_STRETCHES } from "@/utils/words";

const LIMITS = [
  "The range is made from past prices only. It knows nothing about news, earnings dates or how a company is doing.",
  WILD_STRETCHES,
];

function provider(name: string): string {
  const source = name.replace(/^cache:/, "");
  return source === "yfinance" ? "Yahoo Finance, daily closes" : source;
}

function currencyLine({ display_currency: shown, native_currency: traded, source }: PredictResponse): string {
  const pence = source.quoted_as === "GBp" ? " The exchange quotes this share in pence; 100 pence is one pound." : "";
  const title = sentence(currencyName(shown));
  return shown === traded
    ? `${title}, as traded.${pence}`
    : `${title}, converted from ${currencyName(traded)} at one rate for every day.${pence}`;
}

function qualityLine({ data_quality: quality, data_warnings: warnings, stale }: PredictionSource): string {
  if (warnings.length > 0) return warnings.join(" ");
  return quality === "clean" && !stale ? "No gaps or odd values found." : "Checked, with problems.";
}

function historyLine({ history, asset_type: assetType }: PredictResponse): string {
  return `${count(history.length)} ${assetType === "crypto" ? "days" : "trading days"}, since ${day(history[0].date)}`;
}

export const Sources = memo(function Sources({ forecast }: { forecast: PredictResponse }) {
  const { source } = forecast;
  return (
    <Section title="Sources and limits" texts={LIMITS} testID="sources">
      <Facts facts={[
        ["Prices from", provider(source.market_data)],
        [LAST_CLOSE_USED, day(source.as_of)],
        ["History used", historyLine(forecast)],
        ["Prices in", currencyLine(forecast)],
        ["Data check", qualityLine(source)],
        ["Made on", moment(forecast.generated_at)],
      ]} />
      <Copy size="small" tone="ink2">{forecast.disclaimer}</Copy>
    </Section>
  );
});
