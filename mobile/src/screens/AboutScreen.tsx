import React, { useState } from "react";
import { Linking, ScrollView, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import appConfig from "../../app.json";

import { apiBaseUrl } from "@/api/client";
import { Button } from "@/components/Button";
import { Copy, Heading } from "@/components/Copy";
import { Facts } from "@/components/Facts";
import { currencyOptions } from "@/components/forecast/SettingsSheet";
import { Masthead } from "@/components/Masthead";
import { OptionList } from "@/components/OptionList";
import { Section } from "@/components/SectionHeader";
import { Sheet } from "@/components/Sheet";
import { TextToggle } from "@/components/TextToggle";
import { useMessages } from "@/context/MessageContext";
import { useSettings } from "@/context/SettingsContext";
import { useLayout } from "@/hooks/useLayout";
import type { RootStackParamList } from "@/navigation/types";
import { market } from "@/services/marketService";
import type { AppearanceChoice } from "@/storage/settings";
import { makeStyles } from "@/theme/theme";
import { currencyName } from "@/utils/format";

const LEAD = "Aurion does not say where a price will go. It says how far the price could move, and how often that was right before.";

const PARTS: { title: string; texts: string[] }[] = [
  {
    title: "How the range is made",
    texts: [
      "Aurion takes about two years of daily closing prices and works out how far the price moves on a typical day. Recent days count for 60%, the whole period for 40%. For shares, a recent fall makes the range wider.",
      "Further ahead the range is wider. Four times as many days makes it twice as wide.",
      "It is built so that the price ends inside it on 80 of 100 days. So on 20 of 100 days it should end outside.",
    ],
  },
  {
    title: "Why the middle is the last price",
    texts: [
      "Because nothing Aurion tested did better. It can also look for similar periods in the past and follow what came next. In tests that missed by slightly more, so you have to ask for it.",
      "Asking for it does not mean you get it. If similar periods fail a check on the asset's own past, Aurion uses the last price and tells you which check failed.",
    ],
  },
  {
    title: "What a larger test found",
    texts: [
      "2,831 past days from 2022 to 2026 on 48 assets, each with a forecast for 7, 14 and 30 days ahead. None of those days was used to tune the method.",
    ],
  },
  {
    title: "What it cannot know",
    texts: [
      "News, earnings dates, takeovers, court cases: none of it is in past prices, so none of it is in the range.",
      "It also cannot see a change coming. After calm years the range is narrow, and the first weeks of a crisis break it.",
    ],
  },
];

const STUDY = [
  ["Days that ended inside the range built to hold on 80%", "79.7%"],
  ["The same, for 30 days ahead only", "78.4%"],
  ["The same, when the next 30 trading days were more than a quarter wilder than the last 60", "66%"],
  ["How much more similar periods missed than the last price", "2.1%"],
  ["How often similar periods pointed the right way", "About half"],
] as const;
const SURVIVORS = "The 48 assets were chosen in 2026. They lean to companies that survived, so the real record may be a little worse.";

const APPEARANCES: { value: AppearanceChoice; label: string }[] = [
  { value: "system", label: "Like the device" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
const NOT_SAVED = "This choice could not be saved. It lasts until you close the app.";

export function AboutScreen() {
  const styles = useStyles();
  const { gutter } = useLayout();
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} testID="about">
      <Masthead />
      <View style={[styles.head, { paddingHorizontal: gutter }]}>
        <Heading level={1}>How Aurion works</Heading>
        <Copy size="lead">{LEAD}</Copy>
      </View>
      <Settings />
      {PARTS.map(({ title, texts }) => (
        <Section key={title} title={title} texts={texts}>
          {title === "What a larger test found" && <Facts facts={STUDY} />}
          {title === "What a larger test found" && <Copy tone="ink2">{SURVIVORS}</Copy>}
        </Section>
      ))}
      <OnTheWeb />
      <OnThisDevice />
    </ScrollView>
  );
}

function Settings() {
  const { currency, appearance, change } = useSettings();
  const show = useMessages();
  const [isChoosing, setChoosing] = useState(false);
  const save = async (changes: Parameters<typeof change>[0]) => {
    if (!(await change(changes))) show({ text: NOT_SAVED });
  };
  return (
    <Section title="Settings" testID="settings">
      <TextToggle legend="Appearance" options={APPEARANCES} value={appearance} onChange={(value) => save({ appearance: value })} />
      <Copy tone="ink2">
        {currency === "NATIVE" ? "Prices are shown in the currency an asset trades in." : `Forecasts are shown in ${currencyName(currency)}.`}
      </Copy>
      <Button label="Change currency" onPress={() => setChoosing(true)} />
      <Sheet title="Currency" isOpen={isChoosing} onClose={() => setChoosing(false)}>
        <OptionList legend="Prices in" options={currencyOptions(null)} value={currency} onChange={(value) => save({ currency: value })} />
      </Sheet>
    </Section>
  );
}

function OnTheWeb() {
  const show = useMessages();
  const open = async () => {
    try {
      await Linking.openURL(apiBaseUrl());
    } catch {
      show({ text: "The web app could not be opened." });
    }
  };
  return (
    <Section title="On the web" texts={["The web app also shows every past test of a range, one by one, and has a view in three dimensions."]}>
      <Button label="Open Aurion on the web" onPress={open} />
    </Section>
  );
}

function OnThisDevice() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const show = useMessages();
  const clear = async () => {
    try {
      await market.clearSaved();
      show({ text: "The saved forecasts and prices are gone from this device." });
    } catch {
      show({ text: "The saved forecasts could not be deleted. Try again." });
    }
  };
  return (
    <Section title="Data on this device" texts={[
      "Prices come from Yahoo Finance, once a day, adjusted for splits and dividends. If they are old, repaired or missing, the forecast says so.",
      "Your watchlist and your last forecasts are kept on this device and nowhere else. The saved forecasts open without a connection.",
    ]}>
      <Button label="Delete saved forecasts" onPress={clear} />
      <Button label="See the introduction again" onPress={() => navigation.navigate("Intro")} />
      <Facts facts={[
        ["Version", appConfig.expo.version],
        ["Typefaces", "Averia Serif Libre by Dan Sayers and Overpass by Delve Fonts, both under the SIL Open Font License"],
      ]} />
    </Section>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.page,
  },
  content: {
    paddingBottom: theme.space.section,
  },
  head: {
    gap: theme.space.md,
    paddingTop: theme.space.lg,
  },
}));
