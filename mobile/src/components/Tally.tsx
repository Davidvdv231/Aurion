import React, { memo, useState } from "react";
import { View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { tallyPaths } from "@/figure/tally";
import { useTheme } from "@/theme/theme";

const HEIGHT = 34;

/** 100 tests as 100 marks: tall where the price ended inside the range, short where it did not. */
export const Tally = memo(function Tally({ held, target }: { held: number; target: number }) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const paths = tallyPaths(held, target, width, HEIGHT);
  return (
    <View onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)} style={{ height: HEIGHT }} aria-hidden testID="tally">
      {width > 0 && (
        <Svg width={width} height={HEIGHT}>
          <Path d={paths.held} fill={colors.ink} />
          <Path d={paths.missed} fill={colors.miss} />
          <Path d={paths.target} fill={colors.ink} />
        </Svg>
      )}
    </View>
  );
});
