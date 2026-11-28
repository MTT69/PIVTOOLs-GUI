/**
 * A calibration source's refused settings.yaml, as the calibration tabs show it. Pure module.
 *
 * The backend answers 422 CONFIG_REFUSED from every calibration route of a source whose
 * settings.yaml the sidecar schema refuses. Every calibration route of the open tab reports its
 * failure here with the source it was for; the panel above the tabs shows the refusal only while
 * that source is the tab's selected one, until that source reads cleanly. The control whose route
 * failed points at the panel instead of repeating its problem lines.
 */

import { refusedSettingsFileOf, type SettingsFileRefusal } from './api';

/** A refused settings.yaml and the calibration source (`calibration_sources` index) it belongs to. */
export interface SourceRefusal {
  sourcePathIdx: number;
  refusal: SettingsFileRefusal;
}

/**
 * The refusal state after a calibration route of source `sourcePathIdx` answered: `e` is what it
 * threw, or null for a clean settings read. A refused file becomes that source's refusal (the
 * same text keeps the state as it is); a clean read of that source clears it; anything else (a
 * refused save, another failure, another source reading cleanly) leaves the state.
 */
export function nextSourceRefusal(prev: SourceRefusal | null, sourcePathIdx: number, e: unknown): SourceRefusal | null {
  if (e === null) return prev?.sourcePathIdx === sourcePathIdx ? null : prev;
  const refusal = refusedSettingsFileOf(e);
  if (!refusal) return prev;
  if (prev?.sourcePathIdx === sourcePathIdx && prev.refusal.text === refusal.text) return prev;
  return { sourcePathIdx, refusal };
}

/** The refusal the panel shows with source `selectedIdx` selected: that source's, else none. */
export function shownRefusal(state: SourceRefusal | null, selectedIdx: number): SettingsFileRefusal | null {
  return state?.sourcePathIdx === selectedIdx ? state.refusal : null;
}

/** The line a control shows when its route answered that the source's settings.yaml is refused, else null. */
export function settingsFilePointer(e: unknown): string | null {
  return refusedSettingsFileOf(e)
    ? "This source's calibration settings file can't be read: use Reset settings above the calibration tabs."
    : null;
}

/**
 * Retry a refused source: land any pending settings save first (an edit made before the file was
 * refused, which a fixed file now takes), then read the source again. A save into a still-refused
 * file answers the same refusal, which leaves the panel as it is.
 */
export async function retrySource(flushPendingSave: () => Promise<void>, reread: () => Promise<void>): Promise<void> {
  await flushPendingSave();
  await reread();
}
