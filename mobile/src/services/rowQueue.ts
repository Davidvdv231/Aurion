// Asks for market rows one request at a time, for a list that can change while it runs.

import { MAX_QUOTES, type AssetId } from "@/api/client";
import { RequestCancelled } from "@/api/errors";
import type { MarketService, RowResult } from "@/services/marketService";
import { assetKey } from "@/utils/symbols";

export interface RowQueue {
  /**
   * Asks for what is missing of `assets`, first things first. A request that is running goes on as
   * long as one of its rows is still wanted. Resolves when nothing is missing, rejects when a request fails.
   */
  load: (assets: readonly AssetId[]) => Promise<void>;
  /** Forgets these answers, so that the next `load` asks for them again. */
  forget: (assets: readonly AssetId[]) => void;
  /** Sends the request that is under way once more, for when its connection may be gone. `load` goes on waiting. */
  again: () => void;
  stop: () => void;
}

interface Run {
  /** Stops the request that is under way. */
  request: AbortController;
  /** The rows of the request that is under way. */
  part: readonly AssetId[];
  /** What this run has asked for. An asset without an answer must not be asked for for ever. */
  asked: Set<string>;
  done: Promise<void>;
}

/** `onPart` gets the rows of each request as soon as they are in. */
export function createRowQueue(
  market: Pick<MarketService, "freshRow" | "loadRows" | "forgetRows">,
  onPart: (assets: readonly AssetId[], results: readonly RowResult[]) => void,
): RowQueue {
  let wanted: readonly AssetId[] = [];
  let running: Run | null = null;

  const nextPart = ({ asked }: Run) =>
    wanted.filter((asset) => !asked.has(assetKey(asset)) && !market.freshRow(asset)).slice(0, MAX_QUOTES);

  async function work(run: Run): Promise<void> {
    try {
      for (run.part = nextPart(run); run.part.length > 0; run.part = nextPart(run)) {
        const { part, asked, request } = run;
        part.forEach((asset) => asked.add(assetKey(asset)));
        try {
          const results = await market.loadRows(part, request.signal);
          if (request.signal.aborted) throw new RequestCancelled();
          onPart(part, results);
        } catch (failure: unknown) {
          const isReplaced = running === run && run.request !== request;
          if (!isReplaced) throw failure;
        }
      }
    } finally {
      if (running === run) running = null;
    }
  }

  function stop(): void {
    running?.request.abort();
    running = null;
  }

  return {
    load(assets) {
      wanted = assets;
      const keys = new Set(assets.map(assetKey));
      if (running?.part.some((asset) => keys.has(assetKey(asset)))) return running.done;
      stop();
      const run: Run = { request: new AbortController(), part: [], asked: new Set(), done: Promise.resolve() };
      running = run;
      run.done = work(run);
      return run.done;
    },

    forget(assets) {
      // What is on its way is new anyway.
      const coming = new Set(running?.part.map(assetKey));
      const old = assets.filter((asset) => !coming.has(assetKey(asset)));
      market.forgetRows(old);
      old.forEach((asset) => running?.asked.delete(assetKey(asset)));
    },

    again() {
      if (!running) return;
      const { request, part, asked } = running;
      running.request = new AbortController();
      part.forEach((asset) => asked.delete(assetKey(asset)));
      request.abort();
    },

    stop,
  };
}
