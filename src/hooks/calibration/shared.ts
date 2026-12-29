/**
 * Types and small helpers shared by every calibration tab hook (see `useCalibrationCore`).
 */

import { Diagnosis } from '@/lib/sourceDiagnosis';
import { errorMessage } from '@/lib/api';
import { CameraIdentities, NO_IDENTITIES, recordingIdentities } from '@/lib/cameraIdentity';
import { ANY_NUMBER_OR_AUTO, parseNumberField, type NumberFieldRule } from '@/lib/numberField';
import type { ViewOverlay } from '@/lib/boardOverlay';

/*
 * The calibration form holds its number settings (px/mm, board geometry, view count) as
 * text: blank is unset, and the backend then uses the sidecar or says what is missing. The text
 * only ever comes from a number box that committed it (`useNumberField`, which refuses text
 * that does not read) or from a loaded number, so the readers below throw on any other text
 * rather than read its leading digits.
 */

/*
 * Ranges of ChArUco settings are the sidecar schema's (`calibration_sidecar.py`), repeated here
 * so the box refuses an out-of-range value instead of a refused save putting it back.
 */

/**
 * The fewest squares a ChArUco board has along a side: OpenCV's board needs one interior corner
 * (the sidecar schema's `CHARUCO_MIN_SQUARES`).
 */
const CHARUCO_MIN_SQUARES = 2;

/** A ChArUco square count: a whole number of at least 2, or blank (unset). */
export const CHARUCO_SQUARES = { kind: 'integer', blank: 'null', min: CHARUCO_MIN_SQUARES } as const satisfies NumberFieldRule;

/*
 * The two ChArUco detector settings the sidecar requires (it refuses a null): a blank box is an
 * error, never saved.
 */

/** Corners a ChArUco view must show to be used: a whole number of at least 1. */
export const MIN_CORNERS = { kind: 'integer', min: 1 } as const satisfies NumberFieldRule;

/** Marker side over square side on a ChArUco board: strictly between 0 and 1. */
export const MARKER_RATIO = { kind: 'decimal', greaterThan: 0, lessThan: 1 } as const satisfies NumberFieldRule;

/** The number of calibration views: blank counts the images found, otherwise at least 1. */
export const VIEW_COUNT = { kind: 'integer', blank: 'null', min: 1 } as const satisfies NumberFieldRule;

/** A calibration number setting's text as its number; `null` when blank (unset). */
export const numOrNull = (s: string): number | null => {
  const read = parseNumberField(s, ANY_NUMBER_OR_AUTO);
  if (!read.ok) throw new Error(`A calibration setting holds "${s}", which is not a number`);
  return read.value;
};

/**
 * A number loaded from the settings sidecar as the form's text: blank when `null` or absent.
 * Anything but a finite number (a hand-edited settings.yaml) throws an error naming `key`,
 * so the load fails visibly instead of the form reading part of it.
 */
export const loadedNumberText = (value: unknown, key: string): string => {
  if (value == null) return '';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  throw new Error(`settings.yaml ${key} is ${JSON.stringify(value)}, which is not a number`);
};

/**
 * A number the sidecar requires, loaded as the form's text. The backend refuses a settings
 * file without it, so null or absent here is a broken reply: it throws naming `key`.
 */
export const loadedRequiredNumberText = (value: unknown, key: string): string => {
  if (value == null) throw new Error(`settings.yaml ${key} is missing: the settings file holds no value for it`);
  return loadedNumberText(value, key);
};

/*
 * Readers of the settings reply for hydration. The backend's schema refuses a settings file
 * without any of these keys, so a missing or mistyped value is a broken reply: each throws an
 * error naming `key`, and the load fails visibly instead of the form holding a value of its own.
 */

/** A settings value the file always holds (it may itself be null where the schema allows). */
export function loadedRequired<T>(value: T | undefined, key: string): T {
  if (value === undefined) throw new Error(`settings.yaml ${key} is missing: the settings file holds no value for it`);
  return value;
}

