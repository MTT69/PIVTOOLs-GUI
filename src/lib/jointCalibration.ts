/**
 * The multi-camera (joint) solve's routes as the Planar tab reads them. Pure module.
 *
 * A rig of two or more cameras on a dot, ChArUco or stepped board is solved jointly: every camera
 * is tied to one shared board through a global dot (or corner) index (on a stepped board, each
 * dot's index within its own level's lattice). Each (camera, image) is labelled
 * one of five ways: by the board's own fiducials or corner ids, by three clicks on the datum
 * image of the rig's lowest-numbered camera (which then set the world frame), by a pairing with an image already labelled
 * (the same three dots clicked in both: a tie), by three clicks and the typed board index of the
 * clicked origin dot (a placement), or not at all (skipped, or still waiting). The user picks
 * which image to tie or place, in any order, and the partner of each tie from the images the
 * backend lists as labelled now (`candidates`).
 *
 * Every reader checks the reply field by field and throws an error naming the route and the
 * field, so a broken reply is shown, never read as a default.
 */

import { backendError } from '@/lib/api';
import type { BoardBlock } from '@/lib/calibrationBoard';
import {
  type LevelledDots, type ViewOverlay, levelledDots, oneLevelDots, unknownLevelDots, withFiducials,
} from '@/lib/boardOverlay';
import { type ClickRecord, type Pixel, type ViewStatus, readClicksIgnored, readPixelOrNull, readViewStatus } from '@/lib/calibrationClicks';
import { type CameraPxPerMm, readPxPerMm } from '@/lib/pxPerMm';

/** The fewest cameras a joint solve ties together. */
export const JOINT_MIN_CAMERAS = 2;

/**
 * Whether the Planar tab solves the rig jointly: two or more cameras on any board (dot, ChArUco
 * or stepped). A single camera is calibrated on its own.
 */
export function isJointRig(board: BoardBlock | null, cameraCount: number): boolean {
  return board != null && cameraCount >= JOINT_MIN_CAMERAS;
}

/**
 * Why the multi-camera solve on a stepped board takes only the pinhole model (the backend refuses
 * the polynomial there by the same reason).
 */
export const STEPPED_JOINT_PINHOLE_ONLY = 'A stepped board on two or more cameras is calibrated with the pinhole model '
  + 'only: the multi-camera polynomial maps one plane per camera, and a stepped board\'s dots lie on two levels.';

/** How an image of the rig got its global labels. */
export type LabelledBy = 'fiducials' | 'datum_clicks' | 'pairing' | 'placed' | 'skipped' | 'unlabelled';
const LABELLED_BY: readonly LabelledBy[] = ['fiducials', 'datum_clicks', 'pairing', 'placed', 'skipped', 'unlabelled'];

/** A (camera, 1-based frame) pair naming one image of the rig. */
export type ImageRef = [number, number];

/** The text naming an image of the rig. */
export const imageRefText = ([camera, frame]: ImageRef): string => `camera ${camera} image ${frame}`;

/**
 * A dot's board index counted from the world origin dot: the column along +X and the row along
 * +Y, in whole board pitches (on a stepped board, within the dot's own level lattice).
 */
export type BoardIndex = [number, number];

/** One (camera, image) of a resolve_grid reply. */
export interface JointImage {
  camera: number;
  /** 1-based image (frame) number: the board position. */
  frame: number;
  /** The detection's own outcome for the image, before any pairing. */
  status: ViewStatus;
  labelledBy: LabelledBy;
  /** The image a pairing tied this one to, null when it is not tied by a pairing. */
  partner: ImageRef | null;
  /** Whether the pairing is a moved-board link: the partner is at another board position (image number), any camera. */
  movedBoard: boolean;
  n: number;
  points: Pixel[];
  /** Per point, its global (gx, gy) index; null while the image is not labelled. */
  globalIndex: [number, number][] | null;
  /**
   * What the viewers draw over the image: its points, by level and lattice once labelled on a
   * stepped board (levels not known before; one level on a flat board), meshed by their global indices once labelled; and the
   * fiducials its detection read, with what labelled the detection.
   */
  overlay: ViewOverlay;
  /** Why the image is not labelled or not usable, null when there is nothing to say. */
  reason: string | null;
  /** Whether the image waits for a tie or a placement: nothing labels it and it is not skipped. */
  needsTie: boolean;
  /** Every image labelled now that it can be tied to (any camera, any board position); empty unless `needsTie`. */
  candidates: ImageRef[];
}

/** A resolve_grid reply that succeeded. */
export interface JointResolve {
  images: JointImage[];
  /** Whole-rig problems the resolve found (the overlay still shows the dots). */
  errors: string[];
  /** Why a Detect did not use the stored joint inputs, null when it did (`readClicksIgnored`). */
  clicksIgnored: string | null;
  /**
   * Why the detections were not saved (a read-only source), null when they were. Ties,
   * placements, skips and Calibrate read the saved detections, so each is refused until they are.
   */
  persistSkipped: string | null;
}

