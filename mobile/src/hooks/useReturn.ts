import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { addNetworkStateListener } from "expo-network";

export type ReturnReason =
  /** The reader came back to the app. */
  | "active"
  /** The connection came back. */
  | "online";

/** Calls `onReturn` when there is a reason to look for newer prices. */
export function useReturn(onReturn: (reason: ReturnReason) => void): void {
  const latest = useRef(onReturn);
  useEffect(() => {
    latest.current = onReturn;
  });

  useEffect(() => {
    let wasAway = false;
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active" && wasAway) latest.current("active");
      wasAway = state !== "active";
    });
    // Unknown at first: the app may have been opened without a connection.
    let wasConnected = false;
    const network = addNetworkStateListener(({ isConnected }) => {
      if (isConnected && !wasConnected) latest.current("online");
      wasConnected = isConnected === true;
    });
    return () => {
      app.remove();
      network.remove();
    };
  }, []);
}
