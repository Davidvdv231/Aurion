import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeMatches, resolveText, typedChoices } from "../../frontend/js/matching.js";

const APPLE = { symbol: "AAPL", name: "Apple", asset_type: "stock", score: 90 };
const FERRARI = { symbol: "RACE", name: "Ferrari", asset_type: "stock", score: 40 };
const ING = { symbol: "INGA.AS", name: "ING Groep", asset_type: "stock", score: 80 };
const BITCOIN = { symbol: "BTC-USD", name: "Bitcoin", asset_type: "crypto", score: 95 };
const ALL = [APPLE, FERRARI, ING, BITCOIN];

const symbolFor = (typed, matches = ALL) => resolveText(typed, matches)?.symbol;

test("the best matches come first, whatever their kind", () => {
  assert.deepEqual(mergeMatches([APPLE, FERRARI], [BITCOIN]), [BITCOIN, APPLE, FERRARI]);
});

test("Enter opens a symbol, a coin by its short name, or a company by its first word", () => {
  assert.equal(symbolFor("aapl"), "AAPL");
  assert.equal(symbolFor("btc"), "BTC-USD");
  assert.equal(symbolFor("ing"), "INGA.AS");
  assert.equal(symbolFor("Apple"), "AAPL");
});

test("a coin whose Yahoo symbol carries a number opens by its short name too", () => {
  const uniswap = { symbol: "UNI7083-USD", name: "Uniswap", asset_type: "crypto", score: 20 };
  assert.equal(symbolFor("uni", [uniswap]), "UNI7083-USD");
  assert.deepEqual(typedChoices("uni", [uniswap]).map(({ assetType }) => assetType), ["stock"]);
});

test("a coin opens by the symbol the app shows for it", () => {
  // Regression: Aurion shows UNI7083-USD as UNI-USD, and typing that opened a stock.
  const uniswap = { symbol: "UNI7083-USD", name: "Uniswap", asset_type: "crypto", score: 20 };
  for (const typed of ["UNI-USD", "uni-usd", "UNI7083-USD"]) {
    assert.deepEqual(resolveText(typed, [uniswap]), { assetType: "crypto", symbol: "UNI7083-USD", name: "Uniswap" });
    assert.deepEqual(typedChoices(typed, [uniswap]).map(({ assetType }) => assetType), ["stock"]);
  }
});

test("Enter never opens a company that only looks similar", () => {
  assert.equal(symbolFor("F"), "F");
  assert.equal(symbolFor("f"), "F");
  assert.equal(symbolFor("ferr"), "FERR");
});

test("a symbol that is not listed can still be opened", () => {
  assert.deepEqual(resolveText("shel.l", []), { assetType: "stock", symbol: "SHEL.L", name: null });
});

test("text that cannot be a symbol opens nothing", () => {
  assert.equal(resolveText("the best stock", []), null);
  assert.equal(resolveText("  ", []), null);
});

test("the list offers the typed text itself as a stock and as a coin", () => {
  assert.deepEqual(typedChoices("sol", []), [
    { assetType: "stock", symbol: "SOL", name: null },
    { assetType: "crypto", symbol: "SOL-USD", name: null },
  ]);
  assert.deepEqual(typedChoices("AAPL", ALL).map(({ assetType }) => assetType), ["crypto"]);
  assert.deepEqual(typedChoices("what is this", ALL), []);
});
