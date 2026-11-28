/**
 * The rules of Setup's silent fill. Pure module.
 *
 * When the user picks a source path, or types one and leaves the box, Setup asks the
 * backend what image settings the path implies (`POST /backend/source_picker/detect`).
 * The first source's detection is written to the config, with a one-line summary and
 * an Undo. A later source's detection is only compared with the config: the settings
 * are shared by every source, so a difference is a warning and nothing is written.
 */

import { saveErrorText } from './api';
import {
  SETUP_PAYLOAD_KEYS, SetupConfigView, SetupImagesKey, SetupPathsKey, SetupPayload, SuggestionApply, buildSetupPayload, parseApply,
} from './sourceDiagnosis';
import type { RecordingRow, SourceDetection } from './sourcePicker';
import { sanitizePath, withSourceAt } from './sourcePath';

/** The source whose detection fills the image settings. */
export const FILL_SOURCE_INDEX = 0;

/**
 * The config source a Setup box saves to, or null for an empty box. The path save
 * drops empty boxes, so a box's index in `source_paths` counts only the filled boxes
 * before it.
 */
export function configIndexOf(boxes: readonly string[], boxIndex: number): number | null {
  if (!boxes[boxIndex]) return null;
  return boxes.slice(0, boxIndex).filter(Boolean).length;
}

/** `fill`: the detection is written. `compare`: it is only checked against the config. */
export type DetectionRole = 'fill' | 'compare';

export function detectionRole(configIndex: number): DetectionRole {
  return configIndex === FILL_SOURCE_INDEX ? 'fill' : 'compare';
}

/** How a path was committed: chosen (a suggestion, Enter, Browse, a listed recording) or typed and left. */
export type CommitKind = 'pick' | 'blur';

/**
 * Whether a committed path is detected. A pick always is (choosing the same recording
 * again re-detects it); a typed path only when it differs from the saved one, so
 * leaving the box unchanged never rewrites the settings.
 */
export function shouldDetect(kind: CommitKind, path: string, savedPath: string | undefined): boolean {
  if (path === '') return false;
  return kind === 'pick' || path !== savedPath;
}

/** The Setup sections a fill writes, as `update_config` takes them. */
type Section = 'paths' | 'images';
const SECTIONS: readonly Section[] = ['paths', 'images'];

/** The part of the Setup config a fill reads: every key it writes must be there to undo it. */
export type FillConfigView = SetupConfigView & {
  paths: Record<string, unknown>;
  images: Record<string, unknown>;
};

