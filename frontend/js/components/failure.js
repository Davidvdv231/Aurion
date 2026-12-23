// A failed request: what happened, what to do, and for a rate limit a clock that runs down.

import { announce } from "../announce.js";
import { h, put } from "../dom.js";
import { describeFailure } from "../failures.js";
import { createNotice } from "./notice.js";

const SECOND = 1000;

const seconds = (number) => (number === 1 ? "1 second" : `${number} seconds`);

/** Counts down and then either retries by itself, when asked to, or offers the button. */
function createCountdown(wait, retry) {
  const deadline = Date.now() + wait * SECOND;
  const button = h("button", { class: "button", type: "button", disabled: true, onclick: () => retry() }, "Try again");
  const automatic = h("input", { type: "checkbox" });
  const clock = h("span", { "data-testid": "countdown" });
  const element = h("div", { class: "countdown" },
    h("p", {}, clock),
    h("div", { class: "actions" }, button,
      h("label", { class: "check" }, automatic, h("span", {}, "Try again by itself when the time is up"))));

  function tick() {
    const left = Math.max(0, Math.ceil((deadline - Date.now()) / SECOND));
    put(clock, left > 0 ? "You can ask again in " : "You can ask again now.", left > 0 && h("b", {}, seconds(left)), left > 0 && ".");
    if (left > 0) return;
    clearInterval(timer);
    button.disabled = false;
    if (automatic.checked) retry();
    else announce("You can ask again now.");
  }

  const timer = setInterval(tick, SECOND);
  tick();
  return { element, stop: () => clearInterval(timer) };
}

/**
 * Returns { element, stop }. `asset` names what was asked for, `note` says which
 * older numbers stand in, `more` is placed under the text and `actions` after the retry button.
 */
export function createFailure(error, { asset = null, retry = null, note = null, more = null, actions = [] } = {}) {
  const { title, text } = describeFailure(error, asset);
  const countdown = error.code === "rate_limited" && retry ? createCountdown(error.retryAfter, retry) : null;
  const button = !countdown && retry && error.retryable
    && h("button", { class: "button", type: "button", onclick: () => retry() }, "Try again");
  const element = createNotice({ title, strong: Boolean(note), testId: "failure" },
    h("p", {}, text, note && ` ${note}`),
    more,
    countdown?.element,
    (button || actions.length > 0) && h("div", { class: "actions" }, button, actions));
  element.dataset.code = error.code;
  return { element, title, stop: () => countdown?.stop() };
}
