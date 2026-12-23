import { Platform } from "react-native";

interface KeyPress {
  key: string;
  preventDefault: () => void;
}

/**
 * Keys for the web export, by name: { ArrowLeft: () => … }. React Native has no such prop, so
 * phones get nothing; their screen readers and keyboards use the accessibility actions instead.
 */
export function webKeys(actions: Record<string, () => void>): object {
  if (Platform.OS !== "web") return {};
  return {
    onKeyDown(event: KeyPress) {
      const action = actions[event.key];
      if (!action) return;
      event.preventDefault();
      action();
    },
  };
}