/** What a fill posts, and what its Undo posts back: the same keys, the values before the fill. */
export interface FillPlan {
  payload: SetupPayload;
  undo: SetupPayload;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * The fill of `apply` over the first source of `config`, and its Undo snapshot. The
 * snapshot is taken from `config` as it stands before the fill is written, so Undo
 * leaves the config as if the fill had never run. A key the fill writes that `config`
 * lacks cannot be restored, so the fill is refused (the loaded config is stale).
 */
export function planFill(apply: SuggestionApply, config: FillConfigView): FillPlan {
  const payload = buildSetupPayload(apply, config, FILL_SOURCE_INDEX);
  const undo: SetupPayload = {};
  for (const section of SECTIONS) {
    const written = payload[section];
    if (!written) continue;
    const before: Record<string, unknown> = {};
    for (const key of Object.keys(written)) {
      if (config[section][key] === undefined) {
        throw new Error(
          `The detected settings were not written: Undo needs ${section}.${key}, which the loaded `
          + 'config does not have. Reload the page and pick the source again.',
        );
      }
      before[key] = copy(config[section][key]);
    }
    undo[section] = before;
  }
  return { payload, undo };
}

/**
 * The values the save answered (`update_config`'s `updated`) for each key the fill
 * posted. A key missing from the answer was not saved, which is an error naming it.
 */
export function filledValues(payload: SetupPayload, updated: SetupPayload): SetupPayload {
  const filled: SetupPayload = {};
  for (const section of SECTIONS) {
    const written = payload[section];
    if (!written) continue;
    const answered = updated[section] ?? {};
    const values: Record<string, unknown> = {};
    for (const key of Object.keys(written)) {
      if (!(key in answered)) {
        throw new Error(`The save did not answer ${section}.${key}, so the detected settings may not all be saved.`);
      }
      values[key] = answered[key];
    }
    filled[section] = values;
  }
  return filled;
}

/** Whether `config` still holds every filled value: once the user edits any of them, the fill line and Undo go. */
export function fillHolds(
  filled: SetupPayload,
  config: { paths?: Record<string, unknown>; images?: Record<string, unknown> },
): boolean {
  return SECTIONS.every((section) => Object.entries(filled[section] ?? {})
    .every(([key, value]) => same(config[section]?.[key], value)));
}

/** A config key a fill writes (`images.image_type`). */
export type FillKey = `paths.${SetupPathsKey}` | `images.${SetupImagesKey}`;

/**
 * Every config key a fill can write, named `section.key`: the keys `buildSetupPayload` may
 * write (`SETUP_PAYLOAD_KEYS`, which types its patches), so a key it gains is a fill key.
 */
export const FILL_KEYS: readonly FillKey[] = [
  ...SETUP_PAYLOAD_KEYS.paths.map((key) => `paths.${key}` as const),
  ...SETUP_PAYLOAD_KEYS.images.map((key) => `images.${key}` as const),
];

const isFillKey = (key: string): key is FillKey => (FILL_KEYS as readonly string[]).includes(key);

/**
 * The filled keys whose value `config` still holds. Setup tints these settings as set by
 * the fill; a key the user has since changed loses its tint, the others keep theirs.
 * Throws on a filled key outside {@link FILL_KEYS}: Setup would have no setting to tint.
 */
export function heldFillKeys(
  filled: SetupPayload,
  config: { paths?: Record<string, unknown>; images?: Record<string, unknown> },
): ReadonlySet<FillKey> {
  const held = new Set<FillKey>();
  for (const section of SECTIONS) {
    const values = config[section];
    if (values === undefined) continue;
    for (const [key, value] of Object.entries(filled[section] ?? {})) {
      const name = `${section}.${key}`;
      if (!isFillKey(name)) throw new Error(`A fill wrote ${name}, which is not a setting a fill writes`);
      if (same(values[key], value)) held.add(name);
    }
  }
  return held;
}

/**
 * The values of the fill shown under the first source, or null when it shows none. The
 * values stay filled while its Undo is posted; any other line (detecting, an error) has
 * written nothing, and a later source never fills.
 */
export function shownFill(notices: ReadonlyMap<number, SourceNotice>): SetupPayload | null {
  const notice = notices.get(FILL_SOURCE_INDEX);
  return notice?.kind === 'filled' || notice?.kind === 'undoing' ? notice.filled : null;
}

/**
 * The detected settings a later source is checked against, where each sits in the
 * config, and its name in the warning. The source path differs by design, and the
 * cameras processed are the user's selection, not a fact of the files, so neither is
 * compared.
 */
const COMPARED: readonly { field: keyof SuggestionApply; section: Section; label: string }[] = [
  { field: 'image_type', section: 'images', label: 'image type' },
  { field: 'image_format', section: 'images', label: 'image pattern' },
  { field: 'start_index', section: 'images', label: 'first frame number' },
  { field: 'use_camera_subfolders', section: 'images', label: 'one .im7 folder per camera' },
  { field: 'camera_subfolders', section: 'paths', label: 'camera folders' },
  { field: 'camera_count', section: 'paths', label: 'camera count' },
  { field: 'pairing_preset', section: 'images', label: 'pairing' },
];

/** One detected setting of a later source that the config does not share. */
export interface SourceMismatch {
  field: keyof SuggestionApply;
  label: string;
  detected: unknown;
  setup: unknown;
}

/** Every compared setting a later source's detection differs from the config in. A setting it left out is not compared. */
export function sourceMismatches(
  apply: SuggestionApply,
  config: { paths?: Record<string, unknown>; images?: Record<string, unknown> },
): SourceMismatch[] {
  return COMPARED
    .filter(({ field }) => apply[field] !== undefined)
    .map(({ field, section, label }) => ({ field, label, detected: apply[field], setup: config[section]?.[field] }))
    .filter((m) => !same(m.detected, m.setup));
}

function valueText(value: unknown): string {
  if (value === undefined || value === null) return 'not set';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.length === 0 ? 'none' : value.map(String).join(', ');
  return String(value);
}

/** The warning under a later source (1-based `sourceNumber`) whose detection differs from the config. */
export function mismatchText(sourceNumber: number, mismatches: readonly SourceMismatch[]): string {
  const parts = mismatches.map((m) => `${m.label} ${valueText(m.detected)} here, ${valueText(m.setup)} in Setup`);
  return `Source ${sourceNumber} differs from the image settings, which come from source ${FILL_SOURCE_INDEX + 1}: `
    + `${parts.join('; ')}. Nothing was changed.`;
}

/** What Setup does with a detection: write it, compare it, list recordings to choose from, or nothing. */
export type DetectionOutcome = 'fill' | 'compare' | 'choose' | 'none';

/**
 * The outcome of `detection` for a source of `role`. An `applied` detection must carry
 * its summary line (the fill is never silent), so one without it is an error.
 */
export function outcomeOf(detection: SourceDetection, role: DetectionRole): DetectionOutcome {
  switch (detection.status) {
    case 'applied':
      fillSummary(detection);
      return role;
    case 'choose':
    case 'none':
      return detection.status;
    default:
      throw new Error(`The detection answered an unknown status "${String(detection.status)}".`);
  }
}

/** Why a `none` detection fills nothing; one without a reason is an error, so the line always says why. */
export function noneReason(detection: SourceDetection): string {
  if (!detection.reason) {
    throw new Error(`The detection of ${detection.source_path} found nothing to fill but gave no reason.`);
  }
  return detection.reason;
}

/** The summary line of an `applied` detection; one without it is an error, so a fill is never silent. */
export function fillSummary(detection: SourceDetection): string {
  const text = detection.summary?.text;
  if (!text) throw new Error(`The detection of ${detection.source_path} has settings but no summary line.`);
  return text;
}

/** Where a line belongs: the config source and the path it was made for. */
export interface NoticeTarget {
  configIndex: number;
  path: string;
}

/** A shown fill: its summary, the values the save answered, and the Undo snapshot. */
interface FillLine {
  kind: 'filled' | 'undoing';
  summary: string;
  filled: SetupPayload;
  undo: SetupPayload;
}

/**
 * The lines Setup and the calibration tabs both show: detecting, the recordings to pick
 * from, nothing to fill (with the detection's reason), and an error.
 */
export type SharedNotice =
  | { kind: 'detecting' }
  | { kind: 'choose'; recordings: RecordingRow[] }
  | { kind: 'none'; reason: string }
  | { kind: 'error'; message: string };

/**
 * The line under a source box. `filled` keeps the values the save answered and the
 * Undo snapshot; `undoing` is the same while Undo is posted; `compared` keeps a later
 * source's detection, checked against the live config each time it shows.
 */
export type SourceNotice = NoticeTarget & (
  | SharedNotice
  | FillLine
  | { kind: 'compared'; apply: SuggestionApply }
);

export interface NoticeView {
  tone: 'info' | 'warning' | 'error';
  text: string;
  /** Offer Undo. */
  undo: boolean;
  /** The recordings to choose from, else empty. */
  recordings: RecordingRow[];
}

/** What a line Setup and the calibration tabs share shows; it never offers Undo. */
export function sharedNoticeView(notice: SharedNotice): NoticeView & { undo: false } {
  const line = (tone: NoticeView['tone'], text: string, recordings: RecordingRow[] = []) =>
    ({ tone, text, undo: false as const, recordings });
  switch (notice.kind) {
    case 'detecting':
      return line('info', 'Detecting the image settings…');
    case 'choose':
      return line('info', `${notice.recordings.length} recordings here. Pick one:`, notice.recordings);
    case 'none':
      return line('warning', `The image settings were not changed: ${notice.reason}`);
    case 'error':
      return line('error', notice.message);
  }
}

/**
 * What box `boxIndex` shows for `notice`, or nothing. A line made for another source
 * or another path is stale and not shown; a fill the user has since edited, or a later
 * source that now agrees with the config, shows nothing either.
 */
export function noticeView(
  notice: SourceNotice,
  boxes: readonly string[],
  boxIndex: number,
  config: { paths?: Record<string, unknown>; images?: Record<string, unknown> },
): NoticeView | null {
  if (configIndexOf(boxes, boxIndex) !== notice.configIndex) return null;
  if (sanitizePath(boxes[boxIndex]) !== notice.path) return null;
  const line = (tone: NoticeView['tone'], text: string, undo = false): NoticeView =>
    ({ tone, text, undo, recordings: [] });
  switch (notice.kind) {
    case 'filled':
      return fillHolds(notice.filled, config) ? line('info', notice.summary, true) : null;
    case 'undoing':
      return line('info', `Undoing: ${notice.summary}`);
    case 'compared': {
      const mismatches = sourceMismatches(notice.apply, config);
      return mismatches.length === 0 ? null : line('warning', mismatchText(notice.configIndex + 1, mismatches));
    }
    default:
      return sharedNoticeView(notice);
  }
}

/** The Setup config the flows read: the fill's sections, and whatever else the page holds. */
export type SetupConfig = FillConfigView & Record<string, unknown>;

/** How the source-path save ended: the config as it left it, or what the save said. */
export type PathSave = { ok: true; config: SetupConfig } | { ok: false; error: string };

/** The calls one commit makes, passed in so the flow is the same in the page and in a test. */
export interface CommitDeps {
  /** `source_paths` as saved before this commit. */
  savedPaths: readonly string[] | undefined;
  /**
   * Save the source boxes `boxes` (empty boxes are dropped) and show them. Detection waits
   * for it, so the path save never overwrites the fill.
   */
  savePaths: (boxes: readonly string[]) => Promise<PathSave>;
  detect: (path: string) => Promise<SourceDetection>;
  /** Write a fill over `config` and resolve to the save's `updated` sections. */
  writeFill: (apply: SuggestionApply, config: SetupConfig) => Promise<SetupPayload>;
  /**
   * Start the line of config source `configIndex`, called only when the commit detects
   * (so an unchanged commit leaves an in-flight line alone). `show` sets the line (null
   * clears it); `current` turns false once a newer commit on the source took over, and
   * nothing more is written then.
   */
  start: (configIndex: number) => LineHandle;
}

/** The line of one commit or Undo, showing notices of type `N`. */
export interface LineHandle<N = SourceNotice> {
  show: (notice: N | null) => void;
  current: () => boolean;
}

/**
 * One committed source box: save the paths, then, when the path changed, detect it and
 * fill (first source), compare (later sources), list recordings, or say why nothing is
 * filled. `boxes` holds the committed path at `boxIndex`; `detectPath` is what detection
 * reads (a picked run's first file, `pickedPath`). A later source whose detection names
 * another path (a data folder's recording) is saved as that path; the first source's is
 * written by the fill. Every failure is shown as the line, and a failed save never shows a
 * summary or an Undo.
 */
export async function runCommit(
  kind: CommitKind,
  boxes: readonly string[],
  boxIndex: number,
  detectPath: string,
  deps: CommitDeps,
): Promise<void> {
  const path = sanitizePath(boxes[boxIndex] ?? '');
  const configIndex = configIndexOf(boxes, boxIndex);
  if (configIndex === null || !shouldDetect(kind, path, deps.savedPaths?.[configIndex])) {
    await deps.savePaths(boxes);
    return;
  }
  const { show, current } = deps.start(configIndex);
  const fail = (message: string) => show({ kind: 'error', configIndex, path, message });

  show({ kind: 'detecting', configIndex, path });
  const saved = await deps.savePaths(boxes);
  if (!saved.ok) {
    fail(`The source path was not saved, so its image settings were not detected: ${saved.error}`);
    return;
  }

  const target = sanitizePath(detectPath);
  let detection: SourceDetection;
  try {
    detection = await deps.detect(target);
  } catch (e) {
    fail(`Could not detect the image settings of ${target}: ${saveErrorText(e)}`);
    return;
  }
  if (!current()) return;

  let summary: string;
  try {
    switch (outcomeOf(detection, detectionRole(configIndex))) {
      case 'none':
        show({ kind: 'none', configIndex, path, reason: noneReason(detection) });
        return;
      case 'choose':
        show({ kind: 'choose', configIndex, path, recordings: detection.recordings });
        return;
      case 'compare': {
        const apply = parseApply(detection.apply);
        const detected = sanitizePath(detection.source_path);
        if (detected !== path) {
          const resaved = await deps.savePaths(withSourceAt(boxes, boxIndex, detected));
          if (!current()) return;
          if (!resaved.ok) {
            fail(`The source detected here is ${detected}, but it was not saved in place of ${path}: ${resaved.error}`);
            return;
          }
        }
        show({ kind: 'compared', configIndex, path: detected, apply });
        return;
      }
      case 'fill':
        summary = fillSummary(detection);
        break;
    }
  } catch (e) {
    fail(`Could not read the detected image settings of ${target}: ${saveErrorText(e)}`);
    return;
  }

  try {
    const apply = parseApply(detection.apply);
    const plan = planFill(apply, saved.config);
    const updated = await deps.writeFill(apply, saved.config);
    show({
      kind: 'filled',
      configIndex,
      path: sanitizePath(detection.source_path),
      summary,
      filled: filledValues(plan.payload, updated),
      undo: plan.undo,
    });
  } catch (e) {
    fail(`The detected settings were not saved: ${saveErrorText(e)}`);
  }
}

/** The calls Undo makes, and its line (`current` false once a newer commit on the source took over). */
export interface UndoDeps extends LineHandle {
  /** Post the snapshot to the config and merge the answer into the page. */
  post: (snapshot: SetupPayload) => Promise<unknown>;
}

/**
 * Undo the fill shown under config source `target.configIndex`, whose box holds
 * `target.path`: post its snapshot, then clear the line, or show why it failed (no Undo
 * offered then). `notice` is the line the source shows now; when it is not a fill (a newer
 * commit replaced it before the click), nothing is posted and the line says so. Never rejects.
 */
export async function runUndo(
  notice: SourceNotice | undefined,
  target: NoticeTarget,
  deps: UndoDeps,
): Promise<void> {
  if (notice?.kind !== 'filled') {
    deps.show({
      kind: 'error',
      ...target,
      message: 'Nothing was undone: the fill Undo was offered for is no longer shown under this source.',
    });
    return;
  }
  deps.show({ ...notice, kind: 'undoing' });
  try {
    await deps.post(notice.undo);
    if (deps.current()) deps.show(null);
  } catch (e) {
    if (deps.current()) {
      deps.show({
        kind: 'error',
        configIndex: notice.configIndex,
        path: notice.path,
        message: `Undo failed, the detected settings are still saved: ${saveErrorText(e)}`,
      });
    }
  }
}
