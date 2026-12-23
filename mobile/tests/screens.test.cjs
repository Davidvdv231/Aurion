// Sentences that stand in a screen and not in words.ts have to be the web app's own as well. The
// web app writes them in its views, so they are looked up in the source of those.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRuntime } = require('./runtime.cjs');

const PHONE = path.join(__dirname, '..', 'src');
const WEB = path.join(__dirname, '..', '..', 'frontend');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

/** Whole sentences between quotes in a source file: not names, labels or styles. */
const sentencesOf = (source) => [...source.matchAll(/"([^"\n]{40,}\.)"/g)].map(([, sentence]) => sentence);

const SAME = [
  ['screens/HomeScreen.tsx', ['index.html', 'js/views/market.js'], 2],
  ['components/forecast/Drivers.tsx', ['js/views/asset-details.js'], 1],
  ['components/forecast/Comparison.tsx', ['js/views/asset-details.js'], 2],
  ['components/forecast/Sources.tsx', ['js/views/asset-sources.js'], 1],
];
for (const [phone, pages, least] of SAME) {
  test(`${phone} says the same as the web app`, () => {
    const web = pages.map((page) => read(WEB, page)).join('\n');
    const sentences = sentencesOf(read(PHONE, phone));
    assert.ok(sentences.length >= least, `found ${sentences.length} sentences to compare`);
    for (const sentence of sentences) assert.ok(web.includes(sentence), sentence);
  });
}

test('the rank of the last 20 days is told in the same words, as no reason for the width', () => {
  const rank = /`(They moved more than [^`]+)`/;
  assert.equal(read(PHONE, 'components/forecast/Drivers.tsx').match(rank)[1], read(WEB, 'js/figures/drivers.js').match(rank)[1]);
});

test('the legend names the ink and the edge of the range like the web app', () => {
  const details = read(WEB, 'js/views/asset-details.js');
  const legend = read(PHONE, 'components/plate/Legend.tsx');
  for (const text of ['Daily closing prices', 'The stronger the ink, the more likely a price is on that day', 'Edge of the range']) {
    assert.ok(details.includes(`"${text}"`), `web: ${text}`);
    assert.ok(legend.includes(`"${text}"`), `phone: ${text}`);
  }
});

test('How Aurion works says the same as the web app', () => {
  const { LEAD, LIMITS, METHOD, STUDY } = createRuntime()('@/screens/aboutText');
  const how = read(WEB, 'js/views/how.js');
  const texts = [LEAD, STUDY.limit, ...[...METHOD, LIMITS].flatMap(({ title, texts: said }) => [title, ...said])];
  for (const text of texts) assert.ok(how.includes(text), text);
  for (const [, number] of STUDY.results) assert.ok(how.includes(number), number);
});

function sourceFiles(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(folder, entry.name);
    return entry.isDirectory() ? sourceFiles(file) : file.endsWith('.tsx') ? [file] : [];
  });
}

test('every picture with a description is one thing to a screen reader on a phone', () => {
  // A plain View is skipped by VoiceOver, and its description with it, unless it is `accessible`.
  const pictures = sourceFiles(PHONE).flatMap((file) => read(file).match(/<View[^>]*role="img"[^>]*>/g) ?? []);
  assert.ok(pictures.length >= 3);
  for (const picture of pictures) assert.match(picture, /\saccessible\s/);
});
