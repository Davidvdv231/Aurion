// The first question of a visit, asked while the view that will show the answer is still loading.

const waiting = new Map();

/** `ask(signal)` sends the request. A failure waits for the view as well, which knows how to show it. */
export function askEarly(key, ask) {
  const own = new AbortController();
  const answer = ask(own.signal);
  answer.catch(() => {});
  waiting.set(key, { answer, own });
}

/** The early answer to this question if there is one, or else a new request. */
export function askOnce(key, ask, signal) {
  const early = waiting.get(key);
  if (!early) return ask(signal);
  waiting.delete(key);
  signal?.addEventListener("abort", () => early.own.abort(), { once: true });
  return early.answer;
}

/** Stops what no view has asked for: the reader has gone somewhere else. */
export function dropEarly() {
  for (const { own } of waiting.values()) own.abort();
  waiting.clear();
}
