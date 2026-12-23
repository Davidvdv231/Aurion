import React from "react";
import { Pressable, View } from "react-native";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";

import { Copy } from "@/components/Copy";
import { makeStyles } from "@/theme/theme";

const MAX_TAB_TEXT_SCALE = 1.5;

/** Words under a rule. The open tab carries the heavy line that every choice in the app uses. */
export function TabBar({ state, descriptors, navigation, insets }: BottomTabBarProps) {
  const styles = useStyles();
  return (
    <View role="tablist" style={[styles.bar, { paddingBottom: insets.bottom }]}>
      {state.routes.map((route, index) => {
        const isOpen = state.index === index;
        const { title } = descriptors[route.key].options;
        const open = () => {
          const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
          if (!isOpen && !event.defaultPrevented) navigation.navigate(route.name, route.params);
        };
        return (
          <Pressable
            key={route.key}
            role="tab"
            aria-selected={isOpen}
            onPress={open}
            style={({ pressed }) => [styles.tab, isOpen && styles.open, pressed && styles.pressed]}
          >
            <Copy size="small" strong={isOpen} tone={isOpen ? "ink" : "ink2"} most={MAX_TAB_TEXT_SCALE} numberOfLines={1}>
              {title ?? route.name}
            </Copy>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  bar: {
    flexDirection: "row",
    justifyContent: "center",
    borderTopWidth: 1,
    borderTopColor: theme.colors.rule,
    backgroundColor: theme.colors.page,
  },
  tab: {
    flex: 1,
    maxWidth: 200,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    marginTop: -1,
    borderTopWidth: 3,
    borderTopColor: "transparent",
  },
  open: {
    borderTopColor: theme.colors.ink,
  },
  pressed: {
    opacity: 0.6,
  },
}));
