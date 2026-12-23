import React, { useRef } from "react";
import { TextInput, View } from "react-native";

import { IconButton } from "@/components/Button";
import { Icon } from "@/components/Icon";
import { makeStyles, useTheme } from "@/theme/theme";

const MAX_TEXT = 30;

interface SearchFieldProps {
  value: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
}

export function SearchField({ value, onChange, onSubmit }: SearchFieldProps) {
  const styles = useStyles();
  const { colors, scheme } = useTheme();
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const clear = () => {
    onChange("");
    input.current?.focus();
  };
  return (
    <View style={styles.field} accessibilityRole="search">
      <Icon name="search" size={18} color={colors.ink2} />
      <TextInput
        ref={input}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        aria-label="Search for a stock, fund or coin"
        placeholder="Name or symbol"
        placeholderTextColor={colors.ink3}
        selectionColor={colors.mark}
        keyboardAppearance={scheme}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        returnKeyType="go"
        maxLength={MAX_TEXT}
        style={styles.input}
      />
      {value !== "" && <IconButton icon="fail" label="Clear the search" onPress={clear} />}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.space.xs,
    minHeight: theme.target,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.ink3,
  },
  input: {
    flex: 1,
    // Without this the browser keeps the field as wide as twenty letters.
    minWidth: 0,
    minHeight: theme.target,
    paddingHorizontal: theme.space.xs,
    paddingVertical: 0,
    paddingTop: theme.lift,
    fontFamily: theme.fonts.measured,
    fontSize: theme.text.body.fontSize,
    color: theme.colors.ink,
    borderRadius: theme.radius,
  },
}));
