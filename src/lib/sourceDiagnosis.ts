/**
 * Source-diagnosis response types, guards and apply→store mapping.
 * Pure module. The apply vocabulary mirrors the backend's
 * `APPLY_FIELDS` (`source_diagnosis.py`).
 */

import { PIVRAW_IMAGE_FORMAT } from './imagePatterns';
import { sanitizePath, withSourceAt } from './sourcePath';

export const APPLY_FIELDS = [
  'source_path',
  'image_type',
  'image_format',
  'start_index',
  'use_camera_subfolders',
  'camera_subfolders',
  'camera_count',
  'camera_numbers',
  'pairing_preset',
] as const;

export interface SuggestionApply {
  source_path?: string;
  image_type?: string;
  image_format?: string[];
  start_index?: number;
  use_camera_subfolders?: boolean;
  camera_subfolders?: string[];
  camera_count?: number;
  camera_numbers?: number[];
  pairing_preset?: string;
}

export interface Suggestion {
  id: string;
  message: string;
  apply: SuggestionApply;
  label: string;
}

/** A/B frame of a double-frame camera, or "" for a single-frame camera's one stream. */
export type StreamRole = 'A' | 'B' | '';

/**
 * One stream of a LaVision `.set` recording (backend `StreamInfo`). `width`/`height`
 * are the output size, null when a transformer PIVTOOLs does not know leaves it
 * unknown. `label`, `camera_id`, `model` and `role` come from the recording's own
 * camera labels: all four are null when it has none, all four are set otherwise.
 */
export interface StreamInfo {
  index: number;
  prefix: string;
  width: number | null;
  height: number | null;
  decoder: string;
  camera: number | null;
  label: string | null;
  camera_id: string | null;
  model: string | null;
  role: StreamRole | null;
}

export interface Diagnosis {
  found: string | null;
  suggestions: Suggestion[];
  streams: StreamInfo[] | null;
  /** What should look like a warning, not a fact (e.g. DaVis's SetIsSuspicious flag). */
  warnings: string[];
}

export interface DiagnosisEntry extends Diagnosis {
  /** Names the offerer, e.g. "Camera 2" or "Source 2, camera 1". */
  label: string;
}

export interface MergedSuggestion extends Suggestion {
  labels: string[];
  /** True when some entries did not offer this suggestion. */
  partial: boolean;
}

// Preset → stride mapping
export const PRESET_STRIDES: Record<string, { fs: number; ps: number }> = {
  ab_format:     { fs: 0, ps: 1 },
  pre_paired:    { fs: 0, ps: 1 },
  time_resolved: { fs: 1, ps: 1 },
  skip_frames:   { fs: 1, ps: 2 },
};

const isString = (v: unknown): v is string => typeof v === 'string';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isArrayOf = <T>(v: unknown, guard: (x: unknown) => x is T): v is T[] =>
  Array.isArray(v) && v.every(guard);

const APPLY_TYPE_GUARDS: Record<(typeof APPLY_FIELDS)[number], (v: unknown) => boolean> = {
  source_path: isString,
  image_type: isString,
  image_format: (v) => isArrayOf(v, isString),
  start_index: isInt,
  use_camera_subfolders: isBool,
  camera_subfolders: (v) => isArrayOf(v, isString),
  camera_count: isInt,
  camera_numbers: (v) => isArrayOf(v, isInt),
  pairing_preset: isString,
};

/** Validate one `apply` object against the closed vocabulary. Throws on any violation. */
export function parseApply(raw: unknown): SuggestionApply {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Suggestion apply must be an object');
  }
  const obj = raw as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    if (!(APPLY_FIELDS as readonly string[]).includes(key)) {
      throw new Error(`Unknown suggestion field "${key}"`);
    }
    if (key === 'image_format' && !Array.isArray(value)) {
      throw new Error('Suggestion field "image_format" must be a list');
    }
    if (!APPLY_TYPE_GUARDS[key as (typeof APPLY_FIELDS)[number]](value)) {
      throw new Error(`Suggestion field "${key}" has the wrong type`);
    }
  }
  if ('camera_count' in obj && !('camera_numbers' in obj)) {
    throw new Error('Suggestion field "camera_count" must come with "camera_numbers"');
  }
  // The backend refuses a .pivraw config with any other pattern, so applying one would only be refused.
  if (obj.image_type === 'pivraw' && 'image_format' in obj
      && JSON.stringify(obj.image_format) !== JSON.stringify([PIVRAW_IMAGE_FORMAT])) {
    throw new Error(
      `Suggestion sets the .pivraw type with pattern ${JSON.stringify(obj.image_format)}; `
      + `an acquisition run is always read as ["${PIVRAW_IMAGE_FORMAT}"]`,
    );
  }
  return { ...obj } as SuggestionApply;
}

