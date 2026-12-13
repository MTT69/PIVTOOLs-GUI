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
 * A ChArUco board's corner ids label every view, so its clicks are taken on camera 1's datum view
 * only, where they set the world frame in place of the image-anchored default; each snaps to a
 * corner and is stored with the corner's id.
 *
 * A dot-board stereo pair matches its two cameras dot for dot by their labels. At a view the pair
 * is tied at (flat: every view both cameras detect; stepped: the datum view), a camera labelled
 * by its clicks counts its labels from its own clicked origin, so the user clicks the same origin,
 * +X and +Y dots in both cameras there, and the backend ties the two cameras' labels by them.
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

/**
 * One view's clicks in a click save, or null to remove its stored ones. A save names one view, or
 * both cameras of a stereo pair at a view where the same three dots are clicked in both: one
 * request, since each save answers the detection stamp the next one echoes.
 */
export interface ViewClickEntry {
  camera: number;
  /** 1-based view (frame) number. */
  frame: number;
  request: ClickRequest | null;
}

/** The `clicks` of a click save naming `entries`. */
export function clicksBody(entries: readonly ViewClickEntry[]): ClicksBody {
  const body: ClicksBody = {};
  for (const e of entries) (body[String(e.camera)] ??= {})[String(e.frame)] = e.request;
  return body;
}

/** Each entry's answer in a click save reply's `views`, in the entries' order; undefined where it has none. */
export function viewAnswers(views: unknown, entries: readonly ViewClickEntry[]): (ViewClickAnswer | undefined)[] {
  const byCamera = views as Record<string, Record<string, ViewClickAnswer> | undefined> | null | undefined;
  return entries.map((e) => byCamera?.[String(e.camera)]?.[String(e.frame)]);
}

/** Every entry's answer of a save that wrote; a view the reply does not answer throws naming it and the route. */
export function requireViewAnswers(
  answers: readonly (ViewClickAnswer | undefined)[], entries: readonly ViewClickEntry[], route: string,
): ViewClickAnswer[] {
  return entries.map((e, i) => {
    const a = answers[i];
    if (!a) throw new Error(`${route} answered nothing for camera ${e.camera}, view ${e.frame}`);
    return a;
  });
}

/** One stored click on a dot board: its pixel and the drawing label of the dot it snapped to. */
export interface DotClickLabel {
  px: Pixel;
  index: [number, number];
  lattice: string | null;
  level: number | null;
}

/** One stored click on a ChArUco board: its pixel and the id of the corner it snapped to. */
export interface CornerClickLabel {
  px: Pixel;
  corner_id: number;
}

/** One stored click: its pixel and the label of the point it snapped to. */
export type ClickLabel = DotClickLabel | CornerClickLabel;

/** A stored click record whose three clicks carry `L` labels. */
interface ClickRecordOf<L extends ClickLabel> {
  origin: L;
  x_axis: L;
  y_axis: L;
  origin_mm: Pixel | null;
}

/**
 * A stored click record (inputs.mat), as the model and restore routes return it: on a dot board
 * each click carries its dot's drawing label, on a ChArUco board its corner's id.
 */
export type ClickRecord = ClickRecordOf<DotClickLabel> | ClickRecordOf<CornerClickLabel>;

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

/**
 * A snap of a click to a labelled view's nearest point (`snapped` false on a view that needs
 * clicks): a dot, or on a ChArUco board a corner. `corner_id` is the corner's id on a ChArUco
 * board and null on a dot board; `lattice` and `level` are null on a ChArUco board.
 */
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
  corner_id?: number | null;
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

/**
 * One camera's labelled views in the detection's status rows: what the viewer counts beside Show
 * Overlay. Read from the rows, which hold every view at once, not from the overlays loaded so far
 * (a stepped board loads each pose's dots as it is shown).
 */