/** What a resolve_grid call answered (it reads saved detections and detects nothing). */
export type JointResolveAnswer =
  | { kind: 'resolved'; resolve: JointResolve }
  /** Nothing is detected yet: quiet, the Detect button is the remedy. */
  | { kind: 'not_detected' }
  /**
   * The detections were saved under other settings: `staleReason` is the full
   * sentence saying what changed, shown as it is. Detect refreshes them.
   */
  | { kind: 'stale'; staleReason: string }
  | { kind: 'failed'; error: string };

/** The reason a resolve answers when nothing is detected yet. */
const NO_CACHED_DETECTIONS = 'no_cached_detections';
/** The reason a resolve answers when the saved detections were made under other settings. */
const STALE_DETECTIONS = 'stale_detections';

const RESOLVE = 'resolve_grid';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function wholeNumber(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a whole number`);
  return v;
}

function flag(v: unknown, where: string): boolean {
  if (typeof v !== 'boolean') throw new Error(`${where} is ${JSON.stringify(v)}, not true or false`);
  return v;
}

function imageRef(v: unknown, where: string): ImageRef {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((x) => typeof x === 'number' && Number.isInteger(x))) {
    throw new Error(`${where} is ${JSON.stringify(v)}, not [camera, image]`);
  }
  return [v[0], v[1]];
}

function imageRefOrNull(v: unknown, where: string): ImageRef | null {
  return v === null ? null : imageRef(v, where);
}

function pairList(v: unknown, where: string): [number, number][] {
  if (!Array.isArray(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a list of pairs`);
  return v.map((p, i) => {
    const read = readPixelOrNull(p, `${where}[${i}]`);
    if (read === null) throw new Error(`${where}[${i}] is null, not a pair`);
    return read;
  });
}

function labelledBy(v: unknown, where: string): LabelledBy {
  if (LABELLED_BY.includes(v as LabelledBy)) return v as LabelledBy;
  throw new Error(`${where} is ${JSON.stringify(v)}, not one of ${LABELLED_BY.join(', ')}`);
}

/** The text of a field that is a sentence or null. */
function textOrNull(v: unknown, where: string): string | null {
  if (v === null || typeof v === 'string') return v;
  throw new Error(`${where} is ${JSON.stringify(v)}, not a sentence or null`);
}

/** The lattice names of a stepped board's dots: its two lattices share drawing indices (i, j). */
const LATTICE_NAMES = ['A', 'B'];

/**
 * An image's points as the viewers draw them, from its `levels` and `lattices`. On a flat board
 * both are null and the image is one level. On a stepped board an image not placed has both null
 * and its levels are not known (drawn grey); a placed one has each dot's level and lattice name,
 * row-aligned with its points and global indices. Levels on a flat board, a placed stepped image
 * without them, one without the other, a length that differs from the points, or an unknown level
 * or lattice throws naming it.
 */
function readLevelled(
  v: Record<string, unknown>, at: string, points: Pixel[], globalIndex: [number, number][] | null, stepped: boolean,
): LevelledDots {
  for (const key of ['levels', 'lattices']) {
    if (!(key in v)) throw new Error(`${at}: the image carries no ${key}`);
  }
  const none = v.levels === null && v.lattices === null;
  if (!stepped) {
    if (!none) throw new Error(`${at}: levels ${JSON.stringify(v.levels)} and lattices ${JSON.stringify(v.lattices)} on a flat board`);
    return oneLevelDots(points, globalIndex);
  }
  if (globalIndex === null) {
    if (none) return unknownLevelDots(points);
    throw new Error(`${at}: levels ${JSON.stringify(v.levels)} and lattices ${JSON.stringify(v.lattices)} on an image not placed`);
  }
  if (none) throw new Error(`${at}: placed on a stepped board, but carries no levels or lattices`);
  const dots = levelledDots(points, globalIndex, v.lattices, v.levels, at);
  dots.lattice.forEach((l, k) => {
    if (!LATTICE_NAMES.includes(l)) throw new Error(`${at}: lattices[${k}] is ${JSON.stringify(l)}, not ${LATTICE_NAMES.join(' or ')}`);
  });
  return dots;
}

