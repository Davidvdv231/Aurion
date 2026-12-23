import React, { useEffect, useMemo, useState } from "react";
import { DarkTheme, DefaultTheme, NavigationContainer, type Theme as NavigationTheme } from "@react-navigation/native";
import { SafeAreaProvider, initialWindowMetrics } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import * as SystemUI from "expo-system-ui";
import { useFonts } from "expo-font";
import { AveriaSerifLibre_300Light } from "@expo-google-fonts/averia-serif-libre/300Light";
import { Overpass_400Regular } from "@expo-google-fonts/overpass/400Regular";
import { Overpass_600SemiBold } from "@expo-google-fonts/overpass/600SemiBold";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { MessageProvider } from "@/context/MessageContext";
import { SettingsProvider, useSettings } from "@/context/SettingsContext";
import { WatchlistProvider } from "@/context/WatchlistContext";
import { createLinking } from "@/navigation/linking";
import { RootNavigator } from "@/navigation/RootNavigator";
import { useTheme, type Theme } from "@/theme/theme";

// Until the fonts and the saved choices are in. It fails only when the splash is already gone.
SplashScreen.preventAutoHideAsync().catch(() => undefined);

function navigationTheme({ scheme, colors, fonts }: Theme): NavigationTheme {
  const base = scheme === "dark" ? DarkTheme : DefaultTheme;
  return {
    ...base,
    colors: {
      ...base.colors,
      background: colors.page,
      card: colors.page,
      text: colors.ink,
      border: colors.rule,
      primary: colors.ink,
      notification: colors.mark,
    },
    fonts: {
      regular: { fontFamily: fonts.measured, fontWeight: "400" },
      medium: { fontFamily: fonts.measured, fontWeight: "400" },
      bold: { fontFamily: fonts.strong, fontWeight: "600" },
      heavy: { fontFamily: fonts.strong, fontWeight: "600" },
    },
  };
}

function Screens() {
  const theme = useTheme();
  const { isReady, isIntroduced } = useSettings();
  const [fontsLoaded, fontError] = useFonts({ AveriaSerifLibre_300Light, Overpass_400Regular, Overpass_600SemiBold });
  const isComplete = isReady && (fontsLoaded || fontError !== null);
  // Asked once per path, long after the first render, so it has to be the value of that moment.
  const [introduced] = useState(() => ({ current: isIntroduced }));
  introduced.current = isIntroduced;
  const linking = useMemo(() => createLinking(() => introduced.current), [introduced]);
  const colors = useMemo(() => navigationTheme(theme), [theme]);

  useEffect(() => {
    // The window behind the app, which shows for a moment when the keyboard or a rotation moves.
    SystemUI.setBackgroundColorAsync(theme.colors.page).catch(() => undefined);
  }, [theme]);
  useEffect(() => {
    if (isComplete) SplashScreen.hide();
  }, [isComplete]);

  if (!isComplete) return null;
  return (
    <NavigationContainer
      theme={colors}
      linking={linking}
      documentTitle={{ formatter: (options) => (options?.title && options.title !== "Aurion" ? `${options.title}, Aurion` : "Aurion") }}
    >
      <StatusBar style={theme.scheme === "dark" ? "light" : "dark"} />
      <RootNavigator />
    </NavigationContainer>
  );
}

export default function App() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <SettingsProvider>
        <ErrorBoundary>
          <MessageProvider>
            <WatchlistProvider>
              <Screens />
            </WatchlistProvider>
          </MessageProvider>
        </ErrorBoundary>
      </SettingsProvider>
    </SafeAreaProvider>
  );
}
