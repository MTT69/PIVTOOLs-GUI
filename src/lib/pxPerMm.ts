/**
 * The image scale of a calibrated camera (`px_per_mm` of every reply that carries a board model):
 * pixels per mm on the board plane at the image centre, and its range over the whole image. A
 * scale-factor model's reply carries the typed scale as a plain number instead and is not read here.
 */

/** One camera's scale, px/mm. */
export interface PxPerMm {
  center: number;
  min: number;
  max: number;
}

/** A camera's scale, or the backend's reason it has none. */
export type CameraPxPerMm =
  | { camera: number; scale: PxPerMm }
  | { camera: number; error: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Read a reply's `px_per_mm`, by camera number. A missing or malformed table throws naming
 * `where`, and so does one without an entry for each of `cameras`, the cameras of the model.
 */
export function readPxPerMm(value: unknown, where: string, cameras: readonly number[] = []): CameraPxPerMm[] {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new Error(`${where}: px_per_mm is ${JSON.stringify(value)}, not a table by camera`);
  }
  const missing = cameras.find((c) => !(String(c) in value));
  if (missing !== undefined) throw new Error(`${where}: px_per_mm has no entry for camera ${missing}`);
  return Object.entries(value).map(([key, entry]): CameraPxPerMm => {
    const camera = Number(key);
    const at = `${where}: px_per_mm of camera ${key}`;
    if (isRecord(entry) && typeof entry.error === 'string' && entry.error !== '') return { camera, error: entry.error };
    if (!isRecord(entry) || ![entry.center, entry.min, entry.max].every(Number.isFinite)) {
      throw new Error(`${at} is ${JSON.stringify(entry)}, not {center, min, max} or a reason`);
    }
    return { camera, scale: { center: entry.center as number, min: entry.min as number, max: entry.max as number } };
  }).sort((a, b) => a.camera - b.camera);
}

/** Decimals that give a scale at least three figures: 51.9, 3.42, 0.512. */
const decimals = (scale: number): number => (scale >= 10 ? 1 : scale >= 1 ? 2 : 3);

/**
 * A scale in words: the value at the image centre, and the range across the image, null when both
 * ends round to that value.
 */
export function pxPerMmText({ center, min, max }: PxPerMm): { value: string; range: string | null } {
  const text = (v: number) => v.toFixed(decimals(center));
  const same = text(min) === text(center) && text(max) === text(center);
  return { value: `${text(center)} px/mm`, range: same ? null : `${text(min)} to ${text(max)} across the image` };
}
