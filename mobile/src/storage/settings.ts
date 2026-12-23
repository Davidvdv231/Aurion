// Choices that hold for the whole app. Each has its own key; the first two are as old as the app,
// so nobody sees the introduction twice or loses their currency.

import type { DisplayCurrency } from "@/api/types";
import { isCurrency } from "@/navigation/links";
import type { KeyValueStore } from "@/storage/storage";

const INTRODUCED_KEY = "aurion-guest-v1";
const CURRENCY_KEY = "aurion-currency";
const APPEARANCE_KEY = "aurion-appearance";

export type AppearanceChoice = "system" | "light" | "dark";

export interface Settings {
  /** Whether the reader has been through the introduction. */
  isIntroduced: boolean;
  currency: DisplayCurrency;
  appearance: AppearanceChoice;
}

const isAppearance = (value: unknown): value is AppearanceChoice =>
  value === "system" || value === "light" || value === "dark";

export async function readSettings(store: KeyValueStore): Promise<Settings> {
  // A key that cannot be read counts as not set: the app has to start either way.
  const read = (key: string) => store.getItem(key).catch(() => null);
  const [introduced, currency, appearance] = await Promise.all([INTRODUCED_KEY, CURRENCY_KEY, APPEARANCE_KEY].map(read));
  return {
    isIntroduced: introduced === "true",
    currency: isCurrency(currency) ? currency : "NATIVE",
    appearance: isAppearance(appearance) ? appearance : "system",
  };
}

export async function writeSettings(store: KeyValueStore, changes: Partial<Settings>): Promise<void> {
  const entries: [string, string | undefined][] = [
    [INTRODUCED_KEY, changes.isIntroduced === undefined ? undefined : String(changes.isIntroduced)],
    [CURRENCY_KEY, changes.currency],
    [APPEARANCE_KEY, changes.appearance],
  ];
  await Promise.all(entries.map(([key, value]) => (value === undefined ? undefined : store.setItem(key, value))));
}
