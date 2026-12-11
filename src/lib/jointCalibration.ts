/**
 * The multi-camera (joint) solve's routes as the Planar tab reads them. Pure module.
 *
 * A rig of two or more cameras on a dot, ChArUco or stepped board is solved jointly: every camera
 * is tied to one shared board through a global dot (or corner) index (on a stepped board, each
 * dot's index within its own level's lattice). Each (camera, image) is labelled
 * one of five ways: by the board's own fiducials or corner ids, by three clicks on camera 1's
 * datum image (which then set the world frame), by a pairing with an image already labelled
 * (the same three dots clicked in both: a tie), by three clicks and the typed board index of the
 * clicked origin dot (a placement), or not at all (skipped, or still waiting). The user picks
 * which image to tie or place, in any order, and the partner of each tie from the images the
 * backend lists as labelled now (`candidates`).
 *
 * Every reader checks the reply field by field and throws an error naming the route and the
 * field, so a broken reply is shown, never read as a default.
 */

import type { FrameDetection } from '@/hooks/calibration/shared';
import { backendError } from '@/lib/api';
import type { BoardBlock } from '@/lib/calibrationBoard';
import { type ClickRecord, type Pixel, type ViewStatus, readClicksIgnored, readPixelOrNull, readViewStatus } from '@/lib/calibrationClicks';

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
  /** Whether the pairing is a moved-board link: the same camera at another board position. */
  movedBoard: boolean;
  n: number;
  points: Pixel[];
  /** Per point, its global (gx, gy) index; null while the image is not labelled. */
  globalIndex: [number, number][] | null;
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
}

/** What a resolve_grid call answered. */
export type JointResolveAnswer =
  | { kind: 'resolved'; resolve: JointResolve }
  /** A cached-only read found nothing detected: quiet, the Detect button is the remedy. */
  | { kind: 'not_detected' }
  | { kind: 'failed'; error: string };

/** The reason a cached-only resolve answers when nothing is detected yet. */
const NO_CACHED_DETECTIONS = 'no_cached_detections';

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

function readJointImage(v: unknown, i: number): JointImage {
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
    reason: textOrNull(v.reason, `${at}: reason`),
    needsTie: flag(v.needs_tie, `${at}: needs_tie`),
    candidates: v.candidates.map((c, k) => imageRef(c, `${at}: candidates[${k}]`)),
  };
}

/**
 * A resolve_grid reply. A cached-only read that found nothing detected answers `not_detected`;
 * any other `success: false` names its error. A success carries every image (each with whether
 * it waits for a tie and its candidate partners) and the errors list; a reply missing one of
 * them throws naming the field.
 */
