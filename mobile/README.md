# Aurion for phones

The Expo app of Aurion (Expo 58, React Native 0.88, TypeScript). It shows how far a price could move, and how often the price ended inside a range like that in tests. The range, its record, the checks, the notices and How Aurion works read the same as in the web app in `frontend/`, and the tests below hold them to that. Texts about the phone itself are its own. The view in three dimensions and the browser for past tests stay on the web.

## Run

```bash
cd mobile
npm ci
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:8000 npm run start
```

`EXPO_PUBLIC_API_BASE_URL` is the address of the Aurion backend. In development it defaults to `http://127.0.0.1:8000`. A release build without it says that the address is missing.

- On a real phone, use the address of your computer on the local network. The backend has to listen on that address.
- In the Android emulator, use `http://10.0.2.2:8000`.
- In a browser, add the address of the Expo page to `CORS_ALLOW_ORIGINS` of the backend.

## Check

```bash
npm run typecheck
npm test
```

`npm test` runs the modules without a phone or a bundler: requests, the contract, storage, links, words and the geometry of the figures. Where the web app has the same rule, the test compares the two on `tests/fixtures/api`, so a change to a sentence or a tone in one app fails here until the other follows. `tests/screens.test.cjs` does the same for sentences that stand in a screen: it looks them up in the source of the web app.

The clicks through the app run against a web export, from the root of the repository:

```bash
(cd mobile && EXPO_PUBLIC_API_BASE_URL=http://api.aurion.test npx expo export --platform web --output-dir ../build/mobile-web)
MOBILE_WEB_EXPORT_DIR=build/mobile-web python -m pytest tests/test_mobile_web_smoke.py -q
```

The export has one HTML page. A server for it has to answer every path that is not a file with `index.html`, or a reload of `/forecast/stock/AAPL` finds nothing.

## Structure

- `App.tsx`: fonts, splash screen, providers and navigation.
- `src/api`: the client, the contract as types, the checks that refuse a malformed answer, and `ApiError`.
- `src/figure`: where everything in a figure goes. Pure functions: prices in, coordinates out.
- `src/components`: what is on the screen. `plate/` is the large figure, `forecast/` the parts of the forecast screen.
- `src/screens`: `HomeScreen` is Markets, `AssetDetailScreen` is Forecast and `WelcomeScreen` is the introduction.
- `src/navigation`: the screens, and the only place where links are read and written.
- `src/services/marketService.ts`: what is in memory, what is saved and what has to be asked for.
- `src/storage`: watchlist, saved forecasts, saved rows and settings.
- `src/utils/words.ts`, `format.ts` and `failures.ts`: every sentence and number that the web app also has.
- `src/theme`: `tokens.ts` is generated from `design/tokens.json` by `scripts/build_tokens.py`. Do not edit it.
- `src/intro/replay.ts`: the range of 19 February 2020 that the introduction shows, copied from the opening of the web app. A test compares the two.
- `assets/render_icons.py`: draws the icons and splash images from the symbol in `src/components/Brand.tsx`.

## Links

`aurion://forecast/stock/AAPL?days=14&midpoint=similar&currency=EUR` opens a forecast. `aurion://watchlist` and `aurion://about` open those tabs. In the web export the same paths follow the domain. A malformed symbol, or a number of days or a currency that Aurion does not know, never reaches the server: the setting falls back to the usual one, and a link without a usable asset opens the markets. A well-formed symbol that nobody knows is asked for, and the forecast screen says that no prices were found.

Shared links go to the web app, so that they also open for someone without this app.

## Without a connection

- No price is ever made up. The app shows a saved answer with the date it was made, or says what failed and offers to try again.
- The last 12 forecasts are saved for exactly the settings they were made with. The one that was opened longest ago makes room first. They show at once and are refreshed behind.
- The last 60 market rows are saved too, for Markets and the watchlist. A long watchlist asks for prices one dozen at a time, for the rows that have been in view, the ones on the screen first.
- When the connection comes back, what failed is asked for again. In a long watchlist scrolling on does the same, except while the server asks to wait.
- The watchlist holds 100 assets and is kept on the phone. Aurion has no accounts, so it does not follow to another device by itself; a backup of the phone can hold a copy. Lists from earlier versions stay readable. If the list cannot be read, the app says so and does not write over it.
- About has a button that deletes the saved forecasts and rows. It leaves the watchlist alone.

## Limits

- Native builds were not made or run for this version, on a phone or in a simulator. The JavaScript for Android and iOS compiles, and the app was tested as a web export in Chromium. Haptics, the splash screen, the adaptive icon, VoiceOver, TalkBack, the list of Android permissions and the back gesture still need a check on real phones.
- `npx expo-doctor` passes 19 of its 20 checks. The last one asks for newer releases within Expo 58, among them React Native 0.88.2; take those with `npx expo install --check` and test again.
- `npm audit` lists advisories in the build tools of Expo that cannot be fixed without leaving this SDK.
- An estimate from past prices, not financial advice.
