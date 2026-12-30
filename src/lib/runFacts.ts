/**
 * What the backend holds about each run (`GET /backend/runs/facts`): the time between the
 * two images of a pair and, for a stereo pair, where its light sheet is. Both live in a
 * small file beside the run's raw images, so they travel with the images. Pure module.
 */
import type { NumberFieldRule } from '@/lib/numberField';

/** Where a run's time step comes from: its own recording, or typed by the user. */
export type TimeStepOrigin = 'recording' | 'typed';

export type SheetState = 'settled' | 'not_settled' | 'not_found' | 'accepted' | 'at_board';

/** One camera pair's light sheet, relative to the calibration board's plane. */
export interface Sheet {
  z_mm: number;
  tilt_x_rad: number;
  tilt_y_rad: number;
  state: SheetState;
  n_images: number | null;
  window_size: number | null;
  /** The kernel that flattened the images; null at the board. */
  interpolator: string | null;
  rms_px: number | null;
  iterations: number | null;
  copied_from: string | null;
  model_fingerprint: string;
  /** Whole px added to a run pixel to get the calibration's, lower camera first; null at the board. */
  corner_shift_px: [[number, number], [number, number]] | null;
}

export interface RunFacts {
  /** Position in `paths.source_paths`, from 0. */
  index: number;
  source: string;
  label: string;
  dt_s: number | null;
  dt_origin: TimeStepOrigin | null;
  /** Keyed `Cam1_Cam2`, the lower camera first. */
  sheets: Record<string, Sheet>;
  /** Why this run's file or recording could not be read; null when it was. */
  error: string | null;
}

/** A time step in seconds. Blank clears it. `5e-6` reads as 0.000005. */
export const TIME_STEP_RULE = {
  kind: 'decimal',
  blank: 'null',
  greaterThan: 0,
} as const satisfies NumberFieldRule;

const UNITS = [
  { unit: 's', seconds: 1 },
  { unit: 'ms', seconds: 1e-3 },
  { unit: 'µs', seconds: 1e-6 },
  { unit: 'ns', seconds: 1e-9 },
] as const;

/** Digits shown of a time step in its everyday unit. */
const SHOWN_DIGITS = 6;

/** `seconds` in the unit people say it in ("5 µs"), so a slip of the exponent shows. */
export function everydayTime(seconds: number): string {
  // A hair under a whole unit (999.9999999 µs from 1e-3) still belongs to the larger one.
  const scale = UNITS.find((u) => Number((seconds / u.seconds).toPrecision(SHOWN_DIGITS)) >= 1) ?? UNITS[UNITS.length - 1];
  return `${Number((seconds / scale.seconds).toPrecision(SHOWN_DIGITS))} ${scale.unit}`;
}

/** The facts of the run a Setup row shows, or null until they describe that row's saved path. */
export function factsOfRow(
  runs: readonly RunFacts[],
  configIndex: number | null,
  source: string,
): RunFacts | null {
  if (configIndex === null) return null;
  const run = runs.find((r) => r.index === configIndex);
  return run !== undefined && run.source === source ? run : null;
}

/** `runs` with the ones a reply carries put in their place. */
export function withUpdatedRuns(runs: readonly RunFacts[], updated: readonly RunFacts[]): RunFacts[] {
  return runs.map((run) => updated.find((u) => u.index === run.index) ?? run);
}
