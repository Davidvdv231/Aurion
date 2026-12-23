import React, { useEffect, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";

import { useReducedMotion } from "@/hooks/useReducedMotion";
import { tokens } from "@/theme/tokens";

interface RevealProps {
  /** Left side and width of what appears, in the parent's pixels. */
  left: number;
  width: number;
  height: number;
  /** A new value develops the ink again. */
  stamp: string;
  children: React.ReactNode;
}

const { develop } = tokens.motion.duration;
const [x1, y1, x2, y2] = tokens.motion.easing.both;

/**
 * Lets the ink appear from today outwards. Two opposite shifts make a moving edge, so it runs on
 * the phone's own animation thread and nothing is drawn again.
 */
export function Reveal({ left, width, height, stamp, children }: RevealProps) {
  const isReduced = useReducedMotion();
  const progress = useRef(new Animated.Value(isReduced ? 1 : 0)).current;

  useEffect(() => {
    if (isReduced) {
      progress.setValue(1);
      return undefined;
    }
    progress.setValue(0);
    const animation = Animated.timing(progress, {
      toValue: 1, duration: develop, easing: Easing.bezier(x1, y1, x2, y2), useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [stamp, isReduced, progress]);

  const shift = (from: number) => ({ transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) }] });
  return (
    <View pointerEvents="none" style={[styles.window, { left, width, height }]}>
      <Animated.View style={[styles.window, StyleSheet.absoluteFill, shift(-width)]}>
        <Animated.View style={shift(width)}>{children}</Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  window: { position: "absolute", top: 0, overflow: "hidden" },
});
