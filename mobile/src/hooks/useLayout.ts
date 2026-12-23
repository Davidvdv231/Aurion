import { useWindowDimensions } from "react-native";

import { WEB_TEXT_SCALE } from "@/theme/theme";

const TABLET = 700;
const LARGE_TEXT = 1.35;
/** Lines longer than this are hard to read, so wide screens get wider margins instead. */
export const READING_WIDTH = 680;

export interface ScreenLayout {
  width: number;
  height: number;
  isTablet: boolean;
  /** How much larger than usual the reader has set text, 1 for the usual size. */
  textScale: number;
  /** Side by side no longer fits: put things under each other. */
  isLargeText: boolean;
  /** Space left and right of the text. */
  gutter: number;
}

export function useLayout(): ScreenLayout {
  const { width, height, fontScale } = useWindowDimensions();
  const isTablet = width >= TABLET;
  const smallest = isTablet ? 40 : 20;
  const textScale = fontScale * WEB_TEXT_SCALE;
  return {
    width,
    height,
    isTablet,
    textScale,
    isLargeText: textScale >= LARGE_TEXT,
    gutter: Math.max(smallest, (width - READING_WIDTH) / 2),
  };
}
