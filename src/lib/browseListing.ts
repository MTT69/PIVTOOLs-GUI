/**
 * The Browse window's rows: what each says, their order, the search in the folder shown,
 * and the Back history. Pure module.
 */

import {
  Crumb, FolderListing, FolderRow, ImageRun, Modified, PickKind, PickerMode, RecordingRow,
  cameraTag, folderTags, pickable, plural, recordingSummary,
} from "@/lib/sourcePicker";

/** `file`: a project file or any other file, shown greyed. */
export type RowKind = PickKind | "file";

/** One row of the listing. */
export interface BrowseRow {
  kind: RowKind;
  /** What a pick uses, unique in the listing; a plain file has only its name. */
  path: string;
  name: string;
  /** The Contains column, or why the row could not be read (`failed`). */
  contains: string;
  failed: boolean;
  modified: Modified;
  /** False for a row this box cannot take: greyed, and listed last. */
  pickable: boolean;
  /** A folder holding a run of the acquisition app. */
  acquisition: boolean;
  /** More than Contains has room for, shown on hover and when selected. */
  detail: string;
  /** What the search looks in. */
  searched: readonly string[];
}

export type SortBy = "name" | "date";

/** What a subfolder holds, in a few words. Its counts are lower bounds when it was too large to count ("2,000+"). */
export function folderContains(row: FolderRow): string {
  if (row.error) return row.error;
  if (!row.contents) return "Not counted";
  const { images, subfolders, capped } = row.contents;
  // An acquisition run's folder holds one .pivraw file per camera.
  if (images.pivraw) return `Acquisition run, ${plural(images.pivraw, "camera")}`;
  const tags = folderTags(row);
  if (tags.length > 0) return tags.join(", ");
  if (capped) return "Too many files to count";
  return subfolders > 0 ? plural(subfolders, "folder") : "No images";
}

function folderRow(row: FolderRow): BrowseRow {
  const contains = folderContains(row);
  return {
    kind: "folder", path: row.path, name: row.name, contains, failed: row.error !== null, modified: row.modified,
    pickable: true, acquisition: Boolean(row.contents?.images.pivraw), detail: contains, searched: [row.name],
  };
}

function recordingRow(row: RecordingRow, mode: PickerMode): BrowseRow {
  const { error, entries } = row;
  const count = row.cameras ? plural(row.cameras.length, "camera") : "no camera labels";
  const short = `LaVision recording, ${count}${entries === null ? "" : `, ${plural(entries, "entry", "entries")}`}`;
  const cameras = (row.cameras ?? []).map((c) => `camera ${cameraTag(c)}`);
  return {
    kind: "recording", path: row.path, name: row.name, contains: error ?? short,
    failed: error !== null, modified: row.modified, pickable: pickable("recording", mode), acquisition: false,
    detail: [recordingSummary(row), ...cameras].join("; "), searched: [row.name],
  };
}

function runRow(run: ImageRun, mode: PickerMode): BrowseRow {
  const files = run.count > 1 ? `, ${run.first} to ${run.last}` : "";
  const noPattern = run.pattern === null ? `. No pattern: ${run.pattern_reason ?? "none fits"}` : "";
  const contains = `${plural(run.count, "image")}${files}${noPattern}`;
  return {
    kind: "run", path: run.path, name: run.pattern ?? run.first, contains, failed: false, modified: run.modified,
    pickable: pickable("run", mode), acquisition: false, detail: contains,
    searched: [run.pattern ?? "", run.first, run.last],
  };
}

function fileRow(name: string, path: string, modified: Modified, contains = "", failed = false): BrowseRow {
  return { kind: "file", path, name, contains, failed, modified, pickable: false, acquisition: false, detail: contains, searched: [name] };
}

/** Every row of `listing`, unsorted. */
export function browseRows(listing: FolderListing, mode: PickerMode): BrowseRow[] {
  return [
    ...listing.folders.map(folderRow),
    ...listing.recordings.map((r) => recordingRow(r, mode)),
    ...listing.runs.map((r) => runRow(r, mode)),
    ...listing.project_files.map((p) =>
      fileRow(p.name, p.path, p.modified, p.error ?? `DaVis project file: ${p.reason}`, p.error !== null)),
    ...listing.other_files.map((f) => fileRow(f.name, f.name, f.modified)),
  ];
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Newest first; a row with no readable date after the dated ones. */
function byDate(a: Modified, b: Modified): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return b - a;
}

/** The rows whose name holds `query`, whatever its case, in the order shown: rows that cannot be picked last. */
export function shownRows(rows: readonly BrowseRow[], query: string, sort: SortBy): BrowseRow[] {
  const wanted = query.trim().toLowerCase();
  return rows
    .filter((row) => row.searched.some((text) => text.toLowerCase().includes(wanted)))
    .sort((a, b) => Number(b.pickable) - Number(a.pickable)
      || (sort === "date" ? byDate(a.modified, b.modified) : 0)
      || byName.compare(a.name, b.name));
}

/**
 * Whether opening `row` (double click, Enter) uses it instead of going into it. An acquisition
 * run is a folder, and is used where the window chooses a particle-image source (`forSetup`).
 */
export function picksOnOpen(row: BrowseRow, forSetup: boolean): boolean {
  return row.kind !== "folder" || (forSetup && row.acquisition);
}

const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** "13 Dec 2026", or a dash when the date could not be read. */
export function dateText(modified: Modified): string {
  return modified === null ? "–" : dayFormat.format(new Date(modified * 1000));
}

/** Folders shown at the end of a deep path; with the drive and the fold they fit on one line. */
const LAST_CRUMBS = 3;

/** The crumbs to show: a deep path keeps the drive and its last folders, and "…" opens the folder above those. */
export function crumbsShown(crumbs: readonly Crumb[]): Crumb[] {
  if (crumbs.length <= LAST_CRUMBS + 2) return [...crumbs];
  const last = crumbs.slice(-LAST_CRUMBS);
  return [crumbs[0], { name: "…", path: crumbs[crumbs.length - LAST_CRUMBS - 1].path }, ...last];
}

// ----------------------------------------------------------------- Back history

/** Whether two paths name the same folder; Windows and macOS ignore letter case. */
export function samePath(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * The folders Back returns through once `to` is shown. `from` is the folder shown before, null
 * when there was none (the window just opened, or the last folder could not be read).
 */
export function arrivedAt(past: readonly string[], from: string | null, to: string): string[] {
  const next = from !== null && !samePath(from, to) ? [...past, from] : [...past];
  while (next.length > 0 && samePath(next[next.length - 1], to)) next.pop();
  return next;
}

/** Where Back goes and the history left after it, or null with nowhere to go. */
export function stepBack(past: readonly string[]): { to: string; past: string[] } | null {
  return past.length === 0 ? null : { to: past[past.length - 1], past: past.slice(0, -1) };
}
