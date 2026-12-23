// How Aurion works, in the same words as frontend/js/views/how.js: tests/screens.test.cjs looks for
// every sentence there. The study at the end has the same numbers, set as terms with their value.

export interface Part {
  title: string;
  texts: readonly string[];
}

export const LEAD = "Aurion does not say where a price will go. It says how far the price could move, and how often that was right before.";

export const METHOD: readonly Part[] = [
  {
    title: "How the range is made",
    texts: [
      "Aurion takes daily closing prices, about two years of them for shares and a year and a half for coins, and works out how far the price moves on a typical day. Recent days count for 60%, the whole period for 40%. For shares, a recent fall makes the range wider and a rise makes it narrower.",
      "Further ahead the range is wider. Four times as many days makes it twice as wide.",
      "It is built so that the price ends inside it on 80 of 100 days. So on 20 of 100 days it should end outside.",
    ],
  },
  {
    title: "Why the middle is the last price",
    texts: [
      "Because nothing Aurion tested did better. It can also look for similar periods in the past and follow what came next. In tests that missed by slightly more, so you have to ask for it.",
      "Asking for it does not mean you get it. If similar periods fail a check on the asset's own past, Aurion uses the last price and tells you which check failed. Passing is no promise either: where the checks passed in the larger test below, similar periods still missed by 3.8% more than the last price.",
    ],
  },
  {
    title: "How it is tested",
    texts: [
      "For each asset Aurion draws the same range from every past day with enough history before it, then counts how often the price ended inside on the last day. For a share and 30 trading days ahead that is about 330 past forecasts.",
      "Those forecasts overlap: two that start a day apart share almost all their days. Only about 12 of the 330 fit side by side. So a record a few points above or below 80 can be luck.",
      "Aurion also counts every day on the way there. That share is steadier, so it decides whether a range is called too narrow or wider than needed.",
      "The charts show the record too: the edges of a range are drawn with gaps, and the inked part is as long as the record. When the price ended inside 64 times in 100, 64% of the edge is inked.",
    ],
  },
];

export const STUDY: Part & { results: readonly (readonly [string, string])[]; limit: string } = {
  title: "What a larger test found",
  texts: ["2,831 past days from 2022 to 2026 on 48 assets, each with a forecast for 7, 14 and 30 days ahead. None of those days was used to tune the method."],
  results: [
    ["Days that ended inside the range built to hold on 80%", "79.7%"],
    ["The same, for 30 days ahead only", "78.4%"],
    ["Days inside when the next 30 trading days were more than a quarter wilder than the last 60", "66%"],
    ["The same, for 30 days ahead only. This is where it fails.", "62%"],
    ["How much more similar periods missed than the last price", "2.1%"],
    ["How often similar periods pointed the right way", "About half"],
  ],
  limit: "The 48 assets were chosen in 2026. They lean to companies that survived, so the real record may be worse.",
};

export const LIMITS: Part = {
  title: "What it cannot know",
  texts: [
    "News, earnings dates, takeovers, court cases: none of it is in past prices, so none of it is in the range.",
    "It also cannot see a change coming. After calm years the range is narrow, and the first weeks of a crisis break it.",
  ],
};
