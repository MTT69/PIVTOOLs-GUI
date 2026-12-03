/**
 * Per-view detection status and the user's world-frame clicks, as the calibration routes carry
 * them. Pure module.
 *
 * Every view of every camera is detected on its own and answers a status:
 *   - `ok`: labelled from the board itself (a preset's fiducials, ChArUco marker ids);
 *   - `needs_clicks`: the dots were found but nothing labels them (a custom dot board, or a
 *     preset whose fiducials are out of view); 3 clicks label it, or it is skipped;
 *   - `refused`: the view cannot be used, and the reason says why.
 *
 * A click set is the origin dot, a dot along +X and a dot along +Y of the WORLD frame, with +Y
 * up the board's front face. On camera 1's datum view the clicks also set the world frame. The
 * backend snaps each click to its dot and stores it with the dot's label in the model folder's
 * inputs.mat; a later re-detection that would change a stored label is refused, naming the click.
 * Pixels are image-down, (0, 0) the centre of the top-left pixel.
 */

export type ViewStatus = 'ok' | 'needs_clicks' | 'refused';
/** What a click save answers for a view whose stored clicks it removed. */
export const VIEW_CLEARED = 'cleared';
export type ClickAnswerStatus = ViewStatus | typeof VIEW_CLEARED;

export type ClickRole = 'origin' | 'x_axis' | 'y_axis';
export const CLICK_ROLES: readonly ClickRole[] = ['origin', 'x_axis', 'y_axis'];
export const CLICK_ROLE_LABEL: Record<ClickRole, string> = { origin: 'Origin', x_axis: '+X', y_axis: '+Y' };
export const CLICK_ROLE_COLOR: Record<ClickRole, string> = { origin: '#22c55e', x_axis: '#ef4444', y_axis: '#3b82f6' };

/** The level of a stepped board's origin dot: 0 the level nearer the camera, 1 the farther. */
export type BoardLevel = 0 | 1;
export const LEVEL_LABEL: Record<BoardLevel, string> = { 0: 'near level (nearer the camera)', 1: 'far level' };

export type Pixel = [number, number];

/** One view's click request as the click-save routes take it. `level` on stepped boards only. */
export interface ClickRequest {
  origin: { px: Pixel; level?: BoardLevel };
  x_axis: { px: Pixel };
  y_axis: { px: Pixel };
  /** World X, Y (mm) of the origin dot; null puts the world origin on it. */
  origin_mm: Pixel | null;
}

/** `{"<camera>": {"<frame>": request, or null to clear the view's stored clicks}}`. */
export type ClicksBody = Record<string, Record<string, ClickRequest | null>>;

/** One stored click: its pixel and the label of the dot it snapped to. */
export interface ClickLabel {
  px: Pixel;
  index: [number, number];
  lattice: string | null;
  level: number | null;
}

/** A stored click record (inputs.mat), as the model and restore routes return it. */
export interface ClickRecord {
  origin: ClickLabel;
  x_axis: ClickLabel;
  y_axis: ClickLabel;
  origin_mm: Pixel | null;
}

/** `{"<camera>": {"<frame>": record}}`, the stored click records of a model folder. */
export type StoredClicks = Record<string, Record<string, ClickRecord>>;

/** A click save's answer for one view. */
export interface ViewClickAnswer {
  status: ClickAnswerStatus;
  reason: string;
  /** The stored record, null unless one was stored. */
  record: ClickRecord | null;
  n_dots: number;
}

/**
 * The last click save of one view this session: the route's answer, and whether the save
 * removed the view's clicks (a removal the route refuses, e.g. its image could not be read,
 * leaves the stored clicks in place).
 */
export interface ViewSave {
  answer: ViewClickAnswer;
  removal: boolean;
}

/**
 * A detection reply's `clicks_ignored`: the sentence saying why the stored clicks were not
 * used (the model folder's inputs.mat was made by an older PIVTOOLs or is damaged, and the
 * detection replaces it), or null when they were. Anything else is a broken reply and throws.
 */
export function readClicksIgnored(value: unknown, where: string): string | null {
  if (value === null || typeof value === 'string') return value;
  throw new Error(`${where}: clicks_ignored is ${JSON.stringify(value)}, not a sentence or null`);
}

/** A snap of a click to the datum view's nearest labelled dot (`snapped` false on a view that needs clicks). */
export interface SnapAnswer {
  snapped: boolean;
  snapped_x: number;
  snapped_y: number;
  status: ViewStatus;
  reason: string;
  grid_col?: number;
  grid_row?: number;
  lattice?: string | null;
  level?: number | null;
}

/** One (camera, view) row of the detection status list. */
export interface ViewState {
  camera: number;
  /** 1-based view (frame) number. */
  frame: number;
  status: ViewStatus;
  reason: string;
  nPoints: number;
}

/** The key of a (camera, view) pair in maps and sets. */
export const viewKey = (camera: number, frame: number): string => `${camera}:${frame}`;

const STATUSES: readonly ViewStatus[] = ['ok', 'needs_clicks', 'refused'];

/** A route's status field as a view status; anything else is a broken reply and throws. */
export function readViewStatus(value: unknown, where: string): ViewStatus {
  if (STATUSES.includes(value as ViewStatus)) return value as ViewStatus;
  throw new Error(`${where}: detection status is ${JSON.stringify(value)}, not ok, needs_clicks or refused`);
}

/** The stored record of a (camera, view), if any. */
export function storedRecord(stored: StoredClicks, camera: number, frame: number): ClickRecord | null {
  return stored[String(camera)]?.[String(frame)] ?? null;
}

/** The request a stored record was made from (its pixels; the origin's level on a stepped board). */
export function requestFromRecord(record: ClickRecord, stepped: boolean): ClickRequest {
  const level = record.origin.level;
  if (stepped && level !== 0 && level !== 1) {
    throw new Error(`the stored origin click has level ${JSON.stringify(level)}, not 0 or 1`);
  }
  return {
    origin: stepped ? { px: record.origin.px, level: level as BoardLevel } : { px: record.origin.px },
    x_axis: { px: record.x_axis.px },
    y_axis: { px: record.y_axis.px },
    origin_mm: record.origin_mm,
  };
}

/** A saved model's world frame (`world_frame` of `GET /calibration/model`). */
export interface WorldFramePayload {
  /** clicks | fiducials | image | scale_factor. */
  mode: string;
  /** Pixels on camera 1's datum view of the origin and of a point along +X and +Y; null when not drawn. */
  origin: Pixel | null;
  x_axis: Pixel | null;
  y_axis: Pixel | null;
  /** Why the three pixels are null, when they are. */
  arrows_note: string;
  /** World X, Y (mm) of the origin. */
  origin_mm: Pixel;
}
