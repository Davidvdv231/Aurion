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
import { LEAD, LIMITS, METHOD, STUDY } from "@/screens/aboutText";
import { market } from "@/services/marketService";
import type { AppearanceChoice } from "@/storage/settings";
import { makeStyles } from "@/theme/theme";
import { currencyName } from "@/utils/format";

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
      {METHOD.map(({ title, texts }) => <Section key={title} title={title} texts={texts} />)}
      <Section title={STUDY.title} texts={STUDY.texts}>
        <Facts facts={STUDY.results} />
        <Copy tone="ink2">{STUDY.limit}</Copy>
      </Section>
      <Section title={LIMITS.title} texts={LIMITS.texts} />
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
      "Prices come from Yahoo Finance, once a day, adjusted for splits and dividends. If they are old or missing, the forecast says so.",
      "Your watchlist and your last forecasts are kept on this device. Aurion has no accounts. The saved forecasts open without a connection.",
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
