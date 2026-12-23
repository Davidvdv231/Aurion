import React from "react";
import { ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AurionSymbol, Wordmark } from "@/components/Brand";
import { Button } from "@/components/Button";
import { Copy, Heading } from "@/components/Copy";
import { useSettings } from "@/context/SettingsContext";
import { useLayout } from "@/hooks/useLayout";
import { IntroFigure } from "@/intro/IntroFigure";
import type { RootStackParamList } from "@/navigation/types";
import { makeStyles } from "@/theme/theme";
import { fittingSize } from "@/utils/textWidth";

const HEADLINE = ["A range can be wrong.", "Aurion shows how often."];
const LARGEST = { phone: 40, tablet: 56 };
/** Next to text set this large, one line per sentence would be smaller than the text itself. */
const LARGE_TEXT_SIZE = 44;
/** Height of everything on the screen that is not the figure, on a narrow phone. */
const AROUND_FIGURE = 430;
const FIGURE = { least: 160, phone: 440, tablet: 640 };

/** The idea in one screen, with a real range that went wrong. */
export function WelcomeScreen({ navigation }: NativeStackScreenProps<RootStackParamList, "Intro">) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { width, height, gutter, isTablet, isLargeText } = useLayout();
  const { change } = useSettings();
  const begin = () => {
    // Saved for next time; if that fails, the introduction shows once more and nothing else is lost.
    void change({ isIntroduced: true });
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.replace("Tabs");
  };
  const side = { paddingHorizontal: gutter };
  const device = isTablet ? "tablet" : "phone";
  const headline = isLargeText && !isTablet ? LARGE_TEXT_SIZE : fittingSize(HEADLINE, width - 2 * gutter, LARGEST[device]);
  const room = height - insets.top - insets.bottom - AROUND_FIGURE;
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.brand, side]} accessible role="img" aria-label="Aurion">
          <AurionSymbol size={22} />
          <Wordmark height={20} />
        </View>
        <View style={[styles.words, side]}>
          <Heading
            level={1} size="figure" strong={false} estimate allowFontScaling={false}
            style={{ fontSize: headline, lineHeight: Math.round(headline * 1.08), letterSpacing: headline * -0.018 }}
          >
            {HEADLINE.join("\n")}
          </Heading>
          <Copy>
            Aurion says how far a price could move, and how often a range like that held in tests. It is built to hold 8 times in 10.
          </Copy>
        </View>
        <View>
          <IntroFigure width={width} height={Math.round(Math.max(FIGURE.least, Math.min(FIGURE[device], room)))} />
          <Copy size="small" tone="ink2" style={[styles.caption, side]}>
            This one was wrong. Until 19 February 2020 the range for this S&P 500 fund had held on 80% of test days. Two trading days later the price fell out of it, and stayed out for the rest of the 30.
          </Copy>
        </View>
      </ScrollView>
      <View style={[styles.foot, side, { paddingBottom: insets.bottom + 16 }]}>
        <Button label="See the markets" kind="solid" onPress={begin} testID="begin" />
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.page,
  },
  content: {
    gap: theme.space.xl,
    paddingBottom: theme.space.xl,
  },
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    minHeight: theme.target,
  },
  words: {
    gap: theme.space.md,
  },
  caption: {
    paddingTop: theme.space.md,
  },
  foot: {
    paddingTop: theme.space.md,
  },
}));
