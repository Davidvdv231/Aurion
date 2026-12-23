import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Appearance, Platform, useColorScheme } from "react-native";

import { readSettings, writeSettings, type Settings } from "@/storage/settings";
import { storage } from "@/storage/storage";
import { SchemeContext, type Scheme } from "@/theme/theme";

interface SettingsValue extends Settings {
  /** False until the saved choices are read. */
  isReady: boolean;
  /** Resolves to false when the choice holds only until the app closes. */
  change: (changes: Partial<Settings>) => Promise<boolean>;
}

const DEFAULTS: Settings = { isIntroduced: false, currency: "NATIVE", appearance: "system" };

const SettingsContext = createContext<SettingsValue | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const system: Scheme = useColorScheme() === "dark" ? "dark" : "light";
  const { appearance } = settings ?? DEFAULTS;

  useEffect(() => {
    let isActive = true;
    readSettings(storage).then((saved) => { if (isActive) setSettings(saved); });
    return () => { isActive = false; };
  }, []);

  useEffect(() => {
    // Keyboards, share sheets and the status bar follow this; the browser has no such setting.
    if (Platform.OS !== "web") Appearance.setColorScheme(appearance === "system" ? "unspecified" : appearance);
  }, [appearance]);

  const change = useCallback(async (changes: Partial<Settings>) => {
    setSettings((current) => ({ ...(current ?? DEFAULTS), ...changes }));
    try {
      await writeSettings(storage, changes);
      return true;
    } catch {
      return false;
    }
  }, []);

  const value = useMemo(
    () => ({ ...(settings ?? DEFAULTS), isReady: settings !== null, change }),
    [settings, change],
  );
  return (
    <SettingsContext.Provider value={value}>
      <SchemeContext.Provider value={appearance === "system" ? system : appearance}>{children}</SchemeContext.Provider>
    </SettingsContext.Provider>
  );
}

export function useSettings(): SettingsValue {
  const value = useContext(SettingsContext);
  if (!value) throw new Error("useSettings must be used within SettingsProvider");
  return value;
}
