/**
 * Rules for the `paths` values a Setup save writes beside the one the user changed.
 * Pure module.
 *
 * The config schema checks `paths` as a whole: every `camera_numbers` entry lies in
 * 1..`camera_count`, and every `active_paths` index names an existing `source_paths`
 * dataset (`active_paths: null` selects every dataset). `update_config` changes
 * nothing to make a save pass, so a save that changes the camera count or removes a
 * dataset sends the dependent value too.
 */

/** `1..count`. */
function allCameras(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i + 1);
}

/**
 * The camera selection to save with a camera-count change, or null when the count is
 * unchanged (the selection is not sent, so one saved elsewhere survives).
 *
 * Raising the count selects every camera, `1..newCount`. Lowering it keeps the
 * selected cameras that still exist, or selects every camera when none do.
 */
export function cameraNumbersForCount(
  selection: readonly number[],
  oldCount: number,
  newCount: number,
): number[] | null {
  if (newCount === oldCount) return null;
  if (newCount > oldCount) return allCameras(newCount);
  const surviving = selection.filter((c) => c <= newCount);
  return surviving.length > 0 ? surviving : allCameras(newCount);
}

/**
 * The `active_paths` to save when source dataset `removed` is deleted, leaving
 * `remainingCount` datasets: the selection without it, the indices above it moved
 * down by one. An emptied selection, or no dataset left, gives null (every dataset).
 */
export function activePathsAfterRemoval(
  active: readonly number[] | null,
  removed: number,
  remainingCount: number,
): number[] | null {
  if (active === null || remainingCount === 0) return null;
  const next = active.filter((i) => i !== removed).map((i) => (i > removed ? i - 1 : i));
  return next.length > 0 ? next : null;
}
