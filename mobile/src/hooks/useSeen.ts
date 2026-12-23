import { useState } from "react";
import { useIsFocused } from "@react-navigation/native";

/**
 * False until a screen has been in front once. A shared link puts the markets under its forecast,
 * for the way back, and that screen should not ask for prices before anyone goes there.
 */
export function useSeen(): boolean {
  const isFocused = useIsFocused();
  const [isSeen, setSeen] = useState(isFocused);
  if (isFocused && !isSeen) setSeen(true);
  return isSeen || isFocused;
}
