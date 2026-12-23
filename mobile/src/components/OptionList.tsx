import React from "react";
import { Pressable, View } from "react-native";

import { Copy, Heading } from "@/components/Copy";
import { Icon } from "@/components/Icon";
import type { ToggleOption } from "@/components/TextToggle";
import { makeStyles } from "@/theme/theme";
import { webKeys } from "@/utils/webKeys";

interface OptionListProps<T> {
  legend: string;
  help?: string;
  options: readonly ToggleOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

/** One choice out of many, one under the other. */
export function OptionList<T extends string>({ legend, help, options, value, onChange }: OptionListProps<T>) {
  const styles = useStyles();
  return (
    <View role="radiogroup" aria-label={legend}>
      <Heading level={3} size="body">{legend}</Heading>
      {help && <Copy size="small" tone="ink2" style={styles.help}>{help}</Copy>}
      <View style={styles.options}>
        {options.map((option) => {
          const isChosen = option.value === value;
          const choose = () => { if (!isChosen) onChange(option.value); };
          return (
            <Pressable
              key={option.value}
              role="radio"
              aria-checked={isChosen}
              onPress={choose}
              {...webKeys({ " ": choose })}
              style={({ pressed }) => [styles.option, pressed && styles.pressed]}
            >
              <Copy strong={isChosen} style={styles.label}>{option.label}</Copy>
              {isChosen && <Icon name="pass" />}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  help: {
    paddingTop: theme.space.xs,
  },
  options: {
    paddingTop: theme.space.sm,
  },
  option: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.md,
    minHeight: theme.target,
    paddingVertical: theme.space.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.rule,
  },
  label: {
    flex: 1,
    paddingTop: theme.lift,
  },
  pressed: {
    opacity: 0.6,
  },
}));
