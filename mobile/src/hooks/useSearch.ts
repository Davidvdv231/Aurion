import { useEffect, useState } from "react";

import { searchTickers } from "@/api/client";
import { RequestCancelled, toApiError, type ApiError } from "@/api/errors";
import type { TickerItem } from "@/api/types";
import { mergeMatches } from "@/utils/matching";

const PAUSE_MS = 200;
const MAX_TEXT = 30;

export interface SearchState {
  /** The text these matches belong to. */
  text: string;
  matches: TickerItem[];
  isWorking: boolean;
  error: ApiError | null;
}

const NOTHING: SearchState = { text: "", matches: [], isWorking: false, error: null };

/** Matches among stocks and coins together, once the typing pauses. A new `attempt` asks again. */
export function useSearch(typed: string, attempt: number): SearchState {
  const text = typed.trim().slice(0, MAX_TEXT);
  const [state, setState] = useState<SearchState>(NOTHING);

  useEffect(() => {
    if (!text) {
      setState(NOTHING);
      return undefined;
    }
    const request = new AbortController();
    setState((earlier) => ({ ...earlier, isWorking: true, error: null }));
    const timer = setTimeout(async () => {
      const answers = await Promise.allSettled([
        searchTickers(text, "stock", request.signal),
        searchTickers(text, "crypto", request.signal),
      ]);
      if (request.signal.aborted) return;
      const lists = answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : []));
      const failed = answers.find((answer) => answer.status === "rejected" && !(answer.reason instanceof RequestCancelled));
      const error = lists.length === 0 && failed?.status === "rejected" ? toApiError(failed.reason) : null;
      setState({ text, matches: mergeMatches(...lists), isWorking: false, error });
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [text, attempt]);

  return state;
}
