import { type FiguresUnwritten, readFiguresUnwritten } from '@/lib/figuresUnwritten';

/**
 * The self-calibration replies, read by name. A value the backend could not make finite (a
 * diverged fit) arrives as null and stays null, shown as "not finite", never as a zero.
 */

const STATUS = 'self_cal/status';
const RESULT = 'self_cal/result';

/** One iteration of the self-calibration convergence history; null where a value is not finite. */
export interface SC2IterationRecord {
  iteration: number;
  rms_disparity: number | null;
  delta_z: number | null;
  delta_tilt_x: number | null;
  delta_tilt_y: number | null;
  cumulative_z: number | null;
  cumulative_tilt_x: number | null;
  cumulative_tilt_y: number | null;
}

/** A completed self-calibration run (the job's flat result fields); null where not finite. */
export interface SC2Result {
  converged: boolean;
  n_iterations: number;
  z_offset: number | null;
  tilt_x: number | null;
  tilt_y: number | null;
  tilt_x_deg: number | null;
  tilt_y_deg: number | null;
  final_rms_disparity: number | null;
  history: SC2IterationRecord[];
  figures: string[];
  /** Each diagnostic figure (or the figure folder) that could not be written, with why. */
  figures_unwritten: FiguresUnwritten;
}

/** The saved self_cal block on the stereo record (the total sheet); null where not finite. */
export interface SC2Status {
  z_offset: number | null;
  tilt_x_deg: number | null;
  tilt_y_deg: number | null;
  final_rms_disparity: number | null;
  converged: boolean;
  n_iterations: number;
  n_images: number;
  window_size: number;
  overlap: number | null;
  /** Number of bakes the total sheet spans (null for a block that predates the counter). */
  n_bakes: number | null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function wholeNumber(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a whole number`);
  return v;
}

function flag(v: unknown, where: string): boolean {
  if (typeof v !== 'boolean') throw new Error(`${where} is ${JSON.stringify(v)}, not true or false`);
  return v;
}

/** A finite number, or null meaning the backend's value was not finite; anything else throws naming where. */
function finiteOrNull(v: unknown, where: string): number | null {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a number or null`);
  return v;
}

function readIteration(v: unknown, i: number): SC2IterationRecord {
  const where = `${STATUS}: history[${i}]`;
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not an iteration`);
  return {
    iteration: wholeNumber(v.iteration, `${where}.iteration`),
    rms_disparity: finiteOrNull(v.rms_disparity, `${where}.rms_disparity`),
    delta_z: finiteOrNull(v.delta_z, `${where}.delta_z`),
    delta_tilt_x: finiteOrNull(v.delta_tilt_x, `${where}.delta_tilt_x`),
    delta_tilt_y: finiteOrNull(v.delta_tilt_y, `${where}.delta_tilt_y`),
    cumulative_z: finiteOrNull(v.cumulative_z, `${where}.cumulative_z`),
    cumulative_tilt_x: finiteOrNull(v.cumulative_tilt_x, `${where}.cumulative_tilt_x`),
    cumulative_tilt_y: finiteOrNull(v.cumulative_tilt_y, `${where}.cumulative_tilt_y`),
  };
}

/** A completed self_cal/status reply's result fields; a missing or malformed one throws naming it. */
export function readSelfCalResult(data: Record<string, unknown>): SC2Result {
  if (!Array.isArray(data.history)) throw new Error(`${STATUS}: history is ${JSON.stringify(data.history)}, not a list`);
  if (!Array.isArray(data.figures) || !data.figures.every((f) => typeof f === 'string')) {
    throw new Error(`${STATUS}: figures is ${JSON.stringify(data.figures)}, not a list of file names`);
  }
  return {
    converged: flag(data.converged, `${STATUS}: converged`),
    n_iterations: wholeNumber(data.n_iterations, `${STATUS}: n_iterations`),
    z_offset: finiteOrNull(data.z_offset, `${STATUS}: z_offset`),
    tilt_x: finiteOrNull(data.tilt_x, `${STATUS}: tilt_x`),
    tilt_y: finiteOrNull(data.tilt_y, `${STATUS}: tilt_y`),
    tilt_x_deg: finiteOrNull(data.tilt_x_deg, `${STATUS}: tilt_x_deg`),
    tilt_y_deg: finiteOrNull(data.tilt_y_deg, `${STATUS}: tilt_y_deg`),
    final_rms_disparity: finiteOrNull(data.final_rms_disparity, `${STATUS}: final_rms_disparity`),
    history: data.history.map(readIteration),
    figures: data.figures,
    figures_unwritten: readFiguresUnwritten(data.figures_unwritten, STATUS),
  };
}

/** The saved block of a self_cal/result reply that has one; a missing or malformed field throws naming it. */
export function readSelfCalStatus(data: Record<string, unknown>): SC2Status {
  return {
    z_offset: finiteOrNull(data.z_offset, `${RESULT}: z_offset`),
    tilt_x_deg: finiteOrNull(data.tilt_x_deg, `${RESULT}: tilt_x_deg`),
    tilt_y_deg: finiteOrNull(data.tilt_y_deg, `${RESULT}: tilt_y_deg`),
    final_rms_disparity: finiteOrNull(data.final_rms_disparity, `${RESULT}: final_rms_disparity`),
    converged: flag(data.converged, `${RESULT}: converged`),
    n_iterations: wholeNumber(data.n_iterations, `${RESULT}: n_iterations`),
    n_images: wholeNumber(data.n_images, `${RESULT}: n_images`),
    window_size: wholeNumber(data.window_size, `${RESULT}: window_size`),
    overlap: finiteOrNull(data.overlap, `${RESULT}: overlap`),
    n_bakes: data.n_bakes === null ? null : wholeNumber(data.n_bakes, `${RESULT}: n_bakes`),
  };
}

/** A value to `digits` places with its unit, or "not finite" where the backend sent null. */
export function fixedOrNotFinite(v: number | null, digits: number, unit = ''): string {
  return v === null ? 'not finite' : `${v.toFixed(digits)}${unit}`;
}
