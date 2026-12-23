// How Aurion works: how the range is made and tested, and what it cannot know.

import { createFigureSlot } from "../components/figure-slot.js";
import { whenNear } from "../components/lazy.js";
import { h, put } from "../dom.js";
import { showMessage } from "../messages.js";
import { playOpening } from "../opening-moment.js";
import { loadStyles } from "../styles.js";

const NO_OPENING = "The opening could not be loaded. Check your connection, then try again.";

/** Days out of 100 in the larger test on which the price was inside, and what the range is built for. */
const STUDY_RESULT = { held: 80, target: 80 };

const STUDY = [
  ["2,831", "past days from 2022 to 2026 on 48 assets, each with a forecast for 7, 14 and 30 days ahead. None of those days was used to tune the method."],
  ["79.7%", "of days ended inside the range that is built to hold on 80%. For 30 days ahead it was 78.4%."],
  ["66%", "of days ended inside it when the next 30 trading days were more than a quarter wilder than the last 60. For 30 days ahead it was 62%. This is where it fails."],
  ["2.1%", "larger miss from following similar periods than from keeping the last price."],
  ["About half", "of the time similar periods pointed the right way. A coin toss does as well."],
];

const text = (...content) => h("p", {}, ...content);

function part(id, title, ...content) {
  return h("section", { class: "wrap part", "aria-labelledby": id },
    h("div", { class: "part-say" }, h("h2", { id }, title)),
    h("div", { class: "part-show prose" }, ...content));
}

/** The same hundred marks as next to every forecast. */
function createStudyTally() {
  return createFigureSlot({
    load: () => import("../figures/tally.js"),
    create: (module, container) => module.createTally(container, STUDY_RESULT),
    className: "tally-place",
    failure: "",
  });
}

/** The range from the opening, drawn like every past test. Loads when the reader comes near. */
function createWrongRange() {
  const place = h("div", { class: "wrong-place" });
  let slot = null;
  const stopWaiting = whenNear(place, () => {
    slot = createFigureSlot({
      load: async () => {
        const [module] = await Promise.all([import("../past-tests/example.js"), loadStyles("/css/past-tests.css")]);
        return module;
      },
      create: (module, container) => module.createExample(container),
      className: "past-tests",
    });
    put(place, slot.element);
  });
  return {
    place,
    destroy() {
      stopWaiting();
      slot?.destroy();
    },
  };
}

function openingPart(place) {
  const button = h("button", {
    class: "button", type: "button",
    async onclick() {
      if (!await playOpening(() => button.focus())) showMessage(NO_OPENING);
    },
  }, "Play the opening");
  return part("opening-title", "A range that was wrong",
    text("On 19 February 2020 this method would have drawn this range for a fund that follows the S&P\u00a0500. Until then the range had held on 80 of 100 test days."),
    place,
    h("p", {}, button));
}

export function createHowView(root) {
  const tally = createStudyTally();
  const wrong = createWrongRange();
  put(root,
    h("div", { class: "wrap page-head" },
      h("h1", { tabindex: "-1" }, "How Aurion works"),
      h("p", { class: "lead" }, "Aurion does not say where a price will go. It says how far the price could move, and how often that was right before.")),
    part("range-title", "How the range is made",
      text("Aurion takes daily closing prices, about two years of them for shares and a year and a half for coins, and works out how far the price moves on a typical day. Recent days count for 60%, the whole period for 40%. For shares, a recent fall makes the range wider and a rise makes it narrower."),
      text("Further ahead the range is wider. Four times as many days makes it twice as wide."),
      text("It is built so that the price ends inside it on 80 of 100 days. So on 20 of 100 days it should end outside.")),
    part("middle-title", "Why the middle is the last price",
      text("Because nothing Aurion tested did better. It can also look for similar periods in the past and follow what came next. In tests that missed by slightly more, so you have to ask for it."),
      text("Asking for it does not mean you get it. If similar periods fail a check on the asset's own past, Aurion uses the last price and tells you which check failed. Passing is no promise either: where the checks passed in the larger test below, similar periods still missed by 3.8% more than the last price.")),
    part("test-title", "How it is tested",
      text("For each asset Aurion draws the same range from every past day with enough history before it, then counts how often the price ended inside on the last day. For a share and 30 trading days ahead that is about 330 past forecasts."),
      text("Those forecasts overlap: two that start a day apart share almost all their days. Only about 12 of the 330 fit side by side. So a record a few points above or below 80 can be luck."),
      text("Aurion also counts every day on the way there. That share is steadier, so it decides whether a range is called too narrow or wider than needed."),
      text("The charts show the record too: the edges of a range are drawn with gaps, and the inked part is as long as the record. When the price ended inside 64 times in 100, 64% of the edge is inked.")),
    part("study-title", "What a larger test found",
      h("div", { class: "study-tally" }, tally.element, h("p", { class: "sub" }, "One hundred test days: tall where the range held, short where it missed. The line stands at 80, what the range is built for.")),
      h("dl", { class: "study" }, STUDY.map(([number, meaning]) => h("div", {}, h("dt", {}, number), h("dd", {}, meaning)))),
      text("The 48 assets were chosen in 2026. They lean to companies that survived, so the real record may be worse.")),
    part("limits-title", "What it cannot know",
      text("News, earnings dates, takeovers, court cases: none of it is in past prices, so none of it is in the range."),
      text("It also cannot see a change coming. After calm years the range is narrow, and the first weeks of a crisis break it.")),
    openingPart(wrong.place),
    part("data-title", "Where the prices come from",
      text("Yahoo Finance, once a day, adjusted for splits and dividends. A day counts once its exchange has closed. If prices are old or missing, the forecast says so."),
      text("Your watchlist, recently opened assets and last few forecasts are kept in this browser. Aurion has no accounts.")));
  return { title: "How Aurion works", ready: Promise.resolve(), accepts: () => false, destroy() {
    tally.destroy();
    wrong.destroy();
  } };
}