function readJointImage(v: unknown, i: number, stepped: boolean): JointImage {
  const where = `${RESOLVE}: images[${i}]`;
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not an image`);
  const camera = wholeNumber(v.camera, `${where}.camera`);
  const frame = wholeNumber(v.frame, `${where}.frame`);
  const at = `${RESOLVE}: camera ${camera}, image ${frame}`;
  const points = pairList(v.points, `${at}: points`);
  const globalIndex = v.global_index === null ? null : pairList(v.global_index, `${at}: global_index`);
  if (globalIndex !== null && globalIndex.length !== points.length) {
    throw new Error(`${at} has ${globalIndex.length} global indices for ${points.length} points`);
  }
  if (!Array.isArray(v.candidates)) throw new Error(`${at}: candidates is ${JSON.stringify(v.candidates)}, not a list`);
  return {
    camera,
    frame,
    status: readViewStatus(v.status, at),
    labelledBy: labelledBy(v.labelled_by, `${at}: labelled_by`),
    partner: imageRefOrNull(v.partner, `${at}: partner`),
    movedBoard: flag(v.moved_board, `${at}: moved_board`),
    n: wholeNumber(v.n, `${at}: n`),
    points,
    globalIndex,
    overlay: withFiducials(readLevelled(v, at, points, globalIndex, stepped), v, at),
    reason: textOrNull(v.reason, `${at}: reason`),
    needsTie: flag(v.needs_tie, `${at}: needs_tie`),
    candidates: v.candidates.map((c, k) => imageRef(c, `${at}: candidates[${k}]`)),
  };
}

/**
 * A resolve_grid reply, or a completed joint/detect job's, which carries the same for the
 * detections it made. A read that found nothing detected answers `not_detected`; one that found detections saved under other settings answers `stale` with the backend's
 * sentence (`stale_reason`; one without a sentence throws naming it); any other
 * `success: false` names its error. A success carries every image (each with whether
 * it waits for a tie and its candidate partners), the errors list and why the detections were
 * not saved (`persist_skipped`, null when they were); a reply missing one of them throws naming
 * the field. `stepped` says the rig's board is a stepped one, whose images carry levels once
 * placed (the reply does not name the board).
 */
export function readJointResolve(data: unknown, stepped: boolean): JointResolveAnswer {
  if (!isRecord(data)) throw new Error(`${RESOLVE} answered ${JSON.stringify(data)}, not a reply`);
  const success = flag(data.success, `${RESOLVE}: success`);
  if (!success) {
    if (data.reason === NO_CACHED_DETECTIONS) return { kind: 'not_detected' };
    if (data.reason === STALE_DETECTIONS) {
      if (typeof data.stale_reason !== 'string' || data.stale_reason === '') {
        throw new Error(`${RESOLVE} answered ${STALE_DETECTIONS} with stale_reason ${JSON.stringify(data.stale_reason)}, not a sentence`);
      }
      return { kind: 'stale', staleReason: data.stale_reason };
    }
    if (typeof data.error !== 'string' || data.error === '') {
      throw new Error(`${RESOLVE} answered success false with neither an error nor a reason (${JSON.stringify(data.reason)})`);
    }
    return { kind: 'failed', error: data.error };
  }
  if (!Array.isArray(data.images)) throw new Error(`${RESOLVE}: images is ${JSON.stringify(data.images)}, not a list`);
  if (!Array.isArray(data.errors) || !data.errors.every((e) => typeof e === 'string')) {
    throw new Error(`${RESOLVE}: errors is ${JSON.stringify(data.errors)}, not a list of sentences`);
  }
  if (!('persist_skipped' in data)) throw new Error(`${RESOLVE}: the reply carries no persist_skipped`);
  return {
    kind: 'resolved',
    resolve: {
      images: data.images.map((im, i) => readJointImage(im, i, stepped)),
      errors: data.errors,
      clicksIgnored: readClicksIgnored(data.clicks_ignored, RESOLVE),
      persistSkipped: textOrNull(data.persist_skipped, `${RESOLVE}: persist_skipped`),
    },
  };
}

/**
 * The reply of a joint write (`joint/datum/save`, `joint/skip`, `joint/pairing/save`,
 * `joint/pairing/remove`, `joint/placement/save`, `joint/placement/remove`): nothing on success;
 * a refusal throws its sentence, and a reply that is neither throws naming the route.
 */
export function readJointWrite(data: unknown, route: string): void {
  const success = isRecord(data) ? data.success : undefined;
  if (success === true) return;
  if (success === false) throw new Error(backendError((data as Record<string, unknown>).error, `${route} answered success false`));
  throw new Error(`${route}'s success is ${JSON.stringify(success)}, not true or false`);
}

/** How an image is labelled when it enters the solve: every way but skipped or not labelled. */
const LABELS_THE_IMAGE: readonly LabelledBy[] = ['fiducials', 'datum_clicks', 'pairing', 'placed'];

/** Per camera, the images of a resolve that enter the solve labelled (the few-view k2 rule's count). */
export function labelledImageCounts(images: readonly JointImage[]): Record<number, number> {
  const out: Record<number, number> = {};
  for (const im of images) {
    if (LABELS_THE_IMAGE.includes(im.labelledBy)) out[im.camera] = (out[im.camera] ?? 0) + 1;
  }
  return out;
}

/**
 * One camera's images as the viewers draw them, by 1-based frame: every image, so one with no
 * points still says its state (refused, needs clicks).
 */
