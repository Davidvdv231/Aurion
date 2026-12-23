import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

import type { DisplayCurrency, PredictResponse, SimilarPeriod } from "@/api/types";
import { Button, IconButton } from "@/components/Button";
import { Copy, Heading } from "@/components/Copy";
import { FailureNote } from "@/components/FailureNote";
import { Comparison } from "@/components/forecast/Comparison";
import { Drivers } from "@/components/forecast/Drivers";
import { GhostLead, Record, Statement } from "@/components/forecast/Lead";
import { NoForecast } from "@/components/forecast/NoForecast";
import { DataNotes, FallbackNote } from "@/components/forecast/Notices";
import { SettingsSheet } from "@/components/forecast/SettingsSheet";
import { SimilarPeriods } from "@/components/forecast/SimilarPeriods";
import { Sources } from "@/components/forecast/Sources";
import { ForecastChart } from "@/components/ForecastChart";
import { ForecastTable } from "@/components/ForecastTable";
import { LiveText } from "@/components/LiveText";
import { TextToggle } from "@/components/TextToggle";
import { WatchButton } from "@/components/WatchButton";
import { useMessages } from "@/context/MessageContext";
import { useSettings } from "@/context/SettingsContext";
import { useWatchlist } from "@/context/WatchlistContext";
import type { ForecastState } from "@/hooks/forecastState";
import { useForecast } from "@/hooks/useForecast";
import { useLayout } from "@/hooks/useLayout";
import { usePull } from "@/hooks/usePull";
import { useSlowly } from "@/hooks/useSlowly";
import { DAYS_AHEAD, type ForecastParams } from "@/navigation/links";
import type { RootStackParamList } from "@/navigation/types";
import { makeStyles } from "@/theme/theme";
import { day, days, moment, price } from "@/utils/format";
import { progressText } from "@/utils/progress";
import { shareForecast } from "@/utils/share";
import { shownName, shownSymbol } from "@/utils/symbols";
import { assetName, midpointWords, missingClose, spoken, STILL_WORKING } from "@/utils/words";

type Props = NativeStackScreenProps<RootStackParamList, "Forecast">;

export function AssetDetailScreen({ route, navigation }: Props) {
  const styles = useStyles();
  const { gutter } = useLayout();
  const { params } = route;
  const settings = useSettings();
  const currency = params.currency ?? settings.currency;
  const { assetType, symbol, days: horizon, midpoint } = params;
  const query = useMemo(
    () => ({ assetType, symbol, days: horizon, engine: midpoint === "similar" ? "ml" as const : "stat" as const, currency }),
    [assetType, symbol, horizon, midpoint, currency],
  );
  const forecast = useForecast(query);
  const { shown, isWorking, error, refresh } = forecast;
  const isSlow = useSlowly(isWorking);
  const pull = usePull(refresh);
  const answer = shown?.forecast ?? null;
  const name = answer ? assetName(answer) : params.name ?? symbol;

  useEffect(() => {
    // "INGA" was answered as "INGA.AS": the address and the watchlist should say so too.
    if (answer && answer.symbol !== symbol && shown?.query.symbol === symbol) navigation.setParams({ symbol: answer.symbol });
  }, [answer, shown, symbol, navigation]);
  useHeaderActions(navigation, params, name, forecast);

  const change = useCallback((changes: Partial<ForecastParams>) => navigation.setParams(changes), [navigation]);
  const changeCurrency = useCallback((next: DisplayCurrency) => {
    void settings.change({ currency: next });
    navigation.setParams({ currency: undefined });
  }, [settings, navigation]);
  const progress = isWorking && isSlow ? STILL_WORKING : progressText(forecast);
  return (
    <Page pull={pull} forecast={answer}>
      {(scrolling) => (
        <>
          <View style={[styles.top, { paddingHorizontal: gutter }]}>
            <Identity name={name} symbol={answer?.symbol ?? symbol} forecast={answer} />
            {(answer || isWorking || error?.retryable) && (
              <TextToggle
                legend={assetType === "crypto" ? "Days ahead" : "Trading days ahead"}
                options={DAYS_AHEAD.map((value) => ({ value, label: String(value), spoken: `${days(value, assetType)} ahead` }))}
                value={horizon}
                onChange={(value) => change({ days: value })}
              />
            )}
            {error && answer && (
              <FailureNote error={error} asset={query} onRetry={refresh} instead={`Below is the forecast that was made on ${moment(answer.generated_at)}.`} />
            )}
            {error && !answer && (
              <NoForecast
                error={error} query={query} onRetry={refresh}
                onOpen={(next) => navigation.replace("Forecast", next)}
                onLeave={() => navigation.popTo("Tabs", { screen: "Markets" })}
              />
            )}
            {!answer && isWorking && <><Copy tone="ink2">{progress}</Copy><GhostLead /></>}
          </View>
          {answer && (
            <Answer
              forecast={answer} params={params} currency={currency} progress={progress}
              onMidpoint={(next) => change({ midpoint: next })} onCurrency={changeCurrency} {...scrolling}
            />
          )}
          <LiveText text={answer && !isWorking && !error ? spoken(answer) : progress ?? ""} />
        </>
      )}
    </Page>
  );
}

interface Scrolling {
  onChartAt: (y: number) => void;
  onShowChart: () => void;
}

