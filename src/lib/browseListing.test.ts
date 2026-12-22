import { describe, expect, it } from "vitest";
import {
  arrivedAt, browseRows, crumbsShown, dateText, folderContains, picksOnOpen, shownRows, stepBack,
} from "@/lib/browseListing";
import type { FolderContents, FolderListing, FolderRow, ImageRun, RecordingRow } from "@/lib/sourcePicker";

const contents = (over: Partial<FolderContents> = {}): FolderContents =>
  ({ images: {}, subfolders: 0, camera_folders: [], capped: false, ...over });
const folder = (name: string, modified: number | null = 0, over: Partial<FolderRow> = {}): FolderRow =>
  ({ name, path: `D:\\data\\${name}`, counted: true, contents: contents(), error: null, modified, ...over });
const recording = (name: string, modified: number | null): RecordingRow => ({
  name, path: `D:\\data\\${name}.set`, entries: 2000, streams: [], error: null, modified,
  cameras: [{ number: 1, label: "Camera 1", model: "Imager", double_frame: true, width: 5312, height: 4600 }],
});
const run = (over: Partial<ImageRun> = {}): ImageRun => ({
  first: "dots_01.tif", last: "dots_12.tif", path: "D:\\data\\dots_01.tif", count: 12,
  pattern: "dots_%02d.tif", pattern_reason: null, family: "raster", extension: ".tif", modified: 3, ...over,
});
const listing = (over: Partial<FolderListing> = {}): FolderListing => ({
  path: "D:\\data", parent: "D:\\", crumbs: [], selected: null, folders: [], recordings: [], runs: [],
  project_files: [], other_files: [], other_files_more: 0, truncated: false, ...over,
});
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

const mixed = listing({
  folders: [folder("Speed_2", 20), folder("Speed_10", 10)],
  recordings: [recording("Jet", 30)],
  runs: [run()],
  project_files: [{ name: "old.set", path: "D:\\data\\old.set", reason: "no data folder", error: null, modified: 99 }],
  other_files: [{ name: "notes.txt", modified: 100 }],
});

describe("browseRows and shownRows", () => {
  it("sorts by name with numbers in order, files that cannot be picked last", () => {
    expect(names(shownRows(browseRows(mixed, "source"), "", "name")))
      .toEqual(["dots_%02d.tif", "Jet", "Speed_2", "Speed_10", "notes.txt", "old.set"]);
  });

  it("sorts by date newest first, files that cannot be picked still last", () => {
    expect(names(shownRows(browseRows(mixed, "source"), "", "date")))
      .toEqual(["Jet", "Speed_2", "Speed_10", "dots_%02d.tif", "notes.txt", "old.set"]);
  });

  it("puts a row with no readable date after the dated ones", () => {
    const rows = browseRows(listing({ folders: [folder("a", null), folder("b", 5)] }), "source");
    expect(names(shownRows(rows, "", "date"))).toEqual(["b", "a"]);
  });

  it("finds rows by any part of the name, whatever its case, and a run by its file names", () => {
    const rows = browseRows(mixed, "source");
    expect(names(shownRows(rows, " SPEED ", "name"))).toEqual(["Speed_2", "Speed_10"]);
    expect(names(shownRows(rows, "dots_12", "name"))).toEqual(["dots_%02d.tif"]);
    expect(shownRows(rows, "nothing", "name")).toEqual([]);
  });

  it("lets a folder box pick folders only, and lists the rest after them", () => {
    const rows = shownRows(browseRows(mixed, "folder"), "", "name");
    expect(names(rows.filter((r) => r.pickable))).toEqual(["Speed_2", "Speed_10"]);
    expect(names(rows).slice(0, 2)).toEqual(["Speed_2", "Speed_10"]);
  });

  it("keeps a recording short in the column, with each camera in its detail", () => {
    const [row] = browseRows(listing({ recordings: [recording("Jet", 1)] }), "source");
    expect(row.contains).toBe("LaVision recording, 1 camera, 2,000 entries");
    expect(row.detail).toBe("1 camera (1 double-frame), 2,000 entries; camera 1 A/B, 5312×4600");
  });

  it("carries read errors and project-file reasons in the Contains column", () => {
    const rows = browseRows(listing({
      folders: [folder("locked", 1, { contents: null, error: "Could not read it" })],
      project_files: [{ name: "p.set", path: "D:\\data\\p.set", reason: "no data folder", error: null, modified: 1 }],
      runs: [run({ pattern: null, pattern_reason: "two numbers change" })],
    }), "source");
    expect(rows[0]).toMatchObject({ contains: "Could not read it", failed: true });
    expect(rows.find((r) => r.name === "dots_01.tif")?.contains).toContain("two numbers change");
    expect(rows.find((r) => r.name === "p.set")).toMatchObject({
      contains: "DaVis project file: no data folder", failed: false, pickable: false,
    });
  });
});