export function jointOverlay(images: readonly JointImage[], camera: number): Record<number, ViewOverlay> {
  const out: Record<number, ViewOverlay> = {};
  for (const im of images) {
    if (im.camera === camera) out[im.frame] = im.overlay;
  }
  return out;
}

/**
 * The text of how an image was labelled, for the status lists and the results table. `placedAt`
 * is a placed image's stored board index, null where none is stored for it.
 */
export function labelledByText(labelled: LabelledBy, partner: ImageRef | null, placedAt: BoardIndex | null): string {
  switch (labelled) {
    case 'fiducials': return 'fiducials';
    case 'datum_clicks': return 'datum clicks';
    case 'pairing': return partner ? `tied to ${imageRefText(partner)}` : 'tied by a pairing';
    case 'placed': return placedAt ? `placed at column ${placedAt[0]}, row ${placedAt[1]}` : 'placed by its board index';
    case 'skipped': return 'skipped';
    case 'unlabelled': return 'not labelled';
  }
}

// ---------- The saved joint model (GET /calibration/joint/model) ----------

const MODEL = 'joint/model';

/** Why cameras solved together take no typed depths: their polynomial maps one plane per camera. */
export const MOVED_JOINT_PINHOLE_ONLY = 'With several cameras, a board moved to typed depths takes the pinhole only. '
  + 'Choose the pinhole, or clear the depths.';

/** A pinhole camera's distortion holds at least k1, k2, p1, p2. */
const DIST_MIN_TERMS = 4;
/** The cubic image-to-world polynomial has ten terms per axis. */
const POLY_TERMS = 10;

/** One image of the saved joint solve, as the results table shows it. */
export interface JointModelImage {
  camera: number;
  frame: number;
  labelledBy: LabelledBy;
  partner: ImageRef | null;
  movedBoard: boolean;
  /** Dots (or corners) the image gave the solve. */
  n: number;
  /** The image's reprojection RMS in px (pinhole); null for a polynomial solve or an image outside the solve. */
  rmsPx: number | null;
  /** The image's in-plane fit RMS in mm (polynomial); null for a pinhole solve or an image outside the solve. */
  rmsMm: number | null;
  /** Why the image is left out of the solve, null when it is in it. */
  reason: string | null;
}

/** A model row's residual: a finite number, or null where the solve gives none. */
function residualOrNull(v: unknown, where: string): number | null {
  if (v === null) return null;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a number or null`);
  return v;
}

function readModelImage(v: unknown, i: number): JointModelImage {
  const where = `${MODEL}: images[${i}]`;
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not an image`);
  const camera = wholeNumber(v.camera, `${where}.camera`);
  const frame = wholeNumber(v.frame, `${where}.frame`);
  const at = `${MODEL}: camera ${camera}, image ${frame}`;
  return {
    camera,
    frame,
    labelledBy: labelledBy(v.labelled_by, `${at}: labelled_by`),
    partner: imageRefOrNull(v.partner, `${at}: partner`),
    movedBoard: flag(v.moved_board, `${at}: moved_board`),
    n: wholeNumber(v.n, `${at}: n`),
    rmsPx: residualOrNull(v.rms_px, `${at}: rms_px`),
    rmsMm: residualOrNull(v.rms_mm, `${at}: rms_mm`),
    reason: textOrNull(v.reason, `${at}: reason`),
  };
}

/**
 * Pose-diversity diagnostic from the joint pinhole solve (a detector, not a grade). Every
 * pinhole joint model carries it; a polynomial one has no poses and none. Metric maps are keyed
 * by camera number as a string; NaN arrives as null.
 */
export interface JointPoseDiversity {
  degenerate: boolean;
  cameras: number[];
  flag_low_tilt: Record<string, boolean>;
  flag_single_azimuth: Record<string, boolean>;
  flag_constant_standoff: Record<string, boolean>;
  tilt_deg_median: Record<string, number | null>;
  tilt_anisotropy: Record<string, number | null>;
  standoff_range_fraction: Record<string, number | null>;
  /** [camera, view] pairs whose rms exceeds 2x their camera's median. */
  flagged_views: [number, number][];
  /** Each view's RMS in px, keyed "camera-view"; null where it is not finite. */
  view_rms_px: Record<string, number | null>;
  board_planarity_rms_mm: number | null;
  /** The CLI's plain-text report, verbatim. */
  report: string;
}

/** Per-camera polynomial parameters for the joint results panel (the actual fitted cubic). */
export interface JointPolynomialParams {
  /** 10-term cubic coefficients, basis [1, s, s², s³, t, t², t³, s·t, s²·t, s·t²]. */
  coeffs_x: number[];
  coeffs_y: number[];
  /** Pixel normalisation: s = (x - x0) / sx, t = (y - y0) / sy. */
  x0: number;
  sx: number;
  y0: number;
  sy: number;
  rms_x_mm: number;
  rms_y_mm: number;
  image_width: number;
  image_height: number;
}