const STREAM_FIELDS = [
  'index', 'prefix', 'width', 'height', 'decoder', 'camera', 'label', 'camera_id', 'model', 'role',
];
const IDENTITY_FIELDS = ['label', 'camera_id', 'model', 'role'] as const;
const STREAM_ROLES: readonly string[] = ['A', 'B', ''];
const isIntOrNull = (v: unknown): v is number | null => v === null || isInt(v);

/** Validate one stream. Every field is required: a backend without one is older than this GUI. */
export function parseStream(raw: unknown): StreamInfo {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Stream must be an object');
  }
  const s = raw as Record<string, unknown>;
  for (const key of Object.keys(s)) {
    if (!STREAM_FIELDS.includes(key)) throw new Error(`Unknown stream field "${key}"`);
  }
  const missing = STREAM_FIELDS.filter((k) => !(k in s));
  if (missing.length > 0) {
    throw new Error(`Stream has no ${missing.map((k) => `"${k}"`).join(', ')}; the backend is older than this GUI`);
  }
  if (
    !isInt(s.index) || !isString(s.prefix) || !isIntOrNull(s.width) || !isIntOrNull(s.height) ||
    !isString(s.decoder) || !isIntOrNull(s.camera)
  ) {
    throw new Error(
      'Stream needs int "index", int-or-null "width"/"height"/"camera" and string "prefix"/"decoder"',
    );
  }
  if ((s.width === null) !== (s.height === null)) {
    throw new Error(`Stream ${s.index}: "width" and "height" must both be known or both null`);
  }
  const unlabelled = IDENTITY_FIELDS.every((k) => s[k] === null);
  const labelled = isString(s.label) && isString(s.camera_id) && isString(s.model) &&
    isString(s.role) && STREAM_ROLES.includes(s.role);
  if (!unlabelled && !labelled) {
    throw new Error(
      `Stream ${s.index}: "label", "camera_id", "model" and "role" must all be null, or all set ` +
      '(role "A", "B" or "")',
    );
  }
  return s as unknown as StreamInfo;
}

function parseSuggestion(raw: unknown): Suggestion {
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Suggestion must be an object');
  }
  const s = raw as Record<string, unknown>;
  if (!isString(s.id) || !isString(s.message) || !isString(s.label)) {
    throw new Error('Suggestion needs string "id", "message" and "label"');
  }
  return { id: s.id, message: s.message, label: s.label, apply: parseApply(s.apply) };
}

/** Validate a /validate response. Missing keys mean the backend is older than this GUI. */
export function parseDiagnosis(raw: unknown): Diagnosis {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (!('found' in r) || !('suggestions' in r) || !('streams' in r) || !('warnings' in r)) {
    throw new Error(
      'validate response has no "found"/"suggestions"/"streams"/"warnings"; the backend is older than this GUI',
    );
  }
  if (r.found !== null && !isString(r.found)) throw new Error('"found" must be a string or null');
  if (!Array.isArray(r.suggestions)) throw new Error('"suggestions" must be a list');
  if (r.streams !== null && !Array.isArray(r.streams)) throw new Error('"streams" must be a list or null');
  if (!isArrayOf(r.warnings, isString)) throw new Error('"warnings" must be a list of strings');
  return {
    found: r.found,
    suggestions: r.suggestions.map(parseSuggestion),
    streams: r.streams === null ? null : (r.streams as unknown[]).map(parseStream),
    warnings: r.warnings,
  };
}

/** Canonical JSON of `apply`: keys sorted, arrays kept in order. */
function applyKey(apply: SuggestionApply): string {
  const rec = apply as Record<string, unknown>;
  return JSON.stringify(Object.keys(rec).sort().map((k) => [k, rec[k]]));
}

/**
 * Merge per-entry suggestions on equal `apply`. Order is the smallest position at
 * which any entry offered the suggestion, ties broken by entry order.
 */
