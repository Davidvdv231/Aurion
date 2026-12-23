import { useEffect, useState } from "react";

const SLOW_AFTER_MS = 5000;

/** True once `isWorking` has lasted long enough that someone wonders whether anything happens. */
export function useSlowly(isWorking: boolean): boolean {
  const [isSlow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!isWorking) return undefined;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isWorking]);
  return isSlow;
}
