/**
 * How Setup's controls follow the saved config without losing what the user is typing.
 * Pure module.
 *
 * The page copies the whole config on every change, so a control that re-reads its
 * section whenever the config object changes would reset on any save anywhere (a fill, an
 * Undo, the camera selector). These rules re-read only what changed in value.
 */

import { sanitizePath } from './sourcePath';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The path boxes after the saved list went from `before` (what the boxes last showed, null
 * before the first load) to `after`. A box showing its saved entry shows the new entry; a box
 * the user has typed in, a box never saved and an empty box keep their text. The save drops
 * empty boxes, so a box's entry is counted over the filled boxes before it. A list of another
 * length (a reload, a run import) replaces the boxes. An unchanged list returns `boxes` itself.
 */
export function resyncPathBoxes(
  boxes: readonly string[],
  before: readonly string[] | null,
  after: readonly string[],
): readonly string[] {
  if (before === null || before.length !== after.length) return [...after];
  if (same(before, after)) return boxes;
  let entry = 0;
  return boxes.map((text) => {
    if (!text) return text;
    const k = entry++;
    return k < before.length && sanitizePath(text) === before[k] ? after[k] : text;
  });
}

/** The keys of `after` whose value differs from `before` (every key before the first load). */
export function changedFields<T extends object>(before: T | null, after: T): (keyof T)[] {
  const keys = Object.keys(after) as (keyof T)[];
  return before === null ? keys : keys.filter((key) => !same(before[key], after[key]));
}