interface PageProps {
  pull: React.ComponentProps<typeof ScrollView>["refreshControl"];
  forecast: PredictResponse | null;
  children: (scrolling: Scrolling) => React.ReactNode;
}

function Page({ pull, forecast, children }: PageProps) {
  const styles = useStyles();
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const chartY = useRef(0);
  const scrolling = useMemo<Scrolling>(() => ({
    onChartAt: (y) => { chartY.current = y; },
    onShowChart: () => scroll.current?.scrollTo({ y: chartY.current, animated: true }),
  }), []);
  return (
    <ScrollView
      ref={scroll}
      refreshControl={pull}
      style={styles.screen}
      contentContainerStyle={styles.content}
      aria-busy={forecast === null}
      testID="forecast"
    >
      {children(scrolling)}
    </ScrollView>
  );
}

/** Answers that say the asset is not there, so there is nothing to keep an eye on. */
const NOT_THERE = ["not_found", "wrong_asset_type"];

function useHeaderActions(navigation: Props["navigation"], params: ForecastParams, name: string, { shown, error }: ForecastState) {
  const show = useMessages();
  const { isWatched } = useWatchlist();
  const forecast = shown?.forecast ?? null;
  const canWatch = isWatched(params) || forecast !== null || !NOT_THERE.includes(error?.code ?? "");
  useLayoutEffect(() => {
    const share = async () => {
      if (!forecast) return;
      const result = await shareForecast(forecast, params);
      if (result === "copied") show({ text: "Link copied." });
      if (result === "failed") show({ text: "The forecast could not be shared. Try again." });
    };
    navigation.setOptions({
      headerRight: () => (
        <View style={{ flexDirection: "row" }}>
          {canWatch && <WatchButton assetType={params.assetType} symbol={params.symbol} name={name} />}
          {forecast && <IconButton icon="share" label={`Share the forecast for ${shownName({ symbol: params.symbol, name })}`} onPress={share} testID="share" />}
        </View>
      ),
    });
  }, [navigation, params, name, forecast, canWatch, show]);
}

function Identity({ name, symbol, forecast }: { name: string; symbol: string; forecast: PredictResponse | null }) {
  const missing = forecast && missingClose(forecast);
  return (
    <View>
      <Heading level={1}>
        {shownName({ symbol, name })}
        {name !== symbol && <Copy size="title" tone="ink2">{`  ${shownSymbol(symbol)}`}</Copy>}
      </Heading>
      {forecast && (
        <Copy tone="ink2" tabular testID="close-line">
          Closed at <Copy strong tabular>{price(forecast.stats.last_close, forecast.display_currency)}</Copy>
          {` on ${day(forecast.source.as_of)}.${forecast.exchange ? ` ${forecast.exchange}.` : ""}`}
        </Copy>
      )}
      {missing && <Copy size="small" tone="ink2" testID="missing-close">{missing}</Copy>}
    </View>
  );
}

interface AnswerProps extends Scrolling {
  forecast: PredictResponse;
  params: ForecastParams;
  currency: DisplayCurrency;
  progress: string | null;
  onMidpoint: (midpoint: ForecastParams["midpoint"]) => void;
  onCurrency: (currency: DisplayCurrency) => void;
}

function Answer({ forecast, params, currency, progress, onMidpoint, onCurrency, onChartAt, onShowChart }: AnswerProps) {
  const styles = useStyles();
  const { gutter } = useLayout();
  const [picked, setPicked] = useState<SimilarPeriod | null>(null);
  const [isChoosing, setChoosing] = useState(false);
  useEffect(() => setPicked(null), [forecast]);
  return (
    <>
      <View style={[styles.lead, { paddingHorizontal: gutter }]}>
        <DataNotes forecast={forecast} wanted={currency} />
        <Statement forecast={forecast} updating={progress} />
        <Record evaluation={forecast.evaluation} />
        <FallbackNote forecast={forecast} />
      </View>
      <View onLayout={({ nativeEvent }) => onChartAt(nativeEvent.layout.y)}>
        <ForecastChart forecast={forecast} picked={picked} />
      </View>
      <View style={[styles.settings, { paddingHorizontal: gutter }]}>
        <Copy size="small" tone="ink2">{midpointWords(forecast)}</Copy>
        <Button label="Change middle or currency" onPress={() => setChoosing(true)} testID="open-settings" />
      </View>
      <Drivers forecast={forecast} />
      <SimilarPeriods forecast={forecast} picked={picked} onPick={setPicked} onShowChart={onShowChart} />
      <Comparison forecast={forecast} />
      <ForecastTable forecast={forecast} />
      <Sources forecast={forecast} />
      <SettingsSheet
        forecast={forecast} isOpen={isChoosing} onClose={() => setChoosing(false)}
        midpoint={params.midpoint} currency={currency} onMidpoint={onMidpoint} onCurrency={onCurrency}
      />
    </>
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
  top: {
    gap: theme.space.lg,
    paddingTop: theme.space.sm,
  },
  lead: {
    gap: theme.space.xl,
    paddingTop: theme.space.xl,
    paddingBottom: theme.space.xl,
  },
  settings: {
    gap: theme.space.md,
    paddingTop: theme.space.xl,
  },
}));
