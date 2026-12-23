import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { RequestCancelled, toApiError, type ApiError } from "@/api/errors";
import { useReturn } from "@/hooks/useReturn";
import { market, type RowResult } from "@/services/marketService";
import { createRowQueue } from "@/services/rowQueue";
import { rowKey } from "@/storage/savedRows";
import type { Asset } from "@/utils/matching";
import { assetKey } from "@/utils/symbols";

export interface Row {
  asset: Asset;
  /** Undefined while it is on its way. */
  result?: RowResult;
}

export interface Rows {
  rows: Row[];
  /** Set when no answer came at all. A single asset that failed has it in its row. */
  error: ApiError | null;
  /** When the oldest row was saved, if saved rows are standing in. */
  savedAt: string | null;
  /** Asks for the rows that are missing. Done when they are in, or a request has failed. */
  retry: () => Promise<void>;
  /** Asks for every wanted row again. */
  refresh: () => Promise<void>;
  /** Asks again for one asset that failed. */
  retryRow: (asset: Asset) => void;
}

interface Copy {
  result: RowResult;
  madeAt: string;
}

const keyOf = (assets: readonly Asset[]) => assets.map(assetKey).join(",");

/**
 * Market rows for `assets`: saved ones at once, then new ones behind them. Only the `wanted` ones are
 * asked for, in that order.
 */
export function useRows(assets: readonly Asset[], wanted: readonly Asset[] = assets): Rows {
  const [answers, setAnswers] = useState<ReadonlyMap<string, RowResult>>(new Map());
  const [copies, setCopies] = useState<ReadonlyMap<string, Copy>>(new Map());
  const [error, setError] = useState<ApiError | null>(null);
  const hasFailed = useRef(false);
  const shownKey = useRef("");
  const [queue] = useState(() => createRowQueue(market, (part, results) => {
    setAnswers((known) => new Map([...known, ...part.map((asset, index) => [assetKey(asset), results[index]] as const)]));
  }));
  // The keys stand for the lists, which can be new arrays on every render.
  const key = keyOf(assets);
  const wantedKey = keyOf(wanted);

  useEffect(() => {
    let isActive = true;
    market.savedRows().then((saved) => {
      if (isActive) setCopies(new Map(saved.map(({ quote, madeAt }) => [rowKey(quote), { result: { quote }, madeAt }])));
    });
    return () => { isActive = false; };
  }, []);

  const load = useCallback(async () => {
    hasFailed.current = false;
    setError(null);
    try {
      await queue.load(wanted);
    } catch (failure: unknown) {
      if (failure instanceof RequestCancelled) return;
      hasFailed.current = true;
      setError(toApiError(failure));
    }
  }, [wantedKey, queue]);

  useEffect(() => {
    const isNewList = shownKey.current !== key;
    shownKey.current = key;
    // After a failure the reader says when to ask again. Scrolling does not.
    if (isNewList || !hasFailed.current) void load();
  }, [key, load]);

  useEffect(() => () => queue.stop(), [queue]);

  const refresh = useCallback(() => {
    queue.forget(wanted);
    return load();
  }, [wantedKey, load, queue]);

  const retryRow = useCallback((asset: Asset) => {
    queue.forget([asset]);
    void load();
  }, [load, queue]);

  useReturn((reason) => {
    if (reason === "active" || error?.kind === "offline") void load();
  });

  return useMemo(() => {
    const answerTo = (asset: Asset) => market.freshRow(asset) ?? answers.get(assetKey(asset));
    const copyOf = (asset: Asset) => copies.get(assetKey(asset));
    const rows = assets.map((asset) => ({ asset, result: answerTo(asset) ?? copyOf(asset)?.result }));
    const standIns = assets.filter((asset) => !answerTo(asset)).flatMap((asset) => copyOf(asset)?.madeAt ?? []);
    return { rows, error, savedAt: standIns.sort()[0] ?? null, retry: load, refresh, retryRow };
  }, [key, answers, copies, error, load, refresh, retryRow]);
}
