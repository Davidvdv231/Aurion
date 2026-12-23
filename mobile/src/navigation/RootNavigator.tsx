import React from "react";
import { Platform } from "react-native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator } from "@react-navigation/native-stack";

import { Copy } from "@/components/Copy";
import { TabBar } from "@/components/TabBar";
import { useSettings } from "@/context/SettingsContext";
import type { RootStackParamList, TabParamList } from "@/navigation/types";
import { AboutScreen } from "@/screens/AboutScreen";
import { AssetDetailScreen } from "@/screens/AssetDetailScreen";
import { HomeScreen } from "@/screens/HomeScreen";
import { WatchlistScreen } from "@/screens/WatchlistScreen";
import { WelcomeScreen } from "@/screens/WelcomeScreen";
import { useTheme } from "@/theme/theme";
import { shownSymbol } from "@/utils/symbols";

const MAX_TITLE_SCALE = 1.4;
/** In a browser the title would be a second main heading, next to the name of the asset. */
const plainTitle = Platform.OS === "web" ? ({ children }: { children: string }) => <Copy strong most={MAX_TITLE_SCALE}>{children}</Copy> : undefined;

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tabs = createBottomTabNavigator<TabParamList>();

function TabScreens() {
  return (
    <Tabs.Navigator screenOptions={{ headerShown: false, freezeOnBlur: true }} tabBar={(props) => <TabBar {...props} />}>
      <Tabs.Screen name="Markets" component={HomeScreen} options={{ title: "Markets" }} />
      <Tabs.Screen name="Watchlist" component={WatchlistScreen} options={{ title: "Watchlist" }} />
      <Tabs.Screen name="About" component={AboutScreen} options={{ title: "About" }} />
    </Tabs.Navigator>
  );
}

export function RootNavigator() {
  const { isIntroduced } = useSettings();
  const { colors, fonts } = useTheme();
  return (
    <Stack.Navigator
      initialRouteName={isIntroduced ? "Tabs" : "Intro"}
      screenOptions={{
        headerShadowVisible: false,
        headerStyle: { backgroundColor: colors.page },
        headerTintColor: colors.ink,
        headerTitleStyle: { fontFamily: fonts.strong, fontSize: 17 },
        headerBackButtonDisplayMode: "minimal",
        headerTitleAlign: "center",
        contentStyle: { backgroundColor: colors.page },
      }}
    >
      <Stack.Screen name="Intro" component={WelcomeScreen} options={{ headerShown: false, title: "Aurion" }} />
      <Stack.Screen name="Tabs" component={TabScreens} options={{ headerShown: false, title: "Markets" }} />
      <Stack.Screen name="Forecast" component={AssetDetailScreen} options={({ route }) => ({ title: shownSymbol(route.params.symbol), headerTitle: plainTitle })} />
    </Stack.Navigator>
  );
}
