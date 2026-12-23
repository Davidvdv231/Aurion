import React, { Component, type ErrorInfo, type ReactNode } from "react";
import { View } from "react-native";

import { Button } from "@/components/Button";
import { Copy, Heading } from "@/components/Copy";
import { makeStyles } from "@/theme/theme";

interface Props {
  children: ReactNode;
}

interface State {
  hasFailed: boolean;
}

/** The last net. React has no hook for this, so it is the one class in the app. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasFailed: false };

  static getDerivedStateFromError(): State {
    return { hasFailed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Aurion stopped drawing:", error, info.componentStack);
  }

  render() {
    return this.state.hasFailed
      ? <Stopped onRetry={() => this.setState({ hasFailed: false })} />
      : this.props.children;
  }
}

function Stopped({ onRetry }: { onRetry: () => void }) {
  const styles = useStyles();
  return (
    <View style={styles.screen}>
      <Heading level={1}>Aurion stopped</Heading>
      <Copy tone="ink2">Something in the app went wrong. Your watchlist and saved forecasts are still on this device.</Copy>
      <Button label="Open Aurion again" kind="solid" onPress={onRetry} />
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    flex: 1,
    justifyContent: "center",
    gap: theme.space.lg,
    padding: theme.space.xxl,
    backgroundColor: theme.colors.page,
  },
}));
