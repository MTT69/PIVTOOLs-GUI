/**
 * An infill pass block (`infilling.mid_pass`, `ensemble_infilling.final_pass`, ...)
 * as the GUI saves it. Pure module.
 *
 * The config schema requires every parameter of the pass's method inside
 * `parameters`, and refuses a parameter of another method. So a method change
 * replaces the whole parameter set with the new method's, pre-filled from
 * `GET /backend/config/defaults?kind=infill&method=<name>` (`fetchEntryDefaults` in
 * `configDefaults.ts`), and a parameter edit saves the whole set.
 */
import type { InfillDefaults } from './configDefaults';

/** One infill pass. A final pass also has `enabled`. */
export interface InfillPass {
  method: string;
  parameters: Record<string, unknown>;
  enabled?: boolean;
}

/** `pass` switched to the defaults' method, with exactly that method's parameters. */
export function infillPassForMethod(pass: Partial<InfillPass>, defaults: InfillDefaults): InfillPass {
  return { ...pass, method: defaults.method, parameters: { ...defaults.parameters } };
}

/** `pass` with one parameter changed and the rest of its set kept. */
export function withInfillParameter(pass: InfillPass, key: string, value: unknown): InfillPass {
  return { ...pass, parameters: { ...pass.parameters, [key]: value } };
}

/** A choice and its label, as a select lists it. */
export type Choice = readonly [value: string, label: string];

/**
 * Every infill method the config schema accepts (`INFILL_METHODS` in the backend's
 * `config_schema/spec.py`), with its label. A config naming any of them shows it here.
 */
export const INFILL_METHOD_LABELS: ReadonlyArray<Choice> = [
  ['nearest', 'Nearest Valid Neighbour'],
  ['knn', 'K-Nearest Neighbors'],
  ['harmonic', 'Harmonic (smooth least-squares, noise-robust)'],
  ['griddata_linear', 'Triangulated Interpolation (griddata)'],
  ['rbf_local', 'Local Radial Basis Functions'],
];

/** `knn`'s weightings (`KNN_WEIGHTS`, sklearn KNeighborsRegressor). */
export const KNN_WEIGHTS: ReadonlyArray<Choice> = [
  ['uniform', 'Uniform'],
  ['distance', 'Distance'],
];

/** `knn`'s neighbour searches (`KNN_ALGORITHMS`). */
export const KNN_ALGORITHMS: ReadonlyArray<Choice> = [
  ['auto', 'Auto'],
  ['ball_tree', 'Ball Tree'],
  ['kd_tree', 'KD Tree'],
  ['brute', 'Brute Force'],
];

/** `griddata_linear`'s interpolation choices (`GRIDDATA_METHODS`, scipy.interpolate.griddata). */
export const GRIDDATA_METHODS: ReadonlyArray<Choice> = [
  ['linear', 'Linear'],
  ['nearest', 'Nearest'],
  ['cubic', 'Cubic'],
];

/** `rbf_local`'s kernels (`RBF_KERNELS`, scipy.interpolate.RBFInterpolator). */
export const RBF_KERNELS: ReadonlyArray<Choice> = [
  ['thin_plate_spline', 'Thin-Plate Spline'],
  ['linear', 'Linear'],
  ['cubic', 'Cubic'],
  ['quintic', 'Quintic'],
  ['multiquadric', 'Multiquadric'],
  ['inverse_multiquadric', 'Inverse Multiquadric'],
  ['inverse_quadratic', 'Inverse Quadratic'],
  ['gaussian', 'Gaussian'],
];