export function mergeSuggestions(entries: DiagnosisEntry[]): MergedSuggestion[] {
  const byKey = new Map<string, { item: MergedSuggestion; pos: number; entry: number }>();
  entries.forEach((entry, entryIdx) => {
    entry.suggestions.forEach((s, pos) => {
      const key = applyKey(s.apply);
      const hit = byKey.get(key);
      if (!hit) {
        byKey.set(key, { item: { ...s, labels: [entry.label], partial: false }, pos, entry: entryIdx });
        return;
      }
      if (!hit.item.labels.includes(entry.label)) hit.item.labels.push(entry.label);
      if (pos < hit.pos || (pos === hit.pos && entryIdx < hit.entry)) {
        hit.pos = pos;
        hit.entry = entryIdx;
      }
    });
  });
  const merged = [...byKey.values()].sort((a, b) => a.pos - b.pos || a.entry - b.entry);
  return merged.map(({ item }) => ({ ...item, partial: item.labels.length < entries.length }));
}

/** The "found" sentences: once if all non-null ones agree, else prefixed by label. */
export function foundLines(entries: DiagnosisEntry[]): string[] {
  const present = entries.filter((e): e is DiagnosisEntry & { found: string } => e.found !== null);
  if (present.length === 0) return [];
  if (present.every((e) => e.found === present[0].found)) return [present[0].found];
  return present.map((e) => `${e.label}: ${e.found}`);
}

/**
 * The warnings to show, each once. A warning only some entries carry is prefixed by
 * their labels, as `foundLines` does for differing facts.
 */
export function warningLines(entries: DiagnosisEntry[]): string[] {
  const holders = new Map<string, string[]>();
  for (const e of entries) {
    for (const w of e.warnings) {
      const labels = holders.get(w) ?? [];
      if (!labels.includes(e.label)) labels.push(e.label);
      holders.set(w, labels);
    }
  }
  return [...holders].map(([w, labels]) =>
    labels.length === entries.length ? w : `${labels.join(', ')}: ${w}`);
}

/** `W×H`, or "unknown" when a transformer PIVTOOLs does not know hides the output size. */
export function formatSize(s: StreamInfo): string {
  return s.width === null || s.height === null ? 'unknown' : `${s.width}×${s.height}`;
}

export interface ImageTypeDefaults {
  image_type: string;
  image_format: string[];
  pairing_preset: string;
  frame_stride: number;
  pair_stride: number;
  start_index: number;
}

/** Image types whose images are frames inside a container file, not one file each. */
export const CONTAINER_FRAME_TYPES: ReadonlySet<string> = new Set(['cine', 'pivraw']);

/** The Setup Image Type dropdown rule. The only image-type→preset rule in the GUI. */
export function imageTypeDefaults(imageType: string, currentStartIndex: number): ImageTypeDefaults {
  switch (imageType) {
    case 'cine':
      return {
        image_type: imageType, image_format: ['Camera%d.cine'], pairing_preset: 'time_resolved',
        frame_stride: 1, pair_stride: 1, start_index: 1,
      };
    case 'pivraw':
      // A run of the acquisition app: one Camera<k>.pivraw per camera, paired by trigger
      // from file entry 1. A double-frame run (A, B per trigger) pairs with strides 1, 2,
      // the only pairing the reader accepts for it; a time-resolved run takes time_resolved.
      return {
        image_type: imageType, image_format: [PIVRAW_IMAGE_FORMAT], pairing_preset: 'skip_frames',
        frame_stride: 1, pair_stride: 2, start_index: 1,
      };
    case 'lavision_set':
      // A .set numbers its entries from 1, and the backend refuses start_index 0 for it,
      // so a 0 left over from a file-based setup is not carried over.
      return {
        image_type: imageType, image_format: ['data.set'], pairing_preset: 'pre_paired',
        frame_stride: 0, pair_stride: 1, start_index: 1,
      };
    case 'lavision_im7':
      return {
        image_type: imageType, image_format: ['B%05d.im7'], pairing_preset: 'pre_paired',
        frame_stride: 0, pair_stride: 1, start_index: currentStartIndex,
      };
    case 'standard':
      return {
        image_type: imageType, image_format: ['B%05d_A.tif', 'B%05d_B.tif'], pairing_preset: 'ab_format',
        frame_stride: 0, pair_stride: 1, start_index: currentStartIndex,
      };
    default:
      throw new Error(`Unknown image_type "${imageType}"`);
  }
}

export interface SetupConfigView {
  paths: { source_paths: string[] };
  images: { start_index: number };
}

export interface SetupPayload {
  paths?: Record<string, unknown>;
  images?: Record<string, unknown>;
}

/**
 * Every key {@link buildSetupPayload} may write, by section. Its patches are typed by this list,
 * so writing a key it lacks fails the type check; the silent fill's keys are read from it.
 */
