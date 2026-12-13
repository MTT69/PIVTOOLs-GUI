/**
 * Setup's dataset rows: source box i and base path box i side by side, since
 * `paths.base_paths[i]` holds the results of `paths.source_paths[i]`. Pure module.
 *
 * Each list keeps its own boxes and its own saves (a save drops empty boxes); a row is the
 * pair of boxes at one position. The lists can differ in length (a config written by hand),
 * so the rows run to the longer one and the missing box shows empty.
 */

import { activePathsAfterRemoval } from "./pathsSection";
import { configIndexOf } from "./sourceFill";

/** Rows shown: the longer of the two box lists. */
export function datasetRowCount(sources: readonly string[], bases: readonly string[]): number {
  return Math.max(sources.length, bases.length);
}

function padded(list: readonly string[], length: number): string[] {
  const out = [...list];
  while (out.length < length) out.push("");
  return out;
}

/** Both box lists with one more row: an empty source box and an empty base box. */
export function withNewDatasetRow(
  sources: readonly string[],
  bases: readonly string[],
): { sources: string[]; bases: string[] } {
  const rows = datasetRowCount(sources, bases) + 1;
  return { sources: padded(sources, rows), bases: padded(bases, rows) };
}

/** Row of each filled box, in order: entry k is the row of saved entry k. */
function rowsOfFilled(boxes: readonly string[]): number[] {
  return boxes.flatMap((text, row) => (text ? [row] : []));
}

/**
 * The first row whose boxes are not saved as a pair, or null. A save drops empty boxes, so a
 * row with one box empty moves every later entry of the other list up by one: a filled box
 * whose saved partner (the other list's entry at the same index) sits in another row. A
 * partner that does not exist (a half-filled last row) is not a mispairing: the lists then
 * differ in length, which the run itself refuses by name.
 */
export function firstMispairedRow(sources: readonly string[], bases: readonly string[]): number | null {
  const sourceRows = rowsOfFilled(sources);
  const baseRows = rowsOfFilled(bases);
  for (let row = 0; row < datasetRowCount(sources, bases); row++) {
    const k = configIndexOf(sources, row);
    if (k !== null && k < baseRows.length && baseRows[k] !== row) return row;
    const j = configIndexOf(bases, row);
    if (j !== null && j < sourceRows.length && sourceRows[j] !== row) return row;
  }
  return null;
}

/** What removing a row leaves, saved in one `paths` update. */
export interface DatasetRemoval {
  sources: string[];
  bases: string[];
  /**
   * The re-indexed `active_paths` to save with the lists, when the row's source box held a
   * saved dataset; undefined when it did not (the selection is not sent, so it stays).
   */
  activePaths?: number[] | null;
}

/**
 * Remove row `row` (its source box and its base path box). When the source box held saved
 * dataset k (counted over the filled boxes before it), the selection loses k and the indices
 * above it move down (`activePathsAfterRemoval`).
 */
export function removeDatasetRow(
  sources: readonly string[],
  bases: readonly string[],
  row: number,
  active: readonly number[] | null,
): DatasetRemoval {
  const nextSources = sources.filter((_, i) => i !== row);
  const nextBases = bases.filter((_, i) => i !== row);
  const removed = configIndexOf(sources, row);
  return {
    sources: nextSources,
    bases: nextBases,
    activePaths: removed === null
      ? undefined
      : activePathsAfterRemoval(active, removed, nextSources.filter(Boolean).length),
  };
}
