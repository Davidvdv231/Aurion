// One short message at a time, above the tab bar, with at most one thing to do about it.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Copy } from "@/components/Copy";
import { Button } from "@/components/Button";
import { LiveText } from "@/components/LiveText";
import { READING_WIDTH } from "@/hooks/useLayout";
import { makeStyles } from "@/theme/theme";

const READ_MS = 5000;
const ACT_MS = 10_000;
const ABOVE_TABS = 64;

export interface Message {
  text: string;
  action?: { label: string; run: () => void };
}

type ShowMessage = (message: Message) => void;

const MessageContext = createContext<ShowMessage | null>(null);

export function MessageProvider({ children }: { children: React.ReactNode }) {
  const [message, setMessage] = useState<Message | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = useCallback<ShowMessage>((next) => {
    clearTimeout(timer.current);
    setMessage(next);
    timer.current = setTimeout(() => setMessage(null), next.action ? ACT_MS : READ_MS);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  return (
    <MessageContext.Provider value={show}>
      {children}
      <LiveText text={message?.text ?? ""} />
      {message && <MessageBar message={message} onDone={() => setMessage(null)} />}
    </MessageContext.Provider>
  );
}

function MessageBar({ message, onDone }: { message: Message; onDone: () => void }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { text, action } = message;
  return (
    <View pointerEvents="box-none" style={[styles.place, { bottom: insets.bottom + ABOVE_TABS }]}>
      <View style={styles.bar} testID="message">
        <Copy size="small" style={styles.text}>{text}</Copy>
        {action && <Button label={action.label} onPress={() => { action.run(); onDone(); }} />}
      </View>
    </View>
  );
}

export function useMessages(): ShowMessage {
  const show = useContext(MessageContext);
  if (!show) throw new Error("useMessages must be used within MessageProvider");
  return show;
}

const useStyles = makeStyles((theme) => ({
  place: {
    position: "absolute",
    left: theme.space.lg,
    right: theme.space.lg,
    alignItems: "center",
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.lg,
    width: "100%",
    maxWidth: READING_WIDTH,
    paddingVertical: theme.space.sm,
    paddingLeft: theme.space.lg,
    paddingRight: theme.space.sm,
    borderWidth: 1,
    borderColor: theme.colors.rule,
    borderRadius: theme.radius,
    backgroundColor: theme.colors.page,
    boxShadow: "0 1px 2px rgba(0, 0, 0, 0.08), 0 10px 28px rgba(0, 0, 0, 0.16)",
  },
  text: {
    flex: 1,
    paddingVertical: theme.space.sm,
  },
}));
