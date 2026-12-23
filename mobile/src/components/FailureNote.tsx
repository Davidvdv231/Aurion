import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useNetworkState } from "expo-network";

import type { AssetId } from "@/api/client";
import type { ApiError } from "@/api/errors";
import { Button } from "@/components/Button";
import { Copy } from "@/components/Copy";
import { LiveText } from "@/components/LiveText";
import { Note } from "@/components/Note";
import { makeStyles } from "@/theme/theme";
import { describeFailure } from "@/utils/failures";

const SECOND = 1000;

interface FailureNoteProps {
  error: ApiError;
  asset?: AssetId;
  onRetry: () => void;
  /** What stands below instead: "These rows were saved on …". */
  instead?: string;
  /** Other ways on, after the retry button. */
  children?: React.ReactNode;
}

const secondsLeft = ({ at, retryAfterSeconds }: ApiError) =>
  Math.max(0, Math.ceil((at + (retryAfterSeconds ?? 0) * SECOND - Date.now()) / SECOND));

/** Seconds left until a rate limit ends, counted from when the error came in. */
function useSecondsLeft(error: ApiError): number {
  const [left, setLeft] = useState(() => secondsLeft(error));
  useEffect(() => {
    setLeft(secondsLeft(error));
    if (secondsLeft(error) === 0) return undefined;
    const timer = setInterval(() => {
      const next = secondsLeft(error);
      setLeft(next);
      if (next === 0) clearInterval(timer);
    }, SECOND);
    return () => clearInterval(timer);
  }, [error]);
  return left;
}

export function FailureNote({ error, asset, onRetry, instead, children }: FailureNoteProps) {
  const styles = useStyles();
  const { isConnected } = useNetworkState();
  const left = useSecondsLeft(error);
  const { title, text } = describeFailure(error, { asset, isConnected });
  const isLimited = error.retryAfterSeconds !== null;
  return (
    <Note title={title} testID="failure">
      <Copy size="small" tone="ink2">{[text, instead].filter(Boolean).join(" ")}</Copy>
      {isLimited && (
        <Copy size="small" tabular testID="countdown">
          {left > 0 ? `You can ask again in ${left === 1 ? "1 second" : `${left} seconds`}.` : "You can ask again now."}
        </Copy>
      )}
      <View style={styles.actions}>
        {(error.retryable || isLimited) && <Button label="Try again" onPress={onRetry} disabled={left > 0} />}
        {children}
      </View>
      <LiveText text={isLimited && left === 0 ? "You can ask again now." : title} />
    </Note>
  );
}

const useStyles = makeStyles((theme) => ({
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.space.sm,
  },
}));
