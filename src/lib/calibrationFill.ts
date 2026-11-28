/**
 * The rules of a calibration tab's silent fill. Pure module.
 *
 * When the user picks a calibration images path, or types one and leaves the box, the
 * tab asks the backend what image settings the path implies
 * (`POST /backend/source_picker/detect` with `calibration: true`) and writes the source
 * path and the image settings through the tab's one suggestion writer
 * (`applyCalibrationSuggestion`), with a one-line summary. Errors show as on Setup.
 *
 * The cameras are Setup's, not calibration's: the fill never writes `camera_count` or
 * `camera_numbers`. A detected camera count that differs from Setup's is offered as the
 * one-click suggestion the diagnosis already uses for it ("(also changes Setup)").
 *
 * There is no Undo: the fill writes only fields shown on the same tab, in the settings
 * file of the folder just picked.
 */

import type { MergedSuggestion, SuggestionApply } from './sourceDiagnosis';
import { calibrationWrites, parseApply } from './sourceDiagnosis';
import {
  CommitKind, LineHandle, NoticeView, SharedNotice, fillSummary, noneReason, outcomeOf, sharedNoticeView,
  shouldDetect,
} from './sourceFill';
import { saveErrorText } from './api';
import { settingsFilePointer } from './settingsFileRefusal';
import { PartialCalibrationWrite } from './calibrationApply';
import type { SourceDetection } from './sourcePicker';
import { sanitizePath } from './sourcePath';

/** The detected keys that belong to Setup's camera selection. */
const SETUP_CAMERA_KEYS = ['camera_count', 'camera_numbers'] as const;

/** The detected keys a camera-count change carries, so the folders land after the count. */
const CAMERA_CHANGE_KEYS = [...SETUP_CAMERA_KEYS, 'use_camera_subfolders', 'camera_subfolders'] as const;

/** Appended to a fix that also edits Setup, as the backend's diagnosis labels it. */
const ALSO_CHANGES_SETUP = ' (also changes Setup)';

/**
 * Split a detection into the fill (calibration's own keys) and the camera change, which is
 * only offered. The camera change is null when the detection names no camera count or the
 * count equals Setup's; the cameras Setup processes are the user's selection either way.
 */
export function splitCameras(
  apply: SuggestionApply,
  setupCameraCount: number,
): { fill: SuggestionApply; cameras: SuggestionApply | null } {
  const fill: SuggestionApply = { ...apply };
  for (const key of SETUP_CAMERA_KEYS) delete fill[key];
  if (apply.camera_count === undefined || apply.camera_count === setupCameraCount) {
    return { fill, cameras: null };
  }
  const cameras: Record<string, unknown> = {};
  for (const key of CAMERA_CHANGE_KEYS) {
    if (apply[key] !== undefined) cameras[key] = apply[key];
  }
  return { fill, cameras: parseApply(cameras) };
}

const cameraText = (n: number): string => `${n} ${n === 1 ? 'camera' : 'cameras'}`;

/** The one-click suggestion for a camera change held back from the fill. */
export function cameraSuggestion(cameras: SuggestionApply, setupCameraCount: number): MergedSuggestion {
  if (cameras.camera_count === undefined) {
    throw new Error('A camera change must name a camera count');
  }
  return {
    id: 'detected_camera_count',
    message: `These calibration images have ${cameraText(cameras.camera_count)}; Setup has ${setupCameraCount}.`,
    label: `Set camera count to ${cameras.camera_count}${ALSO_CHANGES_SETUP}`,
    apply: cameras,
    labels: [],
    partial: false,
  };
}

/**
 * The line under a calibration path box, for the path it was made for. `filled` keeps the
 * summary and the camera suggestion, null once applied or when there is none.
 */
export type CalibrationNotice = { path: string } & (
  | SharedNotice
  | { kind: 'filled'; summary: string; cameras: MergedSuggestion | null }
);

/** What a calibration path box shows: the line, and the camera suggestion beside a fill. */
export interface CalibrationLineView {
  view: NoticeView & { undo: false };
  cameras: MergedSuggestion | null;
}

/** What the box holding `boxText` shows for `notice`; a line made for another path shows nothing. */
export function calibrationNoticeView(notice: CalibrationNotice, boxText: string): CalibrationLineView | null {
  if (sanitizePath(boxText) !== notice.path) return null;
  if (notice.kind === 'filled') {
    return { view: { tone: 'info', text: notice.summary, undo: false, recordings: [] }, cameras: notice.cameras };
  }
  return { view: sharedNoticeView(notice), cameras: null };
}

