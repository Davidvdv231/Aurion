import React from "react";
import { Pressable, View } from "react-native";

import { Copy } from "@/components/Copy";
import { makeStyles } from "@/theme/theme";
import { webKeys } from "@/utils/webKeys";

export interface ToggleOption<T> {
  value: T;
  label: string;
  /** What a screen reader says when the label is too short to stand alone. */
  spoken?: string;
}

interface TextToggleProps<T> {
  /** What the choice is about. Shown before the options unless `hideLegend` is set. */
  legend: string;
  hideLegend?: boolean;
  options: readonly ToggleOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

/** One choice out of a few, as words: the chosen one is underlined heavily. */
export function TextToggle<T extends string | number>({ legend, hideLegend, options, value, onChange }: TextToggleProps<T>) {
  const styles = useStyles();
  return (
    <View role="radiogroup" aria-label={legend} style={styles.group}>
      {!hideLegend && <Copy size="small" tone="ink2" aria-hidden style={styles.legend}>{legend}</Copy>}
      <View style={styles.options}>
        {options.map((option) => {
          const isChosen = option.value === value;
          const choose = () => { if (!isChosen) onChange(option.value); };
          return (
            <Pressable
              key={option.value}
              role="radio"
              aria-checked={isChosen}
              aria-label={option.spoken ?? option.label}
              onPress={choose}
              {...webKeys({ " ": choose })}
              style={({ pressed }) => [styles.option, isChosen && styles.chosen, pressed && styles.pressed]}
            >
              <Copy size="small" strong={isChosen} tone={isChosen ? "ink" : "ink2"}>{option.label}</Copy>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  group: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: theme.space.md,
  },
  legend: {
    paddingTop: theme.lift,
  },
  options: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  option: {
    minWidth: theme.target,
    minHeight: theme.target,
    alignItems: "center",
    justifyContent: "center",
    paddingTop: theme.lift + 2,
    paddingHorizontal: 13,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.rule,
    // Keeps the words in place when the line under the chosen one gets heavier.
    paddingBottom: 2,
  },
  chosen: {
    borderBottomWidth: 3,
    borderBottomColor: theme.colors.ink,
    paddingBottom: 0,
  },
  pressed: {
    opacity: 0.6,
  },
}));