/** Per-camera pinhole parameters for the joint results panel (intrinsics + extrinsics). */
export interface JointCameraParams {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** [k1, k2, p1, p2] and k3 when the record holds it. */
  dist: number[];
  image_size: [number, number];
  rms_px: number;
  /** Camera centre in the world/board frame, mm (C = -R^T t). */
  position_mm: [number, number, number];
  /** World->camera orientation, Tait-Bryan euler degrees (cv2.RQDecomp3x3). */
  rotation_deg: [number, number, number];
}

/** What every saved joint model carries. */
interface JointModelBase {
  /** Each camera's image scale on the board plane. */
  px_per_mm: CameraPxPerMm[];
  /** The board the model was solved on (the settings' board backend). */
  board: string;
  /** The cameras of the model, each with its own entry in `per_camera`. */
  cameras: number[];
  /** [camera, 1-based frame] views outside the solve (no detection, or not labelled). */
  excluded_views: ImageRef[];
  /** Every image of the solve with how it was labelled and its residual. */
  images: JointModelImage[];
}

/** A saved pinhole joint model: one released board solved across every camera. */
export interface JointPinholeModel extends JointModelBase {
  model_type: 'pinhole';
  /** The reprojection RMS over every camera, px. */
  rms_px: number;
  n_board_dots: number;
  spacing_mm: number;
  board_release: string;
  per_camera: Record<string, JointCameraParams>;
  /** Pairwise camera-centre distances, keyed "a-b". */
  baselines_mm: Record<string, number>;
  pose_diversity: JointPoseDiversity;
  /** The cameras whose radial k2 the solve held fixed (`fit.fix_k2`, a camera with few labelled images). */
  k2_fixed_cameras: number[];
}

/** A saved polynomial joint model: one per-camera cubic map in the shared global frame. */
export interface JointPolynomialModel extends JointModelBase {
  model_type: 'polynomial';
  per_camera: Record<string, JointPolynomialParams>;
  /** Configured cameras with no saved per-camera record (the model is partial). */
  missing_cameras: number[];
}

/** A saved joint model that exists, as the results card shows it. */
export type JointModel = JointPinholeModel | JointPolynomialModel;

/**
 * The stored datum clicks, the camera they were clicked on (the rig's lowest camera when they
 * were saved) and the 1-based image.
 */
export interface JointDatumClicks {
  camera: number;
  frame: number;
  record: ClickRecord;
}

/** One side of a stored pairing: an image and the three dots clicked on it. */
export interface JointPairingSide {
  camera: number;
  frame: number;
  clicks: ClickRecord;
}

/** A stored pairing: the same three dots clicked on two images, tying one to the other's labels. */
export interface JointPairing {
  a: JointPairingSide;
  b: JointPairingSide;
}

/** A stored placement: three clicks on one image and the board index of its clicked origin dot. */
export interface JointPlacement {
  camera: number;
  frame: number;
  clicks: ClickRecord;
  index: BoardIndex;
}

/** The joint inputs as stored, read from every joint/model reply, model or none. */
export interface JointInputs {
  /** The datum clicks (made on the rig's lowest-numbered camera), null when none are stored. */
  datumClicks: JointDatumClicks | null;
  /** The typed world X, Y (mm) of the origin of a datum without clicks, null when none is stored. */
  originMm: Pixel | null;
  pairings: JointPairing[];
  placements: JointPlacement[];
  /** [camera, 1-based frame] images left out of the solve by the user. */
  skipped: ImageRef[];
}

/** What GET joint/model answered: the stored joint inputs, and the model when one exists. */
export interface JointModelAnswer {
  /** The saved model, null when none is saved or it is refused. */
  model: JointModel | null;
  /** Whether a model is saved (`exists`): a saved model that is refused answers true. */
  exists: boolean;
  /**
   * The reply's `error`, else null: with `exists`, why the saved model cannot be used (made by an
   * older PIVTOOLs, unreadable); without, why there is no model for these settings, a sentence of its own.
   */
  refused: string | null;
  inputs: JointInputs;
  /** Why the stored joint inputs file could not be read (its inputs are then none), else null. */
  inputsError: string | null;
}

/** A stored click record: the three clicks with their pixels, and the origin's world X, Y. */
function readClickRecord(v: unknown, where: string): ClickRecord {
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a click record`);
  for (const role of ['origin', 'x_axis', 'y_axis'] as const) {
    const click = v[role];
    if (!isRecord(click) || readPixelOrNull(click.px, `${where}.${role}.px`) === null) {
      throw new Error(`${where}.${role} is ${JSON.stringify(click)}, not a click with its pixel`);
    }
  }
  readPixelOrNull(v.origin_mm, `${where}.origin_mm`);
  return v as unknown as ClickRecord;
}

/**
 * The stored datum clicks of a joint/model reply: the record, the camera and the image it was
 * clicked on, or null. A record without its camera or image throws naming the field.
 */
function readDatumClicks(v: unknown): JointDatumClicks | null {
  if (v === null) return null;
  const where = `${MODEL}: datum_clicks`;
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a click record or null`);
  if (!('camera' in v)) throw new Error(`${where} carries no camera`);
  const camera = wholeNumber(v.camera, `${where}.camera`);
  if (camera < 1) throw new Error(`${where}.camera is ${camera}, not a camera number`);
  const frame = wholeNumber(v.frame, `${where}.frame`);
  if (frame < 1) throw new Error(`${where}.frame is ${frame}, not a 1-based image number`);
  return { camera, frame, record: readClickRecord(v, where) };
}