export const SETUP_PAYLOAD_KEYS = {
  paths: ['source_paths', 'camera_subfolders', 'camera_count', 'camera_numbers'],
  images: [
    'image_type', 'image_format', 'start_index', 'use_camera_subfolders',
    'pairing_preset', 'frame_stride', 'pair_stride',
  ],
} as const;

/** A `paths` key a Setup apply writes. */
export type SetupPathsKey = (typeof SETUP_PAYLOAD_KEYS.paths)[number];
/** An `images` key a Setup apply writes. */
export type SetupImagesKey = (typeof SETUP_PAYLOAD_KEYS.images)[number];

/**
 * Map an apply onto the Setup store's `paths` / `images` patch. An `image_type` is
 * expanded with the Setup dropdown rule first, so every other key wins over it.
 */
export function buildSetupPayload(
  apply: SuggestionApply,
  config: SetupConfigView,
  sourcePathIdx: number,
): SetupPayload {
  parseApply(apply);
  const paths: { [K in SetupPathsKey]?: unknown } = {};
  const images: { [K in SetupImagesKey]?: unknown } = {};

  if (apply.image_type !== undefined) {
    const defaults = imageTypeDefaults(apply.image_type, config.images.start_index);
    // Indexing `images` by every default's name fails the type check for a name it does not list.
    for (const key of Object.keys(defaults) as (keyof ImageTypeDefaults)[]) images[key] = defaults[key];
  }
  if (apply.source_path !== undefined) {
    paths.source_paths = withSourceAt(config.paths.source_paths, sourcePathIdx, sanitizePath(apply.source_path));
  }
  if (apply.image_format !== undefined) images.image_format = apply.image_format;
  if (apply.start_index !== undefined) images.start_index = apply.start_index;
  if (apply.use_camera_subfolders !== undefined) images.use_camera_subfolders = apply.use_camera_subfolders;
  if (apply.camera_subfolders !== undefined) paths.camera_subfolders = apply.camera_subfolders;
  if (apply.camera_count !== undefined) paths.camera_count = apply.camera_count;
  if (apply.camera_numbers !== undefined) paths.camera_numbers = apply.camera_numbers;
  if (apply.pairing_preset !== undefined) {
    const strides = PRESET_STRIDES[apply.pairing_preset];
    if (!strides) throw new Error(`Unknown pairing_preset "${apply.pairing_preset}"`);
    images.pairing_preset = apply.pairing_preset;
    images.frame_stride = strides.fs;
    images.pair_stride = strides.ps;
  }

  const payload: SetupPayload = {};
  if (Object.keys(paths).length > 0) payload.paths = paths;
  if (Object.keys(images).length > 0) payload.images = images;
  return payload;
}

export interface CalibrationWrites {
  configPaths?: { camera_count?: number; camera_numbers: number[] };
  sourcePath?: string;
  image?: {
    image_type?: string;
    image_format?: string;
    zero_based_indexing?: boolean;
    use_camera_subfolders?: boolean;
    camera_subfolders?: string[];
  };
}

/** Map an apply onto the calibration config pointer keys and per-source sidecar fields. */
export function calibrationWrites(apply: SuggestionApply): CalibrationWrites {
  parseApply(apply);
  const out: CalibrationWrites = {};
  const image: NonNullable<CalibrationWrites['image']> = {};

  if (apply.camera_numbers !== undefined) {
    out.configPaths = { camera_numbers: apply.camera_numbers };
    if (apply.camera_count !== undefined) out.configPaths.camera_count = apply.camera_count;
  }
  if (apply.source_path !== undefined) out.sourcePath = sanitizePath(apply.source_path);
  if (apply.image_type !== undefined) image.image_type = apply.image_type;
  if (apply.use_camera_subfolders !== undefined) image.use_camera_subfolders = apply.use_camera_subfolders;
  if (apply.camera_subfolders !== undefined) image.camera_subfolders = apply.camera_subfolders;
  if (apply.image_format !== undefined) {
    if (apply.image_format.length !== 1) {
      throw new Error(
        `Calibration holds one image pattern, but the suggestion has ${apply.image_format.length}`,
      );
    }
    image.image_format = apply.image_format[0];
  }
  if (apply.start_index !== undefined) {
    if (apply.start_index !== 0 && apply.start_index !== 1) {
      throw new Error(`start_index must be 0 or 1 for calibration, got ${apply.start_index}`);
    }
    image.zero_based_indexing = apply.start_index === 0;
  }
  if (apply.pairing_preset !== undefined) throw new Error('pairing_preset is a Setup-only field');

  if (Object.keys(image).length > 0) out.image = image;
  return out;
}
