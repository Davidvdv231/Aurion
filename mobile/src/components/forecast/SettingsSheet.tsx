import React from "react";

import type { DisplayCurrency, PredictResponse } from "@/api/types";
import { OptionList } from "@/components/OptionList";
import { Sheet } from "@/components/Sheet";
import { CURRENCIES, type Midpoint } from "@/navigation/links";
import { currencyName } from "@/utils/format";

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Every currency once: the one the asset trades in is "as traded". */
export function currencyOptions(native: string | null): { value: DisplayCurrency; label: string }[] {
  return CURRENCIES.filter((code) => code !== native).map((code) => ({
    value: code,
    label: code !== "NATIVE" ? capital(currencyName(code)) : native ? `As traded, ${currencyName(native)}` : "As traded",
  }));
}

interface SettingsSheetProps {
  forecast: PredictResponse;
  isOpen: boolean;
  onClose: () => void;
  midpoint: Midpoint;
  currency: DisplayCurrency;
  onMidpoint: (midpoint: Midpoint) => void;
  onCurrency: (currency: DisplayCurrency) => void;
}

export function SettingsSheet({ forecast, isOpen, onClose, midpoint, currency, onMidpoint, onCurrency }: SettingsSheetProps) {
  return (
    <Sheet title="Middle and currency" isOpen={isOpen} onClose={onClose}>
      <OptionList
        legend="Middle of the range"
        help="Similar periods missed by slightly more than the last price in tests. They are used only when they pass the checks on this asset's own past."
        options={[{ value: "last", label: "Last price" }, { value: "similar", label: "Similar periods" }]}
        value={midpoint}
        onChange={onMidpoint}
      />
      <OptionList
        legend="Prices in"
        help="Holds for every forecast. One exchange rate is used for every day, so the range covers the asset and not the exchange rate."
        options={currencyOptions(forecast.native_currency)}
        value={currency === forecast.native_currency ? "NATIVE" : currency}
        onChange={onCurrency}
      />
    </Sheet>
  );
}