export function readJointResolve(data: unknown): JointResolveAnswer {
  if (!isRecord(data)) throw new Error(`${RESOLVE} answered ${JSON.stringify(data)}, not a reply`);
  const success = flag(data.success, `${RESOLVE}: success`);
  if (!success) {
    if (data.reason === NO_CACHED_DETECTIONS) return { kind: 'not_detected' };
    if (typeof data.error !== 'string' || data.error === '') {
      throw new Error(`${RESOLVE} answered success false with neither an error nor a reason (${JSON.stringify(data.reason)})`);
    }
    return { kind: 'failed', error: data.error };
  }
  if (!Array.isArray(data.images)) throw new Error(`${RESOLVE}: images is ${JSON.stringify(data.images)}, not a list`);
  if (!Array.isArray(data.errors) || !data.errors.every((e) => typeof e === 'string')) {
    throw new Error(`${RESOLVE}: errors is ${JSON.stringify(data.errors)}, not a list of sentences`);
  }
  return {
    kind: 'resolved',
    resolve: {
      images: data.images.map(readJointImage),
      errors: data.errors,
      clicksIgnored: readClicksIgnored(data.clicks_ignored, RESOLVE),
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
 * One camera's images as the viewer's overlay, by 1-based frame: the detected points, and once an
 * image is labelled its global indices, from which the viewer draws the global grid's mesh.
 */
export function jointOverlay(images: readonly JointImage[], camera: number): Record<number, FrameDetection> {
  const out: Record<number, FrameDetection> = {};
  for (const im of images) {
    if (im.camera !== camera || im.points.length === 0) continue;
    out[im.frame] = im.globalIndex
      ? { grid_points: im.points, grid_indices: im.globalIndex }
      : { grid_points: im.points };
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
 * Pose-diversity diagnostic from the joint pinhole solve (a detector, not a grade). `null`
 * on the model payload means the record predates the diagnostic -- show nothing, never an
 * all-clear. Metric maps are keyed by camera number as a string; NaN arrives as null.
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
  view_rms_px: Record<string, number | null>;
  board_planarity_rms_mm: number | null;
  /** The CLI's plain-text report, verbatim. */
  report: string;
}

/** Per-camera polynomial parameters for the joint results panel (the actual fitted cubic). */
export interface JointPolynomialParams {
  model_type: 'polynomial';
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
  /** [k1, k2, p1, p2, k3] */
  dist: number[];
  image_size: [number, number];
  rms_px: number;
  /** Camera centre in the world/board frame, mm (C = -R^T t). */
  position_mm: [number, number, number];
  /** World->camera orientation, Tait-Bryan euler degrees (cv2.RQDecomp3x3). */
  rotation_deg: [number, number, number];
}

/** A saved joint model that exists, as the results card shows it. */
export interface JointModel {
  model_type?: 'pinhole' | 'polynomial';
  board?: string;
  cameras?: number[];
  // Pinhole
  per_camera_rms?: Record<string, number>;
  rms_px?: number;
  spacing_mm?: number;
  board_release?: string;
  converged?: boolean;
  cross_camera_board_agreement_mm?: number;
  n_board_dots?: number;
  image_sizes?: Record<string, [number, number]>;
  /** Pinhole: full per-camera intrinsics + extrinsics. Polynomial: fitted cubic + per-axis mm RMS. */
  per_camera?: Record<string, JointCameraParams | JointPolynomialParams>;
  /** Pinhole only: pairwise camera-centre distances, keyed "a-b". */
  baselines_mm?: Record<string, number>;
  /** Pinhole only. null = record predates the diagnostic; absent for polynomial. */
  pose_diversity?: JointPoseDiversity | null;
  /** [camera, 1-based frame] views outside the solve (no detection, or not labelled). */
  excluded_views?: [number, number][];
  /** Polynomial only: configured cameras with no saved per-camera record (model is partial). */
  missing_cameras?: number[];
  /** Every image of the solve with how it was labelled and its reprojection RMS. */
  images: JointModelImage[];
  /**
   * Pinhole only (required there): the cameras whose radial k2 the solve held fixed
   * (`fit.fix_k2`, a camera with few labelled images) instead of fitting it. Absent for polynomial.
   */
  k2_fixed_cameras?: number[];
}

/** Camera 1's stored datum clicks and the 1-based image they were clicked on. */
export interface JointDatumClicks {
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
  /** Camera 1's datum clicks, null when none are stored. */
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
  /** The saved model, null when none is saved. */
  model: JointModel | null;
  /** Why a saved model is there but refused (made by an older PIVTOOLs, unreadable), else null. */
  refused: string | null;
  inputs: JointInputs;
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

/** The stored datum clicks of a joint/model reply: the record and the image it was clicked on, or null. */
function readDatumClicks(v: unknown): JointDatumClicks | null {
  if (v === null) return null;
  const where = `${MODEL}: datum_clicks`;
  if (!isRecord(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a click record or null`);
  const frame = wholeNumber(v.frame, `${where}.frame`);
  if (frame < 1) throw new Error(`${where}.frame is ${frame}, not a 1-based image number`);
  return { frame, record: readClickRecord(v, where) };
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

/**
 * A joint/model reply. Every reply carries the stored joint inputs (datum clicks, typed origin,
 * pairings, placements, skips; they may be stored with no model saved yet); a reply with a model
 * carries its geometry and its per-image rows, and a pinhole model the cameras whose k2 it held
 * fixed. Any of them missing throws naming the field.
 */
export function readJointModel(data: unknown): JointModelAnswer {
  if (!isRecord(data)) throw new Error(`${MODEL} answered ${JSON.stringify(data)}, not a reply`);
  for (const key of ['datum_clicks', 'origin_mm', 'pairings', 'placements', 'skipped']) {
    if (!(key in data)) throw new Error(`${MODEL}: the reply carries no ${key}`);
  }
  const inputs: JointInputs = {
    datumClicks: readDatumClicks(data.datum_clicks),
    originMm: readPixelOrNull(data.origin_mm, `${MODEL}: origin_mm`),
    pairings: readPairings(data.pairings),
    placements: readPlacements(data.placements),
    skipped: readSkipped(data.skipped),
  };
  if (typeof data.error === 'string') return { model: null, refused: data.error, inputs };
  const exists = flag(data.exists, `${MODEL}: exists`);
  if (!exists) return { model: null, refused: null, inputs };
  if (!isRecord(data.geometry)) {
    throw new Error(`${MODEL}: geometry is ${JSON.stringify(data.geometry)}, not the board geometry the model was fitted with`);
  }
  if (!Array.isArray(data.images)) throw new Error(`${MODEL}: images is ${JSON.stringify(data.images)}, not a list`);
  if (data.model_type === 'pinhole') {
    if (!('k2_fixed_cameras' in data)) throw new Error(`${MODEL}: the pinhole model carries no k2_fixed_cameras`);
    const k2 = data.k2_fixed_cameras;
    if (!Array.isArray(k2)) throw new Error(`${MODEL}: k2_fixed_cameras is ${JSON.stringify(k2)}, not a list of cameras`);
    k2.forEach((c, i) => wholeNumber(c, `${MODEL}: k2_fixed_cameras[${i}]`));
  }
  const model = { ...data, images: data.images.map(readModelImage) } as unknown as JointModel;
  return { model, refused: null, inputs };
}

/**
 * Why camera 1's stored datum clicks do not apply, null when they do (or none are stored): they
 * were clicked on another image than the Datum view now names. They are never moved to the new
 * image; the user clears them or clicks the new one.
 */
export function datumClicksMismatch(datum: JointDatumClicks | null, datumFrame: number | null): string | null {
  if (datum == null || datumFrame == null || datum.frame === datumFrame) return null;
  return `The datum clicks were made on image ${datum.frame}, the Datum view is now ${datumFrame}: clear them or click again.`;
}