/** A whole number of the settings file (a camera, a 1-based frame). */
export function loadedWhole(value: unknown, key: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`settings.yaml ${key} is ${JSON.stringify(value)}, not a whole number`);
  }
  return value;
}

/** A true/false of the settings file. */
export function loadedFlag(value: unknown, key: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`settings.yaml ${key} is ${JSON.stringify(value)}, not true or false`);
  return value;
}

/** A choice of the settings file. */
export function loadedChoice<T extends string>(value: unknown, key: string, choices: readonly T[]): T {
  const found = choices.find((c) => c === value);
  if (found === undefined) throw new Error(`settings.yaml ${key} is ${JSON.stringify(value)}, not one of ${choices.join(', ')}`);
  return found;
}

/**
 * A form value the settings reply always sets, read where the form shows it only once loaded:
 * null there is a broken hydration and throws naming the setting.
 */
export function loaded<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`The calibration settings loaded without ${name}`);
  return value;
}

/** A 1-based frame number (the datum frame): a whole number of at least 1. */
export const FRAME_NUMBER = { kind: 'integer', min: 1 } as const satisfies NumberFieldRule;

/** The view-count text as its number; `null` when blank (count the images found). */
export const positiveIntOrNull = (s: string): number | null => {
  const read = parseNumberField(s, VIEW_COUNT);
  if (!read.ok) throw new Error(`The calibration view count holds "${s}": ${read.error}`);
  return read.value;
};

/** One camera's `/calibration/validate` result (`validate_images_generic` shape plus its diagnosis). */
export interface CameraValidationResult extends Diagnosis {
  valid: boolean;
  /** Files, .set entries or .cine frames found (the backend's auto view count source). */
  found_count: number;
  expected_count?: number;
  sample_files?: string[];
  first_image_preview?: string;
  image_size?: [number, number];
  camera_path?: string;
  format_detected?: string;
  error?: string;
}

/** A camera whose validation failed before the backend answered: no diagnosis. */
export const emptyValidation = (error: string): CameraValidationResult => ({
  valid: false, found_count: 0, error, found: null, suggestions: [], streams: null, warnings: [],
});

/**
 * The camera identities of one calibration recording, from the first camera whose
 * result carries the `.set` stream table (every camera of one recording shares it).
 * `error` is set, and the identities empty, when the table breaks the contract.
 */
export function calibrationIdentities(
  results: readonly CameraValidationResult[],
): { identities: CameraIdentities; error?: string } {
  try {
    return { identities: recordingIdentities(results) };
  } catch (e) {
    return { identities: NO_IDENTITIES, error: `Camera labels unreadable: ${errorMessage(e)}` };
  }
}

/** Validation of every camera the tab works on, keyed by camera number. */
export interface CalibrationValidation {
  valid: boolean;
  cameras: Record<number, CameraValidationResult>;
  /** Frames every camera has (min over cameras). */
  matching_count: number;
  /** First camera error, for the summary alert. */
  error?: string;
  /** Cameras named by this calibration recording's own labels (empty without labels). */
  cameraIdentities: CameraIdentities;
}

/**
 * A calibration view count and where the backend read it: `frame_total` /
 * `frame_total_source` from detect_views, restore_detections and generate_model.
 */
export interface ViewCount {
  n: number;
  /** "request", "n_views setting", "files", ".set index", ".cine header" or "inputs.mat cache". */
  source: string;
}

/**
 * Readable origin of an auto view count. null for a count the user set (request or the
 * n_views setting), which is not "auto".
 */
const VIEW_COUNT_SOURCE_TEXT: Record<string, string | null> = {
  request: null,
  'n_views setting': null,
  files: 'files found',
  '.set index': '.set index',
  '.cine header': '.cine header',
  'inputs.mat cache': 'saved detections',
};

/**
 * Why a calibration request was not sent: the tab's form is not all saved to the files the route
 * reads (the source list in config.yaml, the source's settings.yaml).
 */
