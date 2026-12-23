import React from "react";

import type { DisplayCurrency, PredictResponse } from "@/api/types";
import { Copy } from "@/components/Copy";
import { Checks } from "@/components/forecast/Checks";
import { Note } from "@/components/Note";
import { dataNotes, fallback } from "@/utils/words";

/** Why the reader did not get similar periods, with the numbers that decided it. */
export function FallbackNote({ forecast }: { forecast: PredictResponse }) {
  const words = fallback(forecast);
  if (!words) return null;
  return (
    <Note title={words.title} testID="fallback">
      <Copy size="small" tone="ink2">{words.reason}</Copy>
      {words.checks.length > 0 && <Checks checks={words.checks} />}
      <Copy size="small" tone="ink2">{words.instead}</Copy>
    </Note>
  );
}

/** Problems with the prices themselves. */
export function DataNotes({ forecast, wanted }: { forecast: PredictResponse; wanted: DisplayCurrency }) {
  return (
    <>
      {dataNotes(forecast, wanted).map(({ title, text }) => (
        <Note key={title} title={title} testID="data-note">{text}</Note>
      ))}
    </>
  );
}
