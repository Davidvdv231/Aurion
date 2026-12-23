import { Platform } from "react-native";
import * as Haptics from "expo-haptics";

/** One tick for one step: another day under the finger, or an asset saved. Browsers get none. */
export function tick(): void {
  if (Platform.OS === "web") return;
  // A phone without a vibration motor refuses, and nothing is lost by that.
  Haptics.selectionAsync().catch(() => undefined);
}
