/**
 * The folder picker's backend routes (`pivtools_gui/source_picker/views.py`), their
 * response shapes, and the rules the picker shows them by.
 *
 * The types mirror the TypedDicts of `pivtools_gui/source_picker/listing.py` and the
 * `SourceDetection` dataclass of `pivtools_core/image_handling/source_detection.py`.
 * Every route error is an `ApiError` (thrown by `fetchJson`) carrying the backend's
 * own message and status; nothing here catches it.
 */

import { fetchJson, postJson } from "@/lib/api";
import { sanitizePath } from "@/lib/sourcePath";

// ------------------------------------------------------------------ route shapes

/** One entry of the drive rail: a Windows drive, `/`, `/Volumes`, or Home. */
export interface PickerRoot {
  /** `fixed`, `removable`, `network`, `cdrom`, `ramdisk`, `unknown`, `filesystem`, `volumes` or `home`. */
  kind: string;
  /** "Desk SSD (D:)": the label, or Explorer's name for the drive kind. */
  name: string;
  path: string;
  letter: string | null;
  label: string;
  /** Why the volume could not be read (an empty card reader), else null. */
  error: string | null;
}

export interface Crumb {
  name: string;
  path: string;
}

/** What one subfolder holds. `capped`: past the backend's entry cap, every count is a lower bound. */
export interface FolderContents {
  /** Image files by family: `raster`, `im7`, `cine`, `pivraw`, `ims`. */
  images: Record<string, number>;
  subfolders: number;
  camera_folders: string[];
  capped: boolean;
}

/** When a row last changed, in seconds since the epoch; null when that could not be read. */
export type Modified = number | null;

/** A subfolder. `contents` is null when not counted (`counted` false) or unreadable (`error`). */
export interface FolderRow {
  name: string;
  path: string;
  counted: boolean;
  contents: FolderContents | null;
  modified: Modified;
  error: string | null;
}

export interface StreamShape {
  width: number | null;
  height: number | null;
}

export interface RecordingCamera {
  number: number;
  label: string;
  model: string;
  double_frame: boolean;
  width: number | null;
  height: number | null;
}

/** A LaVision recording (`X.set` with its `X/` data folder) as one row. `path` is the `.set`. */
export interface RecordingRow {
  name: string;
  path: string;
  entries: number | null;
  /** Null for a recording without camera labels. */
  cameras: RecordingCamera[] | null;
  streams: StreamShape[] | null;
  /** The `.set` file's. */
  modified: Modified;
  error: string | null;
}

/** One numbered run of image files. `path` is its first file; picking it picks the folder and pattern. */
export interface ImageRun {
  first: string;
  last: string;
  path: string;
  count: number;
  pattern: string | null;
  /** Why no pattern could be made, when `pattern` is null. */
  pattern_reason: string | null;
  family: string;
  extension: string;
  /** The newest file's, of those the listing read. */
  modified: Modified;
}

/**
 * A `.set` that is not a recording (a DaVis project file). `reason` says why it is not
 * one; when its same-name folder could not be read that is unknown, and `error` says why.
 */
export type ProjectFile = { name: string; path: string; modified: Modified } & (
  | { reason: string; error: null }
  | { reason: null; error: string }
);

/** A file that is neither an image nor a `.set`. */
export interface OtherFile {
  name: string;
  modified: Modified;
}

/**
 * One folder, grouped the way the Browse dialog shows it. `selected` is the `path` of the
 * row to highlight, or null. Asked for a recording's data folder or a file in it, the
 * listing is of its parent and `selected` is the recording's `.set`. Asked for any other
 * file, the listing is of the file's folder and `selected` is the run holding it (the
 * run's `path`) or the file's own path. A project file and an other-files entry are not
 * selectable rows, so for them nothing is highlighted.
 */
export interface FolderListing {
  path: string;
  parent: string | null;
  crumbs: Crumb[];
  selected: string | null;
  folders: FolderRow[];
  recordings: RecordingRow[];
  runs: ImageRun[];
  project_files: ProjectFile[];
  other_files: OtherFile[];
  other_files_more: number;
  truncated: boolean;
}

export type CompletionItem = ({ kind: "folder" } & FolderRow) | ({ kind: "recording" } & RecordingRow);

/** Suggestions for a typed path. `base` is null when the text names no folder yet. */
export interface Completion {
  base: string | null;
  items: CompletionItem[];
  more: number;
  truncated: boolean;
}

/** The facts behind the one-line summary of a silent fill. */
export interface DetectionSummary {
  image_type_label: string;
  camera_count: number | null;
  camera_numbers: number[];
  left_out: number[];
  pairing_preset: string | null;
  image_count: number | null;
  image_unit: string;
  unknown_because: string;
  text: string;
}

/**
 * What the backend detected for a picked path. `applied`: `apply` holds the fill in the
 * diagnosis apply vocabulary. `choose`: several recordings, listed in `recordings`.
 * `none`: nothing usable, `reason` says why.
 */
export interface SourceDetection {
  status: "applied" | "choose" | "none";
  source_path: string;
  apply: Record<string, unknown>;
  summary: DetectionSummary | null;
  recordings: RecordingRow[];
  reason: string;
  steps: string[];
}

