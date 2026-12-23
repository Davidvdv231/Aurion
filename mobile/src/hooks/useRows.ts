import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { RequestCancelled, toApiError, type ApiError } from "@/api/errors";
import { useReturn } from "@/hooks/useReturn";
import { market, type RowResult } from "@/services/marketService";
import { createRowQueue } from "@/services/rowQueue";
import { rowKey } from "@/storage/savedRows";
import type { Asset } from "@/utils/matching";
import { assetKey } from "@/utils/symbols";
import { savedRowsNote } from "@/utils/words";

export interface Row {
  asset: Asset;
  /** Undefined while there is none. */
  result?: RowResult;
  /** A request failed, so a row without a result may stay that way for a while. */
  isLate?: boolean;
}

export interface Rows {
  rows: Row[];
  /** Set when a request failed. A single asset that failed has it in its row. */
  error: ApiError | null;
  /** Which rows are saved ones, in words. */
  savedNote: string | null;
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

const SECOND = 1000;
/** A phone drops the connections of an app that is in the background for longer than this, and does not tell it. */
const CONNECTIONS_LAST = 5 * SECOND;

const keyOf = (assets: readonly Asset[]) => assets.map(assetKey).join(",");

/** `known` with the `news` in it, or the same map when there is none. */
function withNews(known: ReadonlyMap<string, RowResult>, news: ReadonlyArray<readonly [string, RowResult]>): ReadonlyMap<string, RowResult> {
  return news.every(([key, result]) => known.get(key) === result) ? known : new Map([...known, ...news]);
}

/**
 * Market rows for `assets`: saved ones at once, then new ones behind them. Only the `wanted` ones are
 * asked for, in that order.
 */
export function useRows(assets: readonly Asset[], wanted: readonly Asset[] = assets): Rows {
  // Kept here as well as in the market service, which forgets them after a few minutes.
  const [answers, setAnswers] = useState<ReadonlyMap<string, RowResult>>(new Map());
  const [copies, setCopies] = useState<ReadonlyMap<string, Copy>>(new Map());
  const [error, setError] = useState<ApiError | null>(null);
  /** Until then the server refuses, and each question would make the wait longer. */
  const waitUntil = useRef(0);
  const shownKey = useRef("");
  const [queue] = useState(() => createRowQueue(market, (part, results) => {
    setAnswers((known) => withNews(known, part.map((asset, index) => [assetKey(asset), results[index]] as const)));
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

  /** Another screen may have asked for some of these already. */
  const takeKnown = useCallback(() => {
    const news = wanted.flatMap((asset) => {
      const result = market.freshRow(asset);
      return result ? [[assetKey(asset), result] as const] : [];
    });
    setAnswers((known) => withNews(known, news));
  }, [wantedKey]);

  const load = useCallback(async () => {
    try {
      await queue.load(wanted);
      waitUntil.current = 0;
      setError(null);
    } catch (failure: unknown) {
      if (failure instanceof RequestCancelled) return;
      const problem = toApiError(failure);
      waitUntil.current = problem.at + (problem.retryAfterSeconds ?? 0) * SECOND;
      setError(problem);
    }
  }, [wantedKey, queue]);

  /** For when nobody asked: a list that changed, a row that came into view, a return to the app. */
  const follow = useCallback(() => {
    takeKnown();
    if (Date.now() >= waitUntil.current) void load();
  }, [takeKnown, load]);

  useEffect(() => {
    // The failure of another list says nothing about this one, unless the server refuses everything.
    if (shownKey.current !== key && Date.now() >= waitUntil.current) setError(null);
    shownKey.current = key;
    follow();
  }, [key, follow]);

  useEffect(() => () => queue.stop(), [queue]);

  const retry = useCallback(() => {
    // The reader asked, so what comes into view meanwhile may be asked for as well.
    waitUntil.current = 0;
    setError(null);
    return load();
  }, [load]);

  const refresh = useCallback(() => {
    takeKnown();
    queue.forget(wanted);
    return retry();
  }, [wantedKey, takeKnown, retry, queue]);

  const retryRow = useCallback((asset: Asset) => {
    queue.forget([asset]);
    void retry();
  }, [retry, queue]);

  useReturn((reason, away) => {
    if (reason === "active" && away > CONNECTIONS_LAST) queue.again();
    if (reason === "active" || error?.kind === "offline") follow();
  });

  return useMemo(() => {
    const answerTo = (asset: Asset) => market.freshRow(asset) ?? answers.get(assetKey(asset));
    const copyOf = (asset: Asset) => copies.get(assetKey(asset));
    const resultOf = (asset: Asset) => answerTo(asset) ?? copyOf(asset)?.result;
    const rows = assets.map((asset) => ({ asset, result: resultOf(asset), isLate: error !== null }));
    const old = wanted.filter((asset) => !answerTo(asset)).flatMap((asset) => copyOf(asset)?.madeAt ?? []);
    const savedNote = savedRowsNote(old, wanted.filter(resultOf).length);
    return { rows, error, savedNote, retry, refresh, retryRow };
  }, [key, wantedKey, answers, copies, error, retry, refresh, retryRow]);
}
