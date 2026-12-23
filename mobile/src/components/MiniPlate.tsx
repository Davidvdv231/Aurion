import React, { memo, useMemo } from "react";
import { PixelRatio, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import type { Quote } from "@/api/types";
import { InkLayers } from "@/components/plate/PlateInk";
import { layoutMini } from "@/figure/mini";
import { makeStyles, useTheme } from "@/theme/theme";

interface MiniPlateProps {
  quote: Quote;
  width: number;
  height: number;
}

/** The last closes and the range over the next 30 days, small. The row says the same in words. */
export const MiniPlate = memo(function MiniPlate({ quote, width, height }: MiniPlateProps) {
  const styles = useStyles();
  const { colors } = useTheme();
  const { line, ink } = useMemo(() => layoutMini(quote, width, height, PixelRatio.get()), [quote, width, height]);
  return (
    <View style={[styles.plate, { width, height }]} aria-hidden>
      <Svg width={width} height={height}>
        <InkLayers ink={ink} />
        <Path d={line} fill="none" stroke={colors.ink} strokeWidth={1.5} strokeLinejoin="round" />
      </Svg>
    </View>
  );
});

const useStyles = makeStyles((theme) => ({
  plate: {
    backgroundColor: theme.colors.plate,
  },
}));
