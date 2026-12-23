import React from "react";
import { Pressable, type Insets } from "react-native";

import { Copy } from "@/components/Copy";
import { Icon, type IconName } from "@/components/Icon";
import { makeStyles, useTheme } from "@/theme/theme";

interface ButtonProps {
  label: string;
  onPress: () => void;
  /** Solid for the one main thing to do on a screen, quiet for things beside the point. */
  kind?: "solid" | "outline" | "quiet";
  disabled?: boolean;
  testID?: string;
}

export function Button({ label, onPress, kind = "outline", disabled = false, testID }: ButtonProps) {
  const styles = useStyles();
  return (
    <Pressable
      role="button"
      aria-disabled={disabled}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.button, styles[kind], pressed && styles.pressed]}
    >
      <Copy size="small" strong tone={kind === "solid" ? "page" : disabled ? "ink3" : "ink"} style={styles.label}>
        {label}
      </Copy>
    </Pressable>
  );
}

interface IconButtonProps {
  icon: IconName;
  /** What a press does, for screen readers. */
  label: string;
  onPress: () => void;
  filled?: boolean;
  hitSlop?: Insets;
  testID?: string;
}

export function IconButton({ icon, label, onPress, filled, hitSlop, testID }: IconButtonProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  return (
    <Pressable
      role="button"
      aria-label={label}
      onPress={onPress}
      hitSlop={hitSlop}
      testID={testID}
      style={({ pressed }) => [styles.icon, pressed && styles.pressed]}
    >
      <Icon name={icon} size={22} color={colors.ink} filled={filled} />
    </Pressable>
  );
}

const useStyles = makeStyles((theme) => ({
  button: {
    minHeight: theme.target,
    alignSelf: "flex-start",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.space.lg,
    paddingVertical: theme.space.sm,
    borderWidth: 1,
    borderRadius: theme.radius,
  },
  solid: {
    borderColor: theme.colors.ink,
    backgroundColor: theme.colors.ink,
  },
  outline: {
    borderColor: theme.colors.ink3,
  },
  quiet: {
    borderColor: "transparent",
    paddingHorizontal: theme.space.md,
  },
  label: {
    paddingTop: theme.lift,
    textAlign: "center",
  },
  icon: {
    width: theme.target,
    height: theme.target,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius,
  },
  pressed: {
    opacity: 0.6,
  },
}));
