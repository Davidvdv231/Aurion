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

/** Seconds left until a rate limit ends, counted from when the error came in. */
function useSecondsLeft(error: ApiError): number {
  const wait = error.retryAfterSeconds ?? 0;
  const [left, setLeft] = useState(wait);
  useEffect(() => {
    setLeft(wait);
    if (wait === 0) return undefined;
    const deadline = Date.now() + wait * SECOND;
    const timer = setInterval(() => {
      const next = Math.max(0, Math.ceil((deadline - Date.now()) / SECOND));
      setLeft(next);
      if (next === 0) clearInterval(timer);
    }, SECOND);
    return () => clearInterval(timer);
  }, [error, wait]);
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
