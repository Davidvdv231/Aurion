import React from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "@/components/Button";
import { Heading } from "@/components/Copy";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { makeStyles } from "@/theme/theme";

interface SheetProps {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

/** Choices that lie over a screen. The system's own way back closes it as well. */
export function Sheet({ title, isOpen, onClose, children }: SheetProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const isReduced = useReducedMotion();
  return (
    <Modal transparent visible={isOpen} onRequestClose={onClose} animationType={isReduced ? "none" : "fade"} statusBarTranslucent navigationBarTranslucent>
      <View style={styles.screen}>
        {/* Screen readers use Done or the system's gesture; this is only for a tap beside it. */}
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} aria-hidden tabIndex={-1} importantForAccessibility="no" testID="sheet-scrim" />
        <View style={styles.panel} accessibilityViewIsModal testID="sheet">
          <View style={styles.head}>
            <Heading size="lead" style={styles.title}>{title}</Heading>
            <Button label="Done" kind="quiet" onPress={onClose} />
          </View>
          <ScrollView contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + 24 }]}>{children}</ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    flex: 1,
    justifyContent: "flex-end",
    alignItems: "center",
    backgroundColor: "rgba(0, 0, 0, 0.45)",
  },
  panel: {
    width: "100%",
    maxWidth: 560,
    maxHeight: "86%",
    borderTopLeftRadius: theme.radius,
    borderTopRightRadius: theme.radius,
    backgroundColor: theme.colors.page,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: theme.space.xl,
    paddingRight: theme.space.md,
    paddingTop: theme.space.sm,
  },
  title: {
    flex: 1,
    paddingTop: theme.lift,
  },
  body: {
    gap: theme.space.xl,
    paddingHorizontal: theme.space.xl,
    paddingTop: theme.space.sm,
  },
}));
