import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { addNetworkStateListener } from "expo-network";

export type ReturnReason =
  /** The reader came back to the app. */
  | "active"
  /** The connection came back. */
  | "online";

/** Calls `onReturn` when there is a reason to look for newer prices. `away` is how long the reader was gone, in milliseconds. */
export function useReturn(onReturn: (reason: ReturnReason, away: number) => void): void {
  const latest = useRef(onReturn);
  useEffect(() => {
    latest.current = onReturn;
  });

  useEffect(() => {
    let leftAt: number | null = null;
    const app = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        leftAt ??= Date.now();
        return;
      }
      if (leftAt !== null) latest.current("active", Date.now() - leftAt);
      leftAt = null;
    });
    // Unknown at first: the app may have been opened without a connection.
    let wasConnected = false;
    const network = addNetworkStateListener(({ isConnected }) => {
      if (isConnected && !wasConnected) latest.current("online", 0);
      wasConnected = isConnected === true;
    });
    return () => {
      app.remove();
      network.remove();
    };
  }, []);
}
