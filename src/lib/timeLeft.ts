/**
 * The one wording of an estimated time left ("about 2 min left"), for every progress display.
 *
 * An estimate read from a running job wobbles, by 10 to 15 % early on, so the time is shown in
 * coarse steps and a step shown is kept until the estimate has clearly left it. Rounding alone
 * would not do: an estimate wobbling across a rounding boundary would flip the text at every poll.
 */

const MINUTE = 60;
const HOUR = 60 * MINUTE;

/** Shown past the longest numbered time: too long to put a number on. */
const LONGER = Infinity;
/** The times shown, seconds, each at most 1.5 times the one before. 0 stands for the last minute. */
const STEPS = [
  0,
  ...[1, 1.5, 2, 3, 4, 5, 7, 10, 15, 20, 30, 45].map((m) => m * MINUTE),
  ...[1, 1.5, 2, 3, 4, 6, 8, 12, 18, 24, 36, 48].map((h) => h * HOUR),
  LONGER,
];
const LONGEST = STEPS[STEPS.length - 2];

/**
 * A step is kept while the estimate is within this factor of it. Two neighbours 1.5 apart are then
 * both kept over a range 1.45² / 1.5 = 1.4 wide, wider than a 15 % wobble spans (1.15 / 0.85 = 1.35).
 */
const KEEP = 1.45;

/** Whether `shown` still says an estimate of `seconds` well enough to stay. */
function stays(shown: number, seconds: number): boolean {
  if (shown === 0) return seconds < MINUTE;
  if (shown === LONGER) return seconds > LONGEST;
  return seconds >= shown / KEEP && seconds <= shown * KEEP;
}

/** The step nearest to `seconds`, by ratio. */
function nearest(seconds: number): number {
  if (seconds < MINUTE) return 0;
  if (seconds > LONGEST * KEEP) return LONGER;
  return STEPS.slice(1, -1).reduce((best, step) => (
    Math.abs(Math.log(seconds / step)) < Math.abs(Math.log(seconds / best)) ? step : best));
}

/**
 * The step to show for an estimate of `seconds` left, given the step shown now (null for none):
 * the same one while it still fits, else the first one on the way that does. (The nearest could
 * skip a step, whose range would then not overlap the one left, and the text could flip back.)
 * `timeLeftText` words the step.
 */
export function nextTimeLeft(seconds: number, shown: number | null): number {
  if (!(seconds >= 0)) throw new Error(`the time left is ${seconds}, not a number of seconds`);
  if (shown === null) return nearest(seconds);
  if (stays(shown, seconds)) return shown;
  const onTheWay = seconds > shown ? STEPS.filter((s) => s > shown) : STEPS.filter((s) => s < shown).reverse();
  return onTheWay.find((s) => stays(s, seconds)) ?? nearest(seconds);
}

/** 1 -> "1", 1.5 -> "1½". */
const countText = (n: number): string => (Number.isInteger(n) ? String(n) : `${Math.floor(n)}½`);

/** The words for a step `nextTimeLeft` answered. */
export function timeLeftText(step: number): string {
  if (step === 0) return 'less than a minute left';
  if (step === LONGER) return `more than ${LONGEST / (24 * HOUR)} days left`;
  return step < HOUR ? `about ${countText(step / MINUTE)} min left` : `about ${countText(step / HOUR)} h left`;
}
