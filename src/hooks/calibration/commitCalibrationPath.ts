import { CalibrationCommitResult, runCalibrationCommit } from '@/lib/calibrationFill';
import { CalibrationApplyTarget, applyCalibrationSuggestion, fetchSetupCameraCount } from '@/lib/calibrationApply';
import { CommitKind } from '@/lib/sourceFill';
import { saveErrorText } from '@/lib/api';
import { detectSource } from '@/lib/sourcePicker';
import { withSourceAt } from '@/lib/sourcePath';
import type { CalibrationFillLines } from './useCalibrationFillLines';

/** What a calibration tab lends one path commit: its saved source list, its save guard, and how it saves and reloads. */
export interface CalibrationPathTab {
  /** Source `idx`'s path as saved, or undefined when the source list did not load. */
  savedPath: (idx: number) => string | undefined;
  /** The `calibration_sources` the server holds, as the tab last read or saved it; throws when it never loaded. */
  serverSources: () => string[];
  /** Land the tab's pending saves and hold every later one until `release`, so none posts the old form over the fill. */
  hold: () => Promise<void>;
  /** Let the tab's saves run again. */
  release: () => void;
  /** Save `sources` as `calibration_sources` and rehydrate the tab from them. Throws on failure. */
  saveSources: (sources: string[]) => Promise<void>;
  /** How the fill's writes refetch, flush and rehydrate the tab. */
  applyTarget: Pick<CalibrationApplyTarget, 'refetchConfig' | 'beforeWrite' | 'reload' | 'noteSettingsAnswer'>;
}

/**
 * One committed calibration path (`runCalibrationCommit`): save `savePath` into source `idx`,
 * detect `detectPath` (a picked run's first file, else the path) and write the fill through
 * `applyCalibrationSuggestion`. It waits for the previous calibration commit (`fill.chain`),
 * and the tab's saves are held from the path save until it settles. Never rejects.
 */
export async function commitCalibrationPath(
  fill: CalibrationFillLines,
  kind: CommitKind,
  savePath: string,
  detectPath: string,
  idx: number,
  tab: CalibrationPathTab,
): Promise<CalibrationCommitResult> {
  const previous = fill.chain.current;
  let held = false;
  const run = runCalibrationCommit(kind, savePath, detectPath, idx, {
    savedPath: tab.savedPath(idx),
    savePaths: async (path) => {
      await previous;
      held = true;
      try {
        await tab.hold();
        await tab.saveSources(withSourceAt(tab.serverSources(), idx, path));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: saveErrorText(e) };
      }
    },
    detect: (path) => detectSource(path, true),
    setupCameraCount: fetchSetupCameraCount,
    writeFill: (apply) => applyCalibrationSuggestion(apply, {
      ...tab.applyTarget,
      sourcePathIdx: idx,
      calibrationSources: tab.serverSources(),
    }),
    start: fill.line,
  });
  fill.chain.current = Promise.all([previous, run]);
  try {
    return await run;
  } finally {
    if (held) tab.release();
  }
}