describe("folderContains", () => {
  it("says what is inside", () => {
    expect(folderContains(folder("a", 0, { contents: contents({ images: { raster: 1000 } }) }))).toBe("1,000 TIFF/PNG/JPG");
    expect(folderContains(folder("a", 0, { contents: contents({ images: { pivraw: 2 } }) }))).toBe("Acquisition run, 2 cameras");
    expect(folderContains(folder("a", 0, { contents: contents({ subfolders: 2, camera_folders: ["Cam1", "Cam2"] }) }))).toBe("2 camera folders");
    expect(folderContains(folder("a", 0, { contents: contents({ subfolders: 3 }) }))).toBe("3 folders");
    expect(folderContains(folder("a"))).toBe("No images");
  });

  it("keeps the lower bound of a folder too large to count, and says when it was not counted", () => {
    expect(folderContains(folder("a", 0, { contents: contents({ images: { raster: 2000 }, capped: true }) }))).toBe("2,000+ TIFF/PNG/JPG");
    expect(folderContains(folder("a", 0, { contents: contents({ capped: true }) }))).toBe("Too many files to count");
    expect(folderContains(folder("a", 0, { counted: false, contents: null }))).toBe("Not counted");
  });
});

describe("picksOnOpen", () => {
  const [run2, plain] = browseRows(listing({
    folders: [folder("run", 0, { contents: contents({ images: { pivraw: 2 } }) }), folder("plain")],
  }), "source");

  it("uses a recording or an image series, and opens a folder", () => {
    const rows = browseRows(listing({ recordings: [recording("Jet", 1)], runs: [run()] }), "source");
    expect(rows.map((r) => picksOnOpen(r, false))).toEqual([true, true]);
    expect(picksOnOpen(plain, true)).toBe(false);
  });

  it("uses an acquisition run's folder only where a particle-image source is chosen", () => {
    expect(picksOnOpen(run2, true)).toBe(true);
    expect(picksOnOpen(run2, false)).toBe(false);
  });
});

describe("back history", () => {
  it("remembers each folder left, and steps back through them", () => {
    let past = arrivedAt([], null, "D:\\");
    expect(past).toEqual([]);
    past = arrivedAt(past, "D:\\", "D:\\a");
    past = arrivedAt(past, "D:\\a", "D:\\a\\b");
    expect(past).toEqual(["D:\\", "D:\\a"]);
    expect(stepBack(past)).toEqual({ to: "D:\\a", past: ["D:\\"] });
    expect(stepBack([])).toBeNull();
  });

  it("adds nothing when the folder shown did not change", () => {
    expect(arrivedAt(["D:\\"], "D:\\a", "d:\\A")).toEqual(["D:\\"]);
  });

  it("never steps back to the folder already shown", () => {
    // D:\a, a folder that could not be read, then D:\a again by its crumb.
    expect(arrivedAt(["D:\\", "D:\\a"], null, "D:\\a")).toEqual(["D:\\"]);
  });
});

describe("crumbsShown", () => {
  const crumbs = (names: string) => [...names].map((name) => ({ name, path: name }));

  it("shows a short path whole", () => {
    expect(crumbsShown(crumbs("Dabcd")).map((c) => c.name)).toEqual(["D", "a", "b", "c", "d"]);
  });

  it("folds the middle of a deep one into a step to the folder above the last three", () => {
    expect(crumbsShown(crumbs("Dabcdef"))).toEqual([
      { name: "D", path: "D" }, { name: "…", path: "c" }, ...crumbs("def"),
    ]);
  });
});

describe("dateText", () => {
  it("shows day, month and year, and a dash for a date that could not be read", () => {
    expect(dateText(new Date(2026, 11, 13, 12).getTime() / 1000)).toBe("13 Dec 2026");
    expect(dateText(null)).toBe("–");
  });
});