// ------------------------------------------------------------------------ calls

const ROUTE = "/backend/source_picker";

export async function fetchRoots(): Promise<PickerRoot[]> {
  return (await fetchJson<{ roots: PickerRoot[] }>(`${ROUTE}/roots`)).roots;
}

export function fetchListing(path: string): Promise<FolderListing> {
  return fetchJson<FolderListing>(`${ROUTE}/list?path=${encodeURIComponent(path)}`);
}

export function fetchCompletion(typed: string): Promise<Completion> {
  return fetchJson<Completion>(`${ROUTE}/complete?q=${encodeURIComponent(typed)}`);
}

/** Make the folder `name` in `parent`; resolves to its path. A refusal (bad name, already there) is thrown. */
export async function createFolder(parent: string, name: string): Promise<string> {
  return (await postJson<{ name: string; path: string }>(`${ROUTE}/folder`, { parent, name })).path;
}

/**
 * The image settings `path` implies. A fill the config schema refuses answers 500 with
 * `issues`; that arrives as an `ApiError` whose `body.issues` lists them.
 */
export function detectSource(path: string, calibration: boolean): Promise<SourceDetection> {
  return postJson<SourceDetection>(`${ROUTE}/detect`, { path, calibration });
}

// ------------------------------------------------------------- what rows say

/** How each image family is named on a folder's tags. */
export const FAMILY_LABELS: Record<string, string> = {
  raster: "TIFF/PNG/JPG",
  im7: "LaVision .im7",
  cine: "Phantom CINE",
  pivraw: ".pivraw",
  ims: "LaVision .ims",
};

export function plural(count: number, word: string, many = `${word}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? word : many}`;
}

/** "2,000+" for a lower bound. */
export function countText(count: number, capped: boolean): string {
  return count.toLocaleString() + (capped ? "+" : "");
}

/** The tags on a folder row: image counts by family, then camera folders. */
export function folderTags(row: FolderRow): string[] {
  if (!row.contents) return [];
  const { images, camera_folders, capped } = row.contents;
  const tags = Object.entries(images).map(
    ([family, n]) => `${countText(n, capped)} ${FAMILY_LABELS[family] ?? family}`,
  );
  if (camera_folders.length) tags.push(plural(camera_folders.length, "camera folder"));
  return tags;
}

/** "2 cameras (1 double-frame, 1 single-frame), 500 entries", or the read error. */
export function recordingSummary(row: RecordingRow): string {
  if (row.error) return row.error;
  const entries = row.entries === null ? "" : `, ${plural(row.entries, "entry", "entries")}`;
  if (row.cameras) {
    const double = row.cameras.filter((c) => c.double_frame).length;
    const single = row.cameras.length - double;
    const kinds = [double ? `${double} double-frame` : "", single ? `${single} single-frame` : ""].filter(Boolean);
    return `${plural(row.cameras.length, "camera")} (${kinds.join(", ")})${entries}`;
  }
  return `${plural(row.streams?.length ?? 0, "frame stream")}, no camera labels${entries}`;
}

/** "Camera 1, A/B, 4600×5312", the tag of one labelled camera. */
export function cameraTag(camera: RecordingCamera): string {
  const size = camera.width !== null && camera.height !== null ? `, ${camera.width}×${camera.height}` : "";
  return `${camera.number} ${camera.double_frame ? "A/B" : "single"}${size}`;
}

// ------------------------------------------------------------- picker targets

/** What a box takes: a source (folder, recording, or a run of images) or only a folder. */
export type PickerMode = "source" | "folder";

export type PickKind = "folder" | "recording" | "run";

/** The gold button's words for what is selected. */
export const USE_LABELS: Record<PickKind, string> = {
  folder: "Use this folder",
  recording: "Use this recording",
  run: "Use these images",
};

/** Whether a row of `kind` can be picked in a box of `mode`: a folder box takes folders only. */
export function pickable(kind: PickKind, mode: PickerMode): boolean {
  return mode === "source" || kind === "folder";
}

/**
 * What a pick puts in the box and saves (`save`), and what detection reads (`detect`). A run
 * of images is a folder of frames, so its folder is the source; detection reads its first
 * file, so the image pattern is that run's and not another run's in the same folder.
 */
export interface PickedPath {
  save: string;
  detect: string;
}

export function pickedPath(pick: { path: string; folder: string; kind: PickKind }): PickedPath {
  return pick.kind === "run" ? { save: pick.folder, detect: pick.path } : { save: pick.path, detect: pick.path };
}

/**
 * The base path that goes with a picked source: the folder itself, or the folder holding the
 * recording or the run of images, so the results are saved beside the images.
 */
export function baseForSource(pick: { folder: string }): string {
  return pick.folder;
}

/** The suggestions a box of `mode` offers: a folder box drops recordings. */
export function suggestionsFor(items: CompletionItem[], mode: PickerMode): CompletionItem[] {
  return mode === "source" ? items : items.filter((item) => item.kind === "folder");
}

/** The folder separator `path` uses. */
export function separatorOf(path: string): string {
  return path.includes("\\") ? "\\" : "/";
}

