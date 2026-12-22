import { useState } from "react";
import { nextTimeLeft, timeLeftText } from "@/lib/timeLeft";

/**
 * A running job's time left in words, steady while its estimate wobbles (`nextTimeLeft`); null
 * while there is no estimate. The step shown last is held as state and moved during the render
 * that first sees an estimate outside it.
 */
export function useTimeLeft(seconds: number | null): string | null {
  const [shown, setShown] = useState<number | null>(null);
  if (seconds === null) return null;
  const step = nextTimeLeft(seconds, shown);
  if (step !== shown) setShown(step);
  return timeLeftText(step);
}