function readPairingSide(v: unknown, where: string): JointPairingSide {
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not {camera, frame, clicks}`);
  return {
    camera: wholeNumber(v.camera, `${where}.camera`),
    frame: wholeNumber(v.frame, `${where}.frame`),
    clicks: readClickRecord(v.clicks, `${where}.clicks`),
  };
}

function readPairings(v: unknown): JointPairing[] {
  const where = `${MODEL}: pairings`;
  if (!Array.isArray(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a list`);
  return v.map((p, i) => {
    if (!isRecord(p)) throw new Error(`${where}[${i}] is ${JSON.stringify(p)}, not {a, b}`);
    return { a: readPairingSide(p.a, `${where}[${i}].a`), b: readPairingSide(p.b, `${where}[${i}].b`) };
  });
}

function readPlacements(v: unknown): JointPlacement[] {
  const where = `${MODEL}: placements`;
  if (!Array.isArray(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a list`);
  return v.map((p, i) => {
    const at = `${where}[${i}]`;
    if (!isRecord(p)) throw new Error(`${at} is ${JSON.stringify(p)}, not {camera, frame, clicks, index}`);
    const index = p.index;
    if (!Array.isArray(index) || index.length !== 2 || !index.every((x) => typeof x === 'number' && Number.isInteger(x))) {
      throw new Error(`${at}.index is ${JSON.stringify(index)}, not [column, row]`);
    }
    return {
      camera: wholeNumber(p.camera, `${at}.camera`),
      frame: wholeNumber(p.frame, `${at}.frame`),
      clicks: readClickRecord(p.clicks, `${at}.clicks`),
      index: [index[0], index[1]],
    };
  });
}

/** The stored placement of an image, null when it has none. */
export function placementAt(placements: readonly JointPlacement[], camera: number, frame: number): JointPlacement | null {
  return placements.find((p) => p.camera === camera && p.frame === frame) ?? null;
}

/** The two images a stored pairing ties. */
export function pairingImages(p: JointPairing): [ImageRef, ImageRef] {
  return [[p.a.camera, p.a.frame], [p.b.camera, p.b.frame]];
}

function readSkipped(v: unknown): ImageRef[] {
  const where = `${MODEL}: skipped`;
  if (!Array.isArray(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a list of [camera, image]`);
  return v.map((s, i) => imageRef(s, `${where}[${i}]`));
}

/** A finite number, or throw naming where. */
function finite(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a number`);
  return v;
}

/** A finite number or null (a non-finite metric), or throw naming where. */
function finiteOrNull(v: unknown, where: string): number | null {
  return v === null ? null : finite(v, where);
}

/** A non-empty sentence, or throw naming where. */
function text(v: unknown, where: string): string {
  if (typeof v !== 'string' || v === '') throw new Error(`${where} is ${JSON.stringify(v)}, not text`);
  return v;
}

/** A list of `n` finite numbers (`n` null: any length), or throw naming where. */
function numbers(v: unknown, where: string, n: number | null = null): number[] {
  if (!Array.isArray(v) || (n !== null && v.length !== n)) {
    throw new Error(`${where} is ${JSON.stringify(v)}, not ${n === null ? 'a list of' : n} numbers`);
  }
  return v.map((x, i) => finite(x, `${where}[${i}]`));
}

/** A list of whole numbers, or throw naming where. */
function wholeNumbers(v: unknown, where: string): number[] {
  if (!Array.isArray(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a list of whole numbers`);
  return v.map((x, i) => wholeNumber(x, `${where}[${i}]`));
}

/** A record keyed by text whose every value `read` accepts, or throw naming where. */
function keyed<T>(v: unknown, where: string, read: (x: unknown, at: string) => T): Record<string, T> {
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a table`);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, read(x, `${where}.${k}`)]));
}

function readCameraParams(v: unknown, where: string): JointCameraParams {
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a camera's pinhole parameters`);
  const dist = numbers(v.dist, `${where}.dist`);
  if (dist.length < DIST_MIN_TERMS) throw new Error(`${where}.dist has ${dist.length} terms, not k1, k2, p1, p2`);
  const [w, h] = numbers(v.image_size, `${where}.image_size`, 2);
  const [px, py, pz] = numbers(v.position_mm, `${where}.position_mm`, 3);
  const [rx, ry, rz] = numbers(v.rotation_deg, `${where}.rotation_deg`, 3);
  return {
    fx: finite(v.fx, `${where}.fx`),
    fy: finite(v.fy, `${where}.fy`),
    cx: finite(v.cx, `${where}.cx`),
    cy: finite(v.cy, `${where}.cy`),
    dist,
    image_size: [w, h],
    rms_px: finite(v.rms_px, `${where}.rms_px`),
    position_mm: [px, py, pz],
    rotation_deg: [rx, ry, rz],
  };
}