/** `path` ending in its separator, so the next suggestions are the folder's contents. */
export function intoFolder(path: string): string {
  const sep = separatorOf(path);
  return path.endsWith(sep) ? path : path + sep;
}

/** The folder above `path` by its text, or null at a drive root or `/`. */
export function parentByText(path: string): string | null {
  const sep = separatorOf(path);
  const trimmed = path.length > 1 && path.endsWith(sep) ? path.slice(0, -1) : path;
  const cut = trimmed.lastIndexOf(sep);
  if (cut < 0) return null;
  const parent = trimmed.slice(0, cut);
  if (parent === "") return trimmed === sep ? null : sep;
  // "D:" alone means the working folder on D:, so the drive root keeps its separator.
  if (/^[A-Za-z]:$/.test(parent)) return trimmed.length > 3 ? parent + sep : null;
  return parent;
}

// --------------------------------------------------------------- keyboard rules

/**
 * What a key in the path box does while suggestions may be showing.
 *
 * - `descend`: Tab on a suggested folder opens it (the text becomes the folder plus a
 *   separator and its contents are suggested).
 * - `pick-text`: Enter with no suggestion active uses the typed text.
 * - `default`: the Combobox's own handling: arrows move, Enter or Tab on an active
 *   suggestion uses it, Escape closes.
 */
export type SuggestionKeyAction = "descend" | "pick-text" | "default";

export function suggestionKeyAction(
  key: string,
  open: boolean,
  active: CompletionItem | null,
): SuggestionKeyAction {
  if (key === "Tab" && open && active !== null && active.kind === "folder") return "descend";
  if (key === "Enter" && !(open && active !== null)) return "pick-text";
  return "default";
}

/**
 * What leaving the path box commits: the typed text, sanitized, when the user typed since the
 * last commit (a pick, Enter, or an earlier leave), whatever takes the focus: another box, the
 * Browse button (Tab lands there first), or the page. Null when nothing was typed since, so a
 * click through the box saves nothing and a leave after Enter does not save twice.
 */
export function leaveCommit(typedSinceCommit: boolean, text: string): string | null {
  return typedSinceCommit ? sanitizePath(text) : null;
}

/** What a key on the Browse dialog's rows does. */
export type RowKeyAction = "next" | "previous" | "open" | "up" | "none";

export function rowKeyAction(key: string): RowKeyAction {
  switch (key) {
    case "ArrowDown":
      return "next";
    case "ArrowUp":
      return "previous";
    case "Enter":
      return "open";
    case "Backspace":
      return "up";
    default:
      return "none";
  }
}

// ---------------------------------------------------------------------- recents

/** A path picked from a suggestion or the Browse dialog. `folder` is the folder it sits in (itself for a folder). */
export interface RecentPick {
  path: string;
  folder: string;
  kind: PickKind;
}

export const RECENTS_KEY = "pivtools-picker-recent";
/** Recent picks kept: the rail shows them all without scrolling past the drives. */
export const MAX_RECENTS = 6;

const PICK_KINDS: readonly string[] = ["folder", "recording", "run"];

function isRecentPick(value: unknown): value is RecentPick {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.path === "string" && typeof v.folder === "string"
    && typeof v.kind === "string" && PICK_KINDS.includes(v.kind);
}

/**
 * The recent picks in `storage`, newest first. Browser storage can be missing (a private
 * window) or hold another version's value; either way the picker works without recents,
 * and the reason goes to the console.
 */
export function readRecents(storage: Pick<Storage, "getItem"> | null): RecentPick[] {
  if (!storage) return [];
  let raw: string | null;
  try {
    raw = storage.getItem(RECENTS_KEY);
  } catch (e) {
    console.warn("Recent folders are unavailable: browser storage cannot be read.", e);
    return [];
  }
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    console.warn(`Recent folders are ignored: ${RECENTS_KEY} in browser storage is not JSON.`, e);
    return [];
  }
  if (!Array.isArray(parsed) || !parsed.every(isRecentPick)) {
    console.warn(`Recent folders are ignored: ${RECENTS_KEY} in browser storage is not a list of picks.`);
    return [];
  }
  return parsed.slice(0, MAX_RECENTS);
}

/** `pick` first, without an older copy of its path, at most `MAX_RECENTS`. */
export function withRecent(recents: RecentPick[], pick: RecentPick): RecentPick[] {
  return [pick, ...recents.filter((r) => r.path !== pick.path)].slice(0, MAX_RECENTS);
}

/** Store `pick` as the newest recent pick; a storage failure is reported to the console. */
export function addRecent(storage: Pick<Storage, "getItem" | "setItem"> | null, pick: RecentPick): void {
  if (!storage) return;
  const next = withRecent(readRecents(storage), pick);
  try {
    storage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch (e) {
    console.warn("Recent folders are not saved: browser storage cannot be written.", e);
  }
}

/** `window.localStorage`, or null where reading the property itself throws (storage disabled). */
export function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch (e) {
    console.warn("Recent folders are unavailable: browser storage is disabled.", e);
    return null;
  }
}
