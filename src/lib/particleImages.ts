/**
 * Whether Setup has no particle images yet, as opposed to images that cannot be read.
 * Calibration does not need particle images, so having none is a grey note, not an error.
 * Pure module.
 */

import { sanitizePath } from "@/lib/sourcePath";
import type { FolderListing } from "@/lib/sourcePicker";

export const NO_IMAGES_TEXT = "No particle images here yet. You can still calibrate.";

/** Each source and base path in a new config.yaml (the config schema's template): none chosen yet. */
const PATH_PLACEHOLDER = "/setme";

/** Whether a source or base path box holds no choice yet. */
export function isPathUnset(text: string): boolean {
  const path = sanitizePath(text);
  return path === "" || path === PATH_PLACEHOLDER;
}

/** A subfolder holding calibration images, by its name ("Calibration", "calib_2"). */
const CALIBRATION_FOLDER = /^calib/i;

/**
 * Whether the source folder `listing` was asked for holds no images, itself or one folder
 * down. Images in a calibration folder are not particle images. False whenever that is not certain: a folder that was not read, not counted or cut
 * short, a `.set` whose data is missing, or a path naming a file (`selected`).
 */
export function listingHoldsNoImages(listing: FolderListing): boolean {
  return !listing.truncated
    && listing.selected === null
    && listing.recordings.length === 0
    && listing.runs.length === 0
    && listing.project_files.length === 0
    && listing.folders.every(({ name, contents }) => CALIBRATION_FOLDER.test(name) ||
      (contents !== null && !contents.capped && Object.keys(contents.images).length === 0));
}

/**
 * The grey line for the checked sources, or null when they are all valid or any of them has
 * images that fail (its error is shown instead).
 */
export function noImagesNote(sources: readonly { valid: boolean; noImages: boolean }[]): string | null {
  const failing = sources.flatMap((s, i) => (s.valid ? [] : [{ number: i + 1, noImages: s.noImages }]));
  if (failing.length === 0 || failing.some((s) => !s.noImages)) return null;
  if (failing.length === sources.length) return NO_IMAGES_TEXT;
  const numbers = failing.map((s) => String(s.number));
  const named = numbers.length === 1
    ? `Source ${numbers[0]}`
    : `Sources ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
  return `${named}: no particle images here yet. You can still calibrate.`;
}
