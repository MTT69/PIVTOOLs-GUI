import { describe, expect, it } from "vitest";
import { NO_IMAGES_TEXT, isPathUnset, listingHoldsNoImages, noImagesNote } from "@/lib/particleImages";
import type { FolderListing, FolderRow } from "@/lib/sourcePicker";

const folder = (over: Partial<FolderRow> = {}): FolderRow => ({
  name: "a", path: "/d/a", counted: true, error: null, modified: 0,
  contents: { images: {}, subfolders: 0, camera_folders: [], capped: false }, ...over,
});
const listing = (over: Partial<FolderListing> = {}): FolderListing => ({
  path: "/d", parent: "/", crumbs: [], selected: null, folders: [], recordings: [], runs: [],
  project_files: [], other_files: [], other_files_more: 0, truncated: false, ...over,
});

describe("isPathUnset", () => {
  it("is a blank path or a new config's placeholder", () => {
    expect(["", "  ", "/setme"].map(isPathUnset)).toEqual([true, true, true]);
    expect(isPathUnset("/data/setme")).toBe(false);
  });
});

describe("listingHoldsNoImages", () => {
  it("is true for an empty folder, and one with only other files or image-free folders", () => {
    expect(listingHoldsNoImages(listing())).toBe(true);
    expect(listingHoldsNoImages(listing({ folders: [folder()], other_files: [{ name: "n.txt", modified: 0 }] }))).toBe(true);
  });

  it("is false whenever images are there, here or one folder down", () => {
    const run = { first: "a1.tif", last: "a1.tif", path: "/d/a1.tif", count: 1, pattern: null, pattern_reason: "x", family: "raster", extension: ".tif", modified: 0 };
    expect(listingHoldsNoImages(listing({ runs: [run] }))).toBe(false);
    expect(listingHoldsNoImages(listing({ folders: [folder({ contents: { images: { im7: 3 }, subfolders: 0, camera_folders: [], capped: false } })] }))).toBe(false);
    expect(listingHoldsNoImages(listing({ project_files: [{ name: "a.set", path: "/d/a.set", reason: "no data folder", error: null, modified: 0 }] }))).toBe(false);
  });

  it("does not count the images of a calibration folder", () => {
    const holding = (name: string) => folder({ name, contents: { images: { raster: 12 }, subfolders: 0, camera_folders: [], capped: false } });
    expect(["Calibration", "calib", "CALIBRATION_2"].map((n) => listingHoldsNoImages(listing({ folders: [holding(n)] })))).toEqual([true, true, true]);
    expect(listingHoldsNoImages(listing({ folders: [holding("Calibration"), holding("Cam1")] }))).toBe(false);
    expect(listingHoldsNoImages(listing({ folders: [holding("Recalibrated")] }))).toBe(false);
  });

  it("is false when the listing cannot tell: unread, uncounted, cut short, or a file was asked for", () => {
    expect(listingHoldsNoImages(listing({ folders: [folder({ contents: null, error: "denied" })] }))).toBe(false);
    expect(listingHoldsNoImages(listing({ folders: [folder({ contents: null, counted: false })] }))).toBe(false);
    expect(listingHoldsNoImages(listing({ folders: [folder({ contents: { images: {}, subfolders: 0, camera_folders: [], capped: true } })] }))).toBe(false);
    expect(listingHoldsNoImages(listing({ truncated: true }))).toBe(false);
    expect(listingHoldsNoImages(listing({ selected: "/d/notes.txt" }))).toBe(false);
  });
});

describe("noImagesNote", () => {
  const ok = { valid: true, noImages: false };
  const none = { valid: false, noImages: true };
  const bad = { valid: false, noImages: false };

  it("is the grey line when nothing is wrong but missing images", () => {
    expect(noImagesNote([none])).toBe(NO_IMAGES_TEXT);
    expect(noImagesNote([none, none])).toBe(NO_IMAGES_TEXT);
  });

  it("names the sources when others hold images", () => {
    expect(noImagesNote([ok, none])).toBe("Source 2: no particle images here yet. You can still calibrate.");
    expect(noImagesNote([none, ok, none])).toBe("Sources 1 and 3: no particle images here yet. You can still calibrate.");
  });

  it("is null when all is well, or when any source has images that fail", () => {
    expect(noImagesNote([ok])).toBeNull();
    expect(noImagesNote([none, bad])).toBeNull();
  });
});