export function labelledViewCount(views: readonly ViewState[], camera: number): number {
  return views.filter((v) => v.camera === camera && v.status === 'ok').length;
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
  // A ChArUco corner has no level; a stepped board is a dot board.
  const level = 'level' in record.origin ? record.origin.level : null;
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

/**
 * A saved model's world frame (`world_frame` of `GET /calibration/model`). `image_used` says
 * whether the frame was set on a calibration image: when it was, `datum_frame` (1-based) and
 * `datum_camera` name that view, as the record stamped it; when it was not (a scale factor made
 * without images), both are null. Every board model's frame was set on an image.
 */
export type WorldFramePayload = {
  /** clicks | fiducials | image | scale_factor. */
  mode: string;
  /** Pixels on the datum view of the origin and of a point along +X and +Y; null when not drawn. */
  origin: Pixel | null;
  x_axis: Pixel | null;
  y_axis: Pixel | null;
  /** Why the three pixels are null, when they are. */
  arrows_note: string;
  /** World X, Y (mm) of the origin. */
  origin_mm: Pixel;
} & (
  | { image_used: true; datum_frame: number; datum_camera: number }
  | { image_used: false; datum_frame: null; datum_camera: null }
);

/** Whether `v` is an [X, Y] pair of finite numbers. */
function isPixel(v: unknown): v is Pixel {
  return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/** A reply's [X, Y] pair or null; anything else is a broken reply and throws naming `where`. */
export function readPixelOrNull(value: unknown, where: string): Pixel | null {
  if (value === null) return null;
  if (isPixel(value)) return value;
  throw new Error(`${where} is ${JSON.stringify(value)}, not [X, Y] or null`);
}

/** A model reply's `world_frame`, checked field by field; anything else throws naming the field. */
export function readWorldFrame(value: unknown, where: string): WorldFramePayload {
  const w = value as Record<string, unknown> | null;
  if (!w || typeof w !== 'object') throw new Error(`${where} is ${JSON.stringify(value)}, not a world frame`);
  if (typeof w.mode !== 'string') throw new Error(`${where}.mode is ${JSON.stringify(w.mode)}, not a frame source`);
  if (typeof w.arrows_note !== 'string') {
    throw new Error(`${where}.arrows_note is ${JSON.stringify(w.arrows_note)}, not a sentence`);
  }
  if (!isPixel(w.origin_mm)) throw new Error(`${where}.origin_mm is ${JSON.stringify(w.origin_mm)}, not [X, Y]`);
  if (typeof w.image_used !== 'boolean') {
    throw new Error(`${where}.image_used is ${JSON.stringify(w.image_used)}, not true or false`);
  }
  const common = {
    mode: w.mode,
    origin: readPixelOrNull(w.origin, `${where}.origin`),
    x_axis: readPixelOrNull(w.x_axis, `${where}.x_axis`),
    y_axis: readPixelOrNull(w.y_axis, `${where}.y_axis`),
    arrows_note: w.arrows_note,
    origin_mm: w.origin_mm,
  };
  if (!w.image_used) {
    for (const key of ['datum_frame', 'datum_camera'] as const) {
      if (w[key] !== null) {
        throw new Error(`${where}.${key} is ${JSON.stringify(w[key])} for a frame set on no image, not null`);
      }
    }
    return { ...common, image_used: false, datum_frame: null, datum_camera: null };
  }
  const datumNumber = (key: 'datum_frame' | 'datum_camera'): number => {
    const v = w[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) {
      throw new Error(`${where}.${key} is ${JSON.stringify(v)}, not a 1-based number: the record does not say where its frame was set`);
    }
    return v;
  };
  return {
    ...common, image_used: true, datum_frame: datumNumber('datum_frame'), datum_camera: datumNumber('datum_camera'),
  };
}

/**
 * A stepped reply's `n_fit_views` (`{"<camera>": count}`): per camera, the poses a fit of the
 * sequence fits, the count the few-view k2 rule reads. Every camera must have one.
 */
export function readFitViewCounts(value: unknown, cameras: readonly number[], where: string): Record<number, number> {
  const raw = value as Record<string, unknown> | null | undefined;
  const out: Record<number, number> = {};
  for (const cam of cameras) {
    const n = raw?.[String(cam)];
    if (typeof n !== 'number' || !Number.isInteger(n)) {
      throw new Error(`${where}: camera ${cam}'s n_fit_views is ${JSON.stringify(n)}, not a count`);
    }
    out[cam] = n;
  }
  return out;
}

/** A reply's whole-number field at least `min`, or a throw naming it. */
function readWhole(value: unknown, field: string, min: number, where: string): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= min) return value;
  throw new Error(`${where}: ${field} is ${JSON.stringify(value)}, not a whole number from ${min}`);
}

/** A reply's reason text (`field`), which the GUI shows inside its own sentence; anything but non-empty text throws naming it. */
export function readReasonText(value: unknown, field: string, where: string): string {
  if (typeof value === 'string' && value !== '') return value;
  throw new Error(`${where}: ${field} is ${JSON.stringify(value)}, not a reason`);
}

/** One pose of a stepped sequence (`_summarize_sequence`): its status row, and its dots on the near and far levels. */
export interface PoseSummary {
  view: ViewState;
  nNear: number;
  nFar: number;
}

/**
 * One pose summary of a stepped detect or restore reply (`poses[camera][i]`), every field
 * checked: a missing or malformed one throws naming it, the camera and the view.
 */
export function readPoseSummary(value: unknown, camera: number, where: string): PoseSummary {
  const p = (value ?? {}) as Record<string, unknown>;
  const frame = readWhole(p.frame_idx, 'a pose\'s frame_idx', 1, `${where}: camera ${camera}`);
  const at = `${where}: camera ${camera}, view ${frame}`;
  if (typeof p.reason !== 'string') throw new Error(`${at}: reason is ${JSON.stringify(p.reason)}, not text`);
  return {
    view: {
      camera, frame,
      status: readViewStatus(p.status, at),
      reason: p.reason,
      nPoints: readWhole(p.n_points, 'n_points', 0, at),
    },
    nNear: readWhole(p.n_near, 'n_near', 0, at),
    nFar: readWhole(p.n_far, 'n_far', 0, at),
  };
}

/** A stepped sequence's datum view (`datum_frame_idx`), the view its datum snaps and fits use. */
export function readSequenceDatum(value: unknown, where: string): number {
  return readWhole(value, 'datum_frame_idx', 1, where);
}

/**
 * Why a stepped sequence cannot take datum clicks or a fit: it was detected with another datum
 * view than the form's Datum view (snaps and fits use the sequence's). Null when they agree.
 */
export function steppedDatumMoved(sequenceDatum: number | null, datumFrame: number | null): string | null {
  if (sequenceDatum == null || datumFrame == null || sequenceDatum === datumFrame) return null;
  return `The detections were made with view ${sequenceDatum} as the datum view, but the Datum view is now view `
    + `${datumFrame}. Detect again before clicking the datum view or calibrating.`;
}

/** A stepped sequence's id (`sequence_id`), which its snaps, pose reads and fit name. */
export function readSequenceId(value: unknown, where: string): string {
  if (typeof value === 'string' && value !== '') return value;
  throw new Error(`${where}: sequence_id is ${JSON.stringify(value)}, not a sequence id`);
}
