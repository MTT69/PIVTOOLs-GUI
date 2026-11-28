/**
 * The one writer of a calibration suggestion or silent fill: Setup's cameras, the
 * calibration source path and the source's image settings, in that order.
 */

import { postJson, saveErrorText } from './api';
import { fetchConfigDocument } from './configBody';
import { settingsFilePointer } from './settingsFileRefusal';
import { SuggestionApply, calibrationWrites } from './sourceDiagnosis';
import { withSourceAt } from './sourcePath';

/** Where a calibration suggestion is written, and how the tab rehydrates afterwards. */
export interface CalibrationApplyTarget {
  sourcePathIdx: number;
  calibrationSources: string[];
  refetchConfig: () => Promise<void>;
  /** Land the tab's own pending saves before the suggestion writes (awaited, never dropped). */
  beforeWrite: () => Promise<void>;
  /** Rehydrate the tab from the server with `sources`, then re-validate. */
  reload: (sources: string[]) => Promise<void>;
  /** Report a failed write to the refused-settings panel above the tabs (`useNoteSettingsAnswer`). */
  noteSettingsAnswer: (sourcePathIdx: number, e: unknown) => void;
}

/** The writes of one suggestion, as the failure line names them. */
const WRITE_NAMES = {
  configPaths: "Setup's camera count and cameras",
  sourcePath: 'the calibration source path',
  image: 'the image settings (settings.yaml)',
} as const;

type WriteName = (typeof WRITE_NAMES)[keyof typeof WRITE_NAMES];

/** A suggestion's writes that stopped after at least one landed: what was saved, what was not, and why. */
export class PartialCalibrationWrite extends Error {
  constructor(
    readonly saved: readonly WriteName[],
    readonly unsaved: readonly WriteName[],
    readonly reason: unknown,
  ) {
    super(`Saved: ${saved.join(', ')}. Not saved: ${unsaved.join(', ')}: ${settingsFilePointer(reason) ?? saveErrorText(reason)}`);
    this.name = 'PartialCalibrationWrite';
  }
}

/**
 * Write one suggestion. Config goes first: the sidecar save prunes `camera_subfolders` to the
 * configured camera count, so a camera-count change must land before the subfolders do. A
 * write failing after an earlier one landed throws `PartialCalibrationWrite`, naming both.
 */
export async function applyCalibrationSuggestion(
  apply: SuggestionApply,
  target: CalibrationApplyTarget,
): Promise<void> {
  const w = calibrationWrites(apply);
  await target.beforeWrite();
  // `sources` is always the list the server holds; once any write landed, a failure still
  // rehydrates, so a later sources save cannot post a stale list over the server's.
  let sources = target.calibrationSources;
  const planned: WriteName[] = [
    ...(w.configPaths ? [WRITE_NAMES.configPaths] : []),
    ...(w.sourcePath !== undefined ? [WRITE_NAMES.sourcePath] : []),
    ...(w.image ? [WRITE_NAMES.image] : []),
  ];
  const saved: WriteName[] = [];
  try {
    if (w.configPaths) {
      await postJson('/backend/update_config', { paths: w.configPaths });
      saved.push(WRITE_NAMES.configPaths);
      await target.refetchConfig();
    }
    if (w.sourcePath !== undefined) {
      const next = withSourceAt(sources, target.sourcePathIdx, w.sourcePath);
      await postJson('/backend/update_config', { calibration: { calibration_sources: next } });
      sources = next;
      saved.push(WRITE_NAMES.sourcePath);
    }
    if (w.image) {
      await postJson('/backend/calibration/settings', { source_path_idx: target.sourcePathIdx, settings: { image: w.image } });
      saved.push(WRITE_NAMES.image);
    }
  } catch (e) {
    // A refused settings.yaml goes to the panel; the failure line points there.
    target.noteSettingsAnswer(target.sourcePathIdx, e);
    if (saved.length === 0) throw e;
    await target.reload(sources);
    throw new PartialCalibrationWrite(saved, planned.filter((name) => !saved.includes(name)), e);
  }
  await target.reload(sources);
}

/**
 * Setup's camera count as saved, read when a calibration fill decides whether the detected
 * cameras differ from Setup's. Read from the backend, not the page: the page's copy is only
 * as fresh as its last refetch.
 */
export async function fetchSetupCameraCount(): Promise<number> {
  const paths = (await fetchConfigDocument()).paths as Record<string, unknown> | undefined;
  const count: unknown = paths?.camera_count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
    throw new Error(`the config's paths.camera_count is ${JSON.stringify(count)}, not a camera count`);
  }
  return count;
}
