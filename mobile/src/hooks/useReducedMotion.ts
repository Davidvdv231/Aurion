import { useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";

// Read once for the whole app, so that a figure knows it at its first drawing. Until the phone has
// answered, nothing moves.
let isReduced = true;
const listeners = new Set<() => void>();

function set(value: boolean): void {
  isReduced = value;
  listeners.forEach((listener) => listener());
}

AccessibilityInfo.isReduceMotionEnabled().then(set, () => undefined);
AccessibilityInfo.addEventListener("reduceMotionChanged", set);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the reader asked for less motion. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, () => isReduced);
}
