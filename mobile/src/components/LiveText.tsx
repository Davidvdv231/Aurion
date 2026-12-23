import React, { useEffect } from "react";
import { AccessibilityInfo, Platform, StyleSheet, Text } from "react-native";

/**
 * Something a screen reader should say when it changes. Phones are asked to say it; a browser
 * reads it from a live region that nobody sees.
 */
export function LiveText({ text }: { text: string }) {
  useEffect(() => {
    if (text && Platform.OS !== "web") AccessibilityInfo.announceForAccessibility(text);
  }, [text]);
  return Platform.OS === "web" ? <Text aria-live="polite" style={styles.hidden}>{text}</Text> : null;
}

const styles = StyleSheet.create({
  hidden: { position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 },
});