function readPolynomialParams(v: unknown, where: string): JointPolynomialParams {
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a camera's polynomial`);
  return {
    coeffs_x: numbers(v.coeffs_x, `${where}.coeffs_x`, POLY_TERMS),
    coeffs_y: numbers(v.coeffs_y, `${where}.coeffs_y`, POLY_TERMS),
    x0: finite(v.x0, `${where}.x0`),
    sx: finite(v.sx, `${where}.sx`),
    y0: finite(v.y0, `${where}.y0`),
    sy: finite(v.sy, `${where}.sy`),
    rms_x_mm: finite(v.rms_x_mm, `${where}.rms_x_mm`),
    rms_y_mm: finite(v.rms_y_mm, `${where}.rms_y_mm`),
    image_width: wholeNumber(v.image_width, `${where}.image_width`),
    image_height: wholeNumber(v.image_height, `${where}.image_height`),
  };
}

function readPoseDiversity(v: unknown, where: string): JointPoseDiversity {
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not the pose-diversity diagnostic`);
  if (!Array.isArray(v.flagged_views)) throw new Error(`${where}.flagged_views is ${JSON.stringify(v.flagged_views)}, not a list`);
  return {
    degenerate: flag(v.degenerate, `${where}.degenerate`),
    cameras: wholeNumbers(v.cameras, `${where}.cameras`),
    flag_low_tilt: keyed(v.flag_low_tilt, `${where}.flag_low_tilt`, flag),
    flag_single_azimuth: keyed(v.flag_single_azimuth, `${where}.flag_single_azimuth`, flag),
    flag_constant_standoff: keyed(v.flag_constant_standoff, `${where}.flag_constant_standoff`, flag),
    tilt_deg_median: keyed(v.tilt_deg_median, `${where}.tilt_deg_median`, finiteOrNull),
    tilt_anisotropy: keyed(v.tilt_anisotropy, `${where}.tilt_anisotropy`, finiteOrNull),
    standoff_range_fraction: keyed(v.standoff_range_fraction, `${where}.standoff_range_fraction`, finiteOrNull),
    flagged_views: v.flagged_views.map((f, i) => imageRef(f, `${where}.flagged_views[${i}]`)),
    view_rms_px: keyed(v.view_rms_px, `${where}.view_rms_px`, finiteOrNull),
    board_planarity_rms_mm: finiteOrNull(v.board_planarity_rms_mm, `${where}.board_planarity_rms_mm`),
    report: text(v.report, `${where}.report`),
  };
}

/** Each camera's entry of `per_camera`, read by `read`; a camera of the model without one throws. */
function perCamera<T>(v: unknown, cameras: readonly number[], read: (x: unknown, at: string) => T): Record<string, T> {
  const where = `${MODEL}: per_camera`;
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a table by camera`);
  return Object.fromEntries(cameras.map((c) => {
    if (!(String(c) in v)) throw new Error(`${where} has no entry for camera ${c}`);
    return [String(c), read(v[String(c)], `${where}.${c}`)];
  }));
}

/** The model of a reply that answers one: every field the results card shows, read by name. */
function readModel(data: Record<string, unknown>): JointModel {
  if (!isRecord(data.geometry)) {
    throw new Error(`${MODEL}: geometry is ${JSON.stringify(data.geometry)}, not the board geometry the model was fitted with`);
  }
  if (!Array.isArray(data.images)) throw new Error(`${MODEL}: images is ${JSON.stringify(data.images)}, not a list`);
  if (!Array.isArray(data.excluded_views)) {
    throw new Error(`${MODEL}: excluded_views is ${JSON.stringify(data.excluded_views)}, not a list of [camera, image]`);
  }
  const cameras = wholeNumbers(data.cameras, `${MODEL}: cameras`);
  const base = {
    px_per_mm: readPxPerMm(data.px_per_mm, MODEL, cameras),
    board: text(data.board, `${MODEL}: board`),
    cameras,
    excluded_views: data.excluded_views.map((e, i) => imageRef(e, `${MODEL}: excluded_views[${i}]`)),
    images: data.images.map(readModelImage),
  };
  if (data.model_type === 'polynomial') {
    return {
      ...base,
      model_type: 'polynomial',
      per_camera: perCamera(data.per_camera, cameras, readPolynomialParams),
      missing_cameras: wholeNumbers(data.missing_cameras, `${MODEL}: missing_cameras`),
    };
  }
  if (data.model_type !== 'pinhole') {
    throw new Error(`${MODEL}: model_type is ${JSON.stringify(data.model_type)}, not pinhole or polynomial`);
  }
  if (!('k2_fixed_cameras' in data)) throw new Error(`${MODEL}: the pinhole model carries no k2_fixed_cameras`);
  if (!('pose_diversity' in data)) throw new Error(`${MODEL}: the pinhole model carries no pose_diversity`);
  return {
    ...base,
    model_type: 'pinhole',
    rms_px: finite(data.rms_px, `${MODEL}: rms_px`),
    n_board_dots: wholeNumber(data.n_board_dots, `${MODEL}: n_board_dots`),
    spacing_mm: finite(data.spacing_mm, `${MODEL}: spacing_mm`),
    board_release: text(data.board_release, `${MODEL}: board_release`),
    per_camera: perCamera(data.per_camera, cameras, readCameraParams),
    baselines_mm: keyed(data.baselines_mm, `${MODEL}: baselines_mm`, finite),
    pose_diversity: readPoseDiversity(data.pose_diversity, `${MODEL}: pose_diversity`),
    k2_fixed_cameras: wholeNumbers(data.k2_fixed_cameras, `${MODEL}: k2_fixed_cameras`),
  };
}

