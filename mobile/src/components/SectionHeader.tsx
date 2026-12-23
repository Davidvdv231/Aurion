import React from "react";
import { View } from "react-native";

import { Copy, Heading } from "@/components/Copy";
import { useLayout } from "@/hooks/useLayout";
import { makeStyles } from "@/theme/theme";

interface SectionProps {
  title: string;
  /** What the section says before it shows anything, one string per paragraph. */
  texts?: readonly string[];
  children?: React.ReactNode;
  testID?: string;
}

/** One part of a screen: a heading, what it says, then what it shows. */
export function Section({ title, texts = [], children, testID }: SectionProps) {
  const styles = useStyles();
  const { gutter } = useLayout();
  return (
    <View style={[styles.section, { paddingHorizontal: gutter }]} testID={testID}>
      <Heading>{title}</Heading>
      {texts.map((text) => <Copy key={text} tone="ink2">{text}</Copy>)}
      {children}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  section: {
    gap: theme.space.md,
    paddingTop: theme.space.section,
  },
}));