/** How the calibration path save ended. */
export type CalibrationPathSave = { ok: true } | { ok: false; error: string };

/** The calls one calibration commit makes, passed in so the flow is the same in the tab and in a test. */
export interface CalibrationCommitDeps {
  /** The tab source's path as saved before this commit. */
  savedPath: string | undefined;
  /** Save `path` into `calibration_sources`. Detection waits for it, so the path save never overwrites the fill. */
  savePaths: (path: string) => Promise<CalibrationPathSave>;
  detect: (path: string) => Promise<SourceDetection>;
  /** Setup's `paths.camera_count` as saved now. */
  setupCameraCount: () => Promise<number>;
  /** Write the fill (calibration's own keys) through the tab's suggestion writer. */
  writeFill: (apply: SuggestionApply) => Promise<void>;
  /**
   * Start the line of source `configIndex`, called only when the commit detects. `current`
   * turns false once a newer commit on the tab took over, and nothing more is written then.
   */
  start: (configIndex: number) => LineHandle<CalibrationNotice>;
}

/** `skipped`: nothing was detected (the path is unchanged or empty). `filled`: the fill was saved. */
export type CalibrationCommitResult = 'skipped' | 'filled' | 'not_filled';

/**
 * One committed calibration path: when it changed, save it, detect it and write the fill,
 * list recordings, or say why nothing is filled. `detectPath` is what detection reads (a
 * picked run's first file, `pickedPath`). Every failure is shown as the line, and a failed
 * save never shows a summary. Never rejects.
 */
export async function runCalibrationCommit(
  kind: CommitKind,
  rawPath: string,
  detectPath: string,
  configIndex: number,
  deps: CalibrationCommitDeps,
): Promise<CalibrationCommitResult> {
  const path = sanitizePath(rawPath);
  const target = sanitizePath(detectPath);
  if (!shouldDetect(kind, path, deps.savedPath)) return 'skipped';
  const { show, current } = deps.start(configIndex);
  const fail = (message: string): CalibrationCommitResult => {
    show({ kind: 'error', path, message });
    return 'not_filled';
  };

  show({ kind: 'detecting', path });
  const saved = await deps.savePaths(path);
  if (!saved.ok) return fail(`The calibration path was not saved, so its image settings were not detected: ${saved.error}`);
  if (!current()) return 'not_filled';

  let detection: SourceDetection;
  try {
    detection = await deps.detect(target);
  } catch (e) {
    return fail(`Could not detect the image settings of ${target}: ${saveErrorText(e)}`);
  }
  if (!current()) return 'not_filled';

  let summary: string;
  let apply: SuggestionApply;
  try {
    // A calibration tab has one source per box, so its detection always has the fill role.
    const outcome = outcomeOf(detection, 'fill');
    if (outcome === 'none') {
      show({ kind: 'none', path, reason: noneReason(detection) });
      return 'not_filled';
    }
    if (outcome === 'choose') {
      show({ kind: 'choose', path, recordings: detection.recordings });
      return 'not_filled';
    }
    summary = fillSummary(detection);
    apply = parseApply(detection.apply);
  } catch (e) {
    return fail(`Could not read the detected image settings of ${target}: ${saveErrorText(e)}`);
  }

  let setupCount: number;
  try {
    setupCount = await deps.setupCameraCount();
  } catch (e) {
    return fail(`The detected settings were not written: Setup's camera count could not be read: ${saveErrorText(e)}`);
  }
  if (!current()) return 'not_filled';

  let split: ReturnType<typeof splitCameras>;
  try {
    split = splitCameras(apply, setupCount);
    calibrationWrites(split.fill);
  } catch (e) {
    return fail(`Could not read the detected image settings of ${target}: ${saveErrorText(e)}`);
  }

  try {
    await deps.writeFill(split.fill);
  } catch (e) {
    return fail(e instanceof PartialCalibrationWrite
      ? `The detected settings were saved only in part. ${e.message}`
      : `The detected settings were not saved: ${settingsFilePointer(e) ?? saveErrorText(e)}`);
  }
  show({
    kind: 'filled',
    path: sanitizePath(detection.source_path),
    summary,
    cameras: split.cameras && cameraSuggestion(split.cameras, setupCount),
  });
  return 'filled';
}