/**
 * A joint/model reply. Every reply carries the stored joint inputs (datum clicks, typed origin,
 * pairings, placements, skips; they may be stored with no model saved yet) and `inputs_error`,
 * why the joint inputs file could not be read (its inputs then come as none stored) or null, and
 * `exists`. An `error` is kept with `exists` (`refused`). A reply with a model and no error carries
 * its geometry, its per-image rows and every field the results card shows (`readModel`). Any of
 * them missing or malformed throws naming the field.
 */
export function readJointModel(data: unknown): JointModelAnswer {
  if (!isRecord(data)) throw new Error(`${MODEL} answered ${JSON.stringify(data)}, not a reply`);
  for (const key of ['datum_clicks', 'origin_mm', 'pairings', 'placements', 'skipped', 'inputs_error']) {
    if (!(key in data)) throw new Error(`${MODEL}: the reply carries no ${key}`);
  }
  const inputs: JointInputs = {
    datumClicks: readDatumClicks(data.datum_clicks),
    originMm: readPixelOrNull(data.origin_mm, `${MODEL}: origin_mm`),
    pairings: readPairings(data.pairings),
    placements: readPlacements(data.placements),
    skipped: readSkipped(data.skipped),
  };
  const inputsError = textOrNull(data.inputs_error, `${MODEL}: inputs_error`);
  const exists = flag(data.exists, `${MODEL}: exists`);
  if (typeof data.error === 'string') return { model: null, exists, refused: data.error, inputs, inputsError };
  return { model: exists ? readModel(data) : null, exists, refused: null, inputs, inputsError };
}

/**
 * Why the stored datum clicks do not apply, null when they do (or none are stored): they were
 * clicked on another camera than the datum camera (the rig's lowest camera, `datumCamera`), or on
 * another image than the Datum view now names, as the solve refuses them. They are never moved;
 * the user clears them or clicks the datum image.
 */
export function datumClicksMismatch(
  datum: JointDatumClicks | null, datumCamera: number | null, datumFrame: number | null,
): string | null {
  if (datum == null || datumCamera == null || datumFrame == null) return null;
  if (datum.camera !== datumCamera) {
    return `The datum clicks were made on camera ${datum.camera}, and the datum image is now camera ${datumCamera}'s `
      + '(the lowest camera calibrated): clear them or click again.';
  }
  if (datum.frame === datumFrame) return null;
  return `The datum clicks were made on image ${datum.frame}, the Datum view is now ${datumFrame}: clear them or click again.`;
}

/** One camera's reprojection RMS of a completed joint solve, in the job's `rms_units`. */
export interface JointCameraRms {
  camera: number;
  rms: number;
}

/**
 * A completed joint solve's per-camera RMS (`cameras`, `per_camera_rms` of the job status), in
 * the order of `cameras`. Every camera solved has a finite RMS (the backend writes a non-finite
 * one as null); a camera without one, a null, or a malformed field throws naming it, so no
 * camera's line is left out of the result.
 */
export function readJointCameraRms(cameras: unknown, perCameraRms: unknown, where: string): JointCameraRms[] {
  const cams = wholeNumbers(cameras, `${where}: cameras`);
  if (cams.length === 0) throw new Error(`${where}: cameras is [], not the cameras solved`);
  if (!isRecord(perCameraRms)) {
    throw new Error(`${where}: per_camera_rms is ${JSON.stringify(perCameraRms)}, not a table by camera`);
  }
  return cams.map((camera) => {
    if (!(String(camera) in perCameraRms)) throw new Error(`${where}: per_camera_rms has no entry for camera ${camera}`);
    return { camera, rms: finite(perCameraRms[String(camera)], `${where}: per_camera_rms.${camera}`) };
  });
}
