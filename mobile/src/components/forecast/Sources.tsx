import React, { memo } from "react";

import type { PredictionSource, PredictResponse } from "@/api/types";
import { Copy } from "@/components/Copy";
import { Facts } from "@/components/Facts";
import { Section } from "@/components/SectionHeader";
import { count, currencyName, day, moment } from "@/utils/format";

const LIMITS = [
  "The range is made from past prices only. It knows nothing about news, earnings dates or how a company is doing.",
  "When the next 30 trading days were more than a quarter wilder than the last 60, ranges like this one held on 66% of days, not 80%.",
];

function provider(name: string): string {
  const source = name.replace(/^cache:/, "");
  return source === "yfinance" ? "Yahoo Finance, daily closes" : source;
}

function currencyLine({ display_currency: shown, native_currency: traded, source }: PredictResponse): string {
  const pence = source.quoted_as === "GBp" ? " The exchange quotes this share in pence; 100 pence is one pound." : "";
  const name = currencyName(shown);
  const title = name.charAt(0).toUpperCase() + name.slice(1);
  return shown === traded
    ? `${title}, as traded.${pence}`
    : `${title}, converted from ${currencyName(traded)} at one rate for every day.${pence}`;
}

function qualityLine({ data_quality: quality, data_warnings: warnings, stale }: PredictionSource): string {
  if (warnings.length > 0) return warnings.join(" ");
  return quality === "clean" && !stale ? "No gaps or odd values found." : "Checked, with problems.";
}

function historyLine({ history, asset_type: assetType }: PredictResponse): string {
  if (history.length === 0) return "Not included in this answer";
  return `${count(history.length)} ${assetType === "crypto" ? "days" : "trading days"}, since ${day(history[0].date)}`;
}

export const Sources = memo(function Sources({ forecast }: { forecast: PredictResponse }) {
  const { source } = forecast;
  return (
    <Section title="Sources and limits" texts={LIMITS} testID="sources">
      <Facts facts={[
        ["Prices from", provider(source.market_data)],
        ["Last trading day", day(source.as_of)],
        ["History used", historyLine(forecast)],
        ["Prices in", currencyLine(forecast)],
        ["Data check", qualityLine(source)],
        ["Made on", moment(forecast.generated_at)],
      ]} />
      <Copy size="small" tone="ink2">{forecast.disclaimer}</Copy>
    </Section>
  );
});