export const SETTINGS_NOT_SAVED = "the settings on this tab are not all saved to the source's files, which this "
  + 'request reads, so it was not sent (a save failed, or is held while the source path is edited). '
  + 'Change the setting again, or reload the page, to save it.';

/**
 * Why cameras' auto-counted views cannot be paired by index, null when every count matches the
 * first camera's. The backend's sentence for the same refusal (`_pair_frame_total`), word for
 * word: the first camera against the first camera whose count differs.
 */
export function viewCountMismatch(cameras: readonly number[], counts: readonly number[]): string | null {
  const i = counts.findIndex((n) => n !== counts[0]);
  if (i < 0) return null;
  return `Camera ${cameras[0]} has ${counts[0]} views, camera ${cameras[i]} has ${counts[i]}. `
    + 'Calibration pairs views by index, so the counts must match.';
}

/**
 * Helper text under a blank n_views field: "auto: N (from <source>)", or null when there is
 * nothing auto to report. A source this table does not know is shown verbatim, not hidden.
 */
export function autoViewCountText(count: ViewCount | null): string | null {
  if (!count) return null;
  const text = count.source in VIEW_COUNT_SOURCE_TEXT ? VIEW_COUNT_SOURCE_TEXT[count.source] : count.source;
  return text == null ? null : `auto: ${count.n} (from ${text})`;
}

/** Per-camera, per-frame detections as the viewers draw them (dots, fiducials, what labelled each view). */
export type DetectionsByCamera = Record<number, Record<number, ViewOverlay>>;

/**
 * The per-source settings sidecar (`GET /calibration/settings`). The backend's schema refuses a
 * file missing any of these, so every key is present in a reply; they are optional here only
 * because a refused save's put-back hands a tab one section at a time. Each tab reads its own
 * blocks under `methods`.
 */
export interface SidecarSettings {
  image?: {
    image_format?: string | null;
    image_type?: string | null;
    n_views?: number | null;
    depths_mm?: number[] | null;
    zero_based_indexing?: boolean;
    use_camera_subfolders?: boolean;
    camera_subfolders?: string[];
  };
  rig?: {
    camera?: number;
    camera_pair?: [number, number];
    datum_frame?: number;
    interpolator?: string;
    piv_type?: string;
  };
  fit?: {
    fix_k2?: boolean;
    distortion_model?: string;
  };
  /** The board block (`BoardBlock`), null until one is chosen; read with `readBoardBlock`. */
  board?: unknown;
  methods?: Record<string, Record<string, unknown> | undefined>;
}

/** The sidecar's `fit.distortion_model` choices: the lens terms a pinhole fits. */
export const DISTORTION_MODELS = ['full', 'simple', 'none'] as const;
export type DistortionModel = (typeof DISTORTION_MODELS)[number];

/**
 * A tab's camera models (`methods.planar.model_type`, `methods.stereo.model_type`). The polynomial
 * of a stepped or moved board is saved as `straight_lines`, that of one flat view as `polynomial`.
 */
export const CAMERA_MODEL_TYPES = ['polynomial', 'pinhole'] as const;
export type CameraModelType = (typeof CAMERA_MODEL_TYPES)[number];

/** The model types a saved model may stamp for each choice. */
export const STAMPED_MODEL_TYPES: Record<CameraModelType, readonly string[]> = {
  polynomial: ['polynomial', 'straight_lines'],
  pinhole: ['pinhole'],
};

/** The sidecar's `rig.piv_type` choices: which vectors the calibration is applied to. */
export const PIV_TYPES = ['instantaneous', 'ensemble'] as const;
export type PivType = (typeof PIV_TYPES)[number];

/** The sidecar's `rig.interpolator` choices for a stereo rig's image remap. */
export const INTERPOLATORS = ['linear', 'cubic', 'lanczos'] as const;
export type Interpolator = (typeof INTERPOLATORS)[number];

/** Raw `/calibration/model` or generate response; each tab maps it to its card shape. */
export type ModelData = Record<string, any>;
