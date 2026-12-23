import React from "react";
import { View } from "react-native";

import { Copy, Heading } from "@/components/Copy";
import { Icon } from "@/components/Icon";
import { makeStyles } from "@/theme/theme";

interface NoteProps {
  title: string;
  children?: React.ReactNode;
  testID?: string;
}

/** Something that has to be read before the rest. */
export function Note({ title, children, testID }: NoteProps) {
  const styles = useStyles();
  return (
    <View style={styles.note} testID={testID}>
      <View style={styles.sign}><Icon name="notice" size={18} /></View>
      <View style={styles.body}>
        <Heading level={3} size="body">{title}</Heading>
        {typeof children === "string" ? <Copy size="small" tone="ink2">{children}</Copy> : children}
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  note: {
    flexDirection: "row",
    gap: theme.space.md,
    padding: theme.space.lg,
    borderRadius: theme.radius,
    backgroundColor: theme.colors.plate,
  },
  sign: {
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.7,
    borderColor: theme.colors.ink,
    borderRadius: theme.radius,
  },
  body: {
    flex: 1,
    gap: theme.space.sm,
  },
}));
