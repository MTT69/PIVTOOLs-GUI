/** Converting processed vectors to m/s: which calibrations the PIV and Ensemble tabs offer. Pure module. */

/** The calibration methods, as `calibration.active` names them. */
export const CALIBRATION_METHODS = ['planar', 'stereo', 'scale_factor'] as const;
export type CalibrationMethod = (typeof CALIBRATION_METHODS)[number];

export const METHOD_LABEL: Record<CalibrationMethod, string> = {
  planar: 'Planar',
  stereo: 'Stereo',
  scale_factor: 'Scale factor',
};

export type VectorType = 'instantaneous' | 'ensemble';

/** The calibrations that can convert `type`: stereo reconstructs instantaneous vectors only. */
export function methodsFor(type: VectorType): readonly CalibrationMethod[] {
  return type === 'ensemble' ? CALIBRATION_METHODS.filter((m) => m !== 'stereo') : CALIBRATION_METHODS;
}

/** The active calibration when it can convert `type`; null when none is active or it cannot. */
export function methodInUse(active: string | null | undefined, type: VectorType): CalibrationMethod | null {
  return methodsFor(type).find((m) => m === active) ?? null;
}

/** A run left out of a conversion until its light sheet is decided, and why. */
export interface WaitingRun {
  index: number;
  label: string;
  reason: string;
}

/** The `waiting` list, or the `failed` one in the same shape, of a conversion's status; throws when a reply has none. */
export function readWaiting(value: unknown, where: string, list = 'waiting'): WaitingRun[] {
  if (!Array.isArray(value)) throw new Error(`${where} has no "${list}" list; the backend is older than this GUI`);
  return value as WaitingRun[];
}

/** Why a result no longer matches what it was made from, as the viewer says it; null when it does. */
export function outOfDateText(reasons: readonly string[] | undefined): string | null {
  return reasons === undefined || reasons.length === 0 ? null : `Out of date: ${reasons.join('; ')}.`;
}
