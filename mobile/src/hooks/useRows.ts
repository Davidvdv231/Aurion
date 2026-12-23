import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { RequestCancelled, toApiError, type ApiError } from "@/api/errors";
import { useReturn } from "@/hooks/useReturn";
import { market, type RowResult } from "@/services/marketService";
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
  isWorking: boolean;
  /** Set when no answer came at all. A single asset that failed has it in its row. */
  error: ApiError | null;
  /** When the oldest row was saved, if saved rows are standing in. */
  savedAt: string | null;
  /** Asks for every row again. */
  refresh: () => void;
  /** Asks again for one asset that failed. */
  retryRow: (asset: Asset) => void;
}

interface Copy {
  result: RowResult;
  madeAt: string;
}

/** Market rows for `assets`: saved ones at once, then new ones behind them. */
export function useRows(assets: readonly Asset[]): Rows {
  const [answers, setAnswers] = useState<ReadonlyMap<string, RowResult>>(new Map());
  const [copies, setCopies] = useState<ReadonlyMap<string, Copy>>(new Map());
  const [isWorking, setWorking] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const request = useRef<AbortController | null>(null);
  const key = assets.map(assetKey).join(",");

  useEffect(() => {
    let isActive = true;
    market.savedRows().then((saved) => {
      if (isActive) setCopies(new Map(saved.map(({ quote, madeAt }) => [rowKey(quote), { result: { quote }, madeAt }])));
    });
    return () => { isActive = false; };
  }, []);

  const load = useCallback(async () => {
    request.current?.abort();
    if (assets.length === 0) return;
    const own = new AbortController();
    request.current = own;
    setWorking(true);
    setError(null);
    try {
      const results = await market.loadRows(assets, own.signal);
      if (own.signal.aborted) return;
      setAnswers((known) => new Map([...known, ...assets.map((asset, index) => [assetKey(asset), results[index]] as const)]));
    } catch (failure: unknown) {
      if (own.signal.aborted || failure instanceof RequestCancelled) return;
      setError(toApiError(failure));
    }
    setWorking(false);
    // The key stands for the list, which is a new array on every render.
  }, [key]);

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);

  const refresh = useCallback(() => {
    market.forgetRows(assets);
    void load();
  }, [key, load]);

  const retryRow = useCallback((asset: Asset) => {
    market.forgetRows([asset]);
    void load();
  }, [load]);

  useReturn((reason) => {
    if (reason === "active" || error?.kind === "offline") void load();
  });

  return useMemo(() => {
    const rows = assets.map((asset) => {
      const answer = answers.get(assetKey(asset)) ?? market.freshRow(asset) ?? undefined;
      return { asset, result: answer ?? copies.get(assetKey(asset))?.result };
    });
    const standIns = assets.filter((asset) => !answers.has(assetKey(asset)))
      .flatMap((asset) => copies.get(assetKey(asset))?.madeAt ?? []);
    return { rows, isWorking, error, savedAt: [...standIns].sort()[0] ?? null, refresh, retryRow };
  }, [key, answers, copies, isWorking, error, refresh, retryRow]);
}
