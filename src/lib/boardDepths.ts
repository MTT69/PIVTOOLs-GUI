import { ANY_NUMBER } from '@/lib/numberField';

/*
 * The depths typed for a board moved between calibration images (`image.depths_mm`): one per image
 * in image order, mm along world +Z, shared by both cameras of a pair. null: the board was not
 * moved to known depths.
 */

/** A typed depth: any number. */
export const DEPTH_RULE = ANY_NUMBER;

/** A depths list of the settings file: null, or numbers. Throws on anything else. */
export function readDepths(value: unknown): number[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || !value.every((d) => typeof d === 'number' && Number.isFinite(d))) {
    throw new Error(`settings.yaml image.depths_mm is ${JSON.stringify(value)}, not a list of numbers`);
  }
  return value;
}

/** The depths for `count` images: those typed, then 0 for each image without one. */
export function depthsFor(depths: readonly number[] | null, count: number): number[] {
  return Array.from({ length: count }, (_, i) => depths?.[i] ?? 0);
}

/** Why a polynomial cannot be fitted to these depths of `count` images, null when it can. */
export function depthsProblem(depths: readonly number[], count: number | null): string | null {
  if (count !== null && depths.length !== count) {
    return `Depths are typed for ${depths.length} images and there are ${count}`;
  }
  return new Set(depths).size < 2 ? 'Type at least two different board depths' : null;
}

/** The images a moved-board fit left out (`left_out` of a model reply), one line each. */
export function leftOutLines(value: unknown): string[] {
  if (value == null) return [];
  return Object.entries(value as Record<string, Record<string, string>>).flatMap(([camera, frames]) => (
    Object.entries(frames).map(([frame, why]) => `Camera ${camera}, image ${frame}: ${why}`)
  ));
}
