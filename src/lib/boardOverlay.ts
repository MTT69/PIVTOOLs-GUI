/**
 * How a calibration board's detected dots are drawn over an image, on every viewer that draws
 * them (Planar, Stereo, the side-by-side pair, the multi-camera viewer, Tie and Place). Pure module.
 *
 * Each dot is drawn in its level's colour, and the grid of each lattice is drawn on its own: a
 * stepped board's two lattices share drawing indices (i, j), so a mesh by index alone would join
 * dots across the step. A one-level board (a flat dot board, ChArUco) is all level 0, so it is
 * drawn in the near level's colour only. Dots whose levels are not known (a stepped board's image
 * not yet placed on a multi-camera rig) are drawn grey, a colour no level claims. Each fiducial the detector labelled the view with is
 * ringed in red above the dots. A banner on the picture tells the view's state in words: refused,
 * needs clicks, or labelled without its fiducials (`viewBanner`).
 */

import type { OverlayLine, OverlayRing } from '@/components/viewer/zoomableCanvas';
import type { BoardBackend } from '@/lib/calibrationBoard';
import { LEVEL_LABEL, type Pixel, type ViewStatus, readViewStatus } from '@/lib/calibrationClicks';

/** The detector's level nearest the camera; a one-level board is all on it. */
export const NEAR_LEVEL = 0;
/** The far level of a stepped board. */
export const FAR_LEVEL = 1;

/** Overlay colours of the two levels: blue for the near level (every dot of a one-level board), orange for the far. */
export const LEVEL_COLOR: Record<number, string> = {
  [NEAR_LEVEL]: 'rgba(80, 140, 255, 1)',
  [FAR_LEVEL]: 'rgba(255, 150, 40, 1)',
};

/**
 * Dots whose levels are not known yet: a stepped board's image on the rig before it is placed.
 * Grey, so it claims neither level (blue, orange) and is not taken for a fiducial (red).
 */
export const UNKNOWN_LEVEL_COLOR = 'rgba(170, 170, 170, 1)';

/** The ring drawn round each fiducial the detector found: red, a colour no dot is drawn in. */
export const FIDUCIAL_COLOR = 'rgba(255, 40, 40, 1)';

/**
 * Fiducial ring radius as a fraction of the view's dot spacing, so the ring keeps its size
 * against the dots at any zoom and on any camera. A between-site mark sits at the centre of a
 * cell, 1/√2 of a spacing from its four dots, and a ring fiducial sits on a dot site, one spacing
 * from its neighbours: 0.45 encloses the mark and stays clear of every neighbouring dot in both.
 */
export const FIDUCIAL_RING_RADIUS_PER_SPACING = 0.45;
/**
 * Fiducial ring line width as a fraction of the dot spacing: a thin ring, so the mark inside shows.
 * The viewer holds it, and the radius, to a floor on screen (`overlaySize`), so a ring on a fine
 * board or at whole-picture zoom still shows.
 */
export const FIDUCIAL_RING_WIDTH_PER_SPACING = 0.06;

/** The drawing forms a fiducial can take (the detector's `Fiducial.kind`). */
export const FIDUCIAL_KINDS = ['opencircle', 'triangle', 'rectangle', 'cross'] as const;
export type FiducialKind = (typeof FIDUCIAL_KINDS)[number];

/**
 * The anchors (`anchored_by`) that are fiducials: a view one of them labelled names the
 * fiducials it was labelled with. Ring boards label by their open circles, the LaVision plates
 * by the marks between dot sites.
 */
const FIDUCIAL_ANCHORS = ['rings', 'between_site_fiducials'] as const;
/** The anchor of a view labelled by its clicks: `clicks`, or `clicks (agrees with <fiducials>)`. */
const CLICKS_ANCHOR = 'clicks';
/** The anchor of a view labelled by clicks on the same three dots as another image (a tie). */
const TIED_ANCHOR = 'tied';

/** The banner of a view the detector refused, before its reason. */
const REFUSED = 'Refused';
/** The banner of a view that needs the user's three clicks, before its reason. */
const NEEDS_CLICKS = 'Needs 3 clicks';
/** The banner of a labelled dot-board view whose fiducials were not read, by what labelled it instead. */
const NOT_READ = 'Fiducials not read';
const NOT_READ_CLICKS = `${NOT_READ}: labelled by your clicks`;
const NOT_READ_TIED = `${NOT_READ}: labelled by your clicks, tied to the other image`;

/** The lattice name of a one-level board's dots: one lattice. */
const ONE_LATTICE = 'A';

/** One image's detected dots, row-aligned: pixel, index, lattice and level per dot. */
export interface LevelledDots {
  points: Pixel[];
  /** Each dot's (i, j) within its lattice; null when the dots are not labelled (no grid is drawn). */
  indices: [number, number][] | null;
  /**
   * Each dot's lattice name: a stepped board's two lattices share (i, j). Dots whose levels are
   * not known are all in one lattice, used only to size fiducial rings (no grid is drawn).
   */
  lattice: string[];
  /** Each dot's level, 0 (near) or 1 (far); null when the levels are not known (`unknownLevelDots`). */
  level: number[] | null;
}

/** One fiducial where the detector found it: x, y in the dots' pixel convention, its level. */
export interface Fiducial {
  kind: FiducialKind;
  x: number;
  y: number;
  level: number;
}

/** What a viewer draws over one image: its dots, the fiducials that labelled it, what labelled it, and its state. */
export interface ViewOverlay {
  dots: LevelledDots;
  /** The fiducials that labelled the view (empty: none did); null on a ChArUco board, which has none. */
  fiducials: Fiducial[] | null;
  /** What labelled the view (`anchored_by`), null when nothing did. */
  anchoredBy: string | null;
  /** The detection's state: labelled (ok), waiting for clicks, or refused. */
  status: ViewStatus;
  /** Why the view is not labelled, as the backend says it; null when it gives none (a labelled view). */
  reason: string | null;
}

/** The line under a viewer saying what its overlay's colours mean, for the board's detection backend. */
/**
 * The line under a viewer saying what its overlay's colours mean, for the board's detection
 * backend. On a multi-camera `rig`, a stepped board's image not yet placed has dots whose levels
 * are not known, drawn grey, and the line says so.
 */
export function overlayLegend(backend: BoardBackend, rig = false): string {
  const rings = 'Red rings mark the fiducials the view was labelled by.';
  if (backend === 'charuco') return 'Corners and their grid are drawn in blue.';
  if (backend === 'dotboard') return `Dots and their grid are drawn in blue. ${rings}`;
  const unknown = rig ? 'Grey dots are on an image not placed yet: their levels are not known until it is placed. ' : '';
  return `Blue dots are on the ${LEVEL_LABEL[NEAR_LEVEL]}, orange on the ${LEVEL_LABEL[FAR_LEVEL]}; `
    + `each level's grid is drawn on its own. ${unknown}${rings}`;
}

/** Dots of a one-level board: every dot on the near level, in one lattice. */
export function oneLevelDots(points: Pixel[], indices: [number, number][] | null): LevelledDots {
  return {
    points,
    indices,
    lattice: points.map(() => ONE_LATTICE),
    level: points.map(() => NEAR_LEVEL),
  };
}

/**
 * Dots of a stepped board whose levels are not known yet (an image on the rig before it is
 * placed): no levels, no indices, so they are drawn grey without a grid.
 */
export function unknownLevelDots(points: Pixel[]): LevelledDots {
  return { points, indices: null, lattice: points.map(() => ONE_LATTICE), level: null };
}

/** The colour of dot `k`: its level's, or grey when the levels are not known. */
function dotColor(dots: LevelledDots, k: number): string {
  return dots.level === null ? UNKNOWN_LEVEL_COLOR : LEVEL_COLOR[dots.level[k]];
}

/** The dots in their levels' colours (grey when the levels are not known). */
export function levelledPoints(dots: LevelledDots): { x: number; y: number; color: string }[] {
  return dots.points.map(([x, y], k) => ({ x, y, color: dotColor(dots, k) }));
}

/** The grid lines of each lattice on its own, in its dots' level colour; none for dots not labelled. */
export function levelledLines(dots: LevelledDots): OverlayLine[] {
  const { indices } = dots;
  if (indices === null) return [];
  const at = new Map<string, number>();
  indices.forEach(([i, j], k) => at.set(`${dots.lattice[k]}|${i},${j}`, k));
  const lines: OverlayLine[] = [];
  indices.forEach(([i, j], k) => {
    const [x1, y1] = dots.points[k];
    const color = dotColor(dots, k);
    for (const key of [`${dots.lattice[k]}|${i + 1},${j}`, `${dots.lattice[k]}|${i},${j + 1}`]) {
      const n = at.get(key);
      if (n !== undefined) lines.push({ x1, y1, x2: dots.points[n][0], y2: dots.points[n][1], color });
    }
  });
  return lines;
}

/** The middle value of a non-empty list (the mean of the two middle values for an even count). */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The view's dot spacing in image pixels: the median, over the dots, of each dot's distance to the
 * nearest dot of its own lattice (the other level's lattice sits closer than a pitch on a stepped
 * board). Null when no lattice holds two dots.
 */
export function dotSpacingPx(dots: LevelledDots): number | null {
  const byLattice = new Map<string, Pixel[]>();
  dots.points.forEach((p, k) => {
    const list = byLattice.get(dots.lattice[k]);
    if (list) list.push(p);
    else byLattice.set(dots.lattice[k], [p]);
  });
  const nearest: number[] = [];
  for (const pts of byLattice.values()) {
    if (pts.length < 2) continue;
    for (let a = 0; a < pts.length; a++) {
      let best = Infinity;
      for (let b = 0; b < pts.length; b++) {
        if (a === b) continue;
        const d2 = (pts[a][0] - pts[b][0]) ** 2 + (pts[a][1] - pts[b][1]) ** 2;
        if (d2 < best) best = d2;
      }
      nearest.push(Math.sqrt(best));
    }
  }
  return nearest.length === 0 ? null : median(nearest);
}

/**
 * One red ring at each fiducial that labelled the view, sized by the view's dot spacing; none on a
 * ChArUco board or a view no fiducial labelled. `readViewOverlay` refuses fiducials on a view
 * whose dots give no spacing, so a view read by it always has one here.
 */
export function fiducialRings(view: ViewOverlay): OverlayRing[] {
  if (view.fiducials === null || view.fiducials.length === 0) return [];
  const spacing = dotSpacingPx(view.dots);
  if (spacing === null) throw new Error('fiducials on a view whose dots give no spacing to size their rings by');
  const radius = FIDUCIAL_RING_RADIUS_PER_SPACING * spacing;
  const width = FIDUCIAL_RING_WIDTH_PER_SPACING * spacing;
  return view.fiducials.map(({ x, y }) => ({ x, y, radius, width, color: FIDUCIAL_COLOR }));
}

/** What an anchor says labelled the view: the fiducials, the clicks, a tie, or nothing. Throws on one it does not know. */
function anchorKind(anchoredBy: string | null, where: string): 'fiducials' | 'clicks' | 'tied' | null {
  if (anchoredBy === null) return null;
  if ((FIDUCIAL_ANCHORS as readonly string[]).includes(anchoredBy)) return 'fiducials';
  if (anchoredBy === CLICKS_ANCHOR || anchoredBy.startsWith(`${CLICKS_ANCHOR} (`)) return 'clicks';
  if (anchoredBy === TIED_ANCHOR) return 'tied';
  throw new Error(`${where}: anchored_by is ${JSON.stringify(anchoredBy)}, not the fiducials, clicks, a tie or null`);
}

/** A banner's words, then its reason when there is one. */
function withReason(words: string, reason: string | null): string {
  return reason === null ? words : `${words}: ${reason}`;
}

/**
 * The words drawn on the picture for a view's state: a refused view says it was refused, a view
 * waiting for clicks says it needs them (each with the backend's reason), and a labelled dot-board
 * view whose fiducials were not read says what labelled it instead. Null for a labelled view whose
 * fiducials were read, and for a labelled ChArUco view (no fiducials to read).
 */
export function viewBanner(view: ViewOverlay): string | null {
  if (view.status === 'refused') return withReason(REFUSED, view.reason);
  if (view.status === 'needs_clicks') return withReason(NEEDS_CLICKS, view.reason);
  if (view.fiducials === null || view.fiducials.length > 0) return null;
  const kind = anchorKind(view.anchoredBy, 'the overlay');
  if (kind === 'clicks') return NOT_READ_CLICKS;
  if (kind === 'tied') return NOT_READ_TIED;
  return NOT_READ;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A list of [a, b] number pairs, checked. */
function pairs(v: unknown, where: string): [number, number][] {
  if (!Array.isArray(v)) throw new Error(`${where} is ${JSON.stringify(v)}, not a list`);
  return v.map((p, k) => {
    if (!Array.isArray(p) || p.length !== 2 || !isFiniteNumber(p[0]) || !isFiniteNumber(p[1])) {
      throw new Error(`${where}[${k}] is ${JSON.stringify(p)}, not a pair of numbers`);
    }
    return [p[0], p[1]];
  });
}

/** A view's `fiducials`: null (a ChArUco board) or a list of `{kind, x, y, level}`, checked. */
function readFiducials(v: unknown, where: string): Fiducial[] | null {
  if (v === null) return null;
  if (!Array.isArray(v)) throw new Error(`${where}: fiducials is ${JSON.stringify(v)}, not a list or null`);
  return v.map((f, k) => {
    const at = `${where}: fiducials[${k}]`;
    if (!isRecord(f)) throw new Error(`${at} is ${JSON.stringify(f)}, not a fiducial`);
    if (!(FIDUCIAL_KINDS as readonly unknown[]).includes(f.kind)) {
      throw new Error(`${at}.kind is ${JSON.stringify(f.kind)}, not one of ${FIDUCIAL_KINDS.join(', ')}`);
    }
    if (!isFiniteNumber(f.x) || !isFiniteNumber(f.y)) throw new Error(`${at} is at ${JSON.stringify([f.x, f.y])}, not a pixel`);
    if (f.level !== NEAR_LEVEL && f.level !== FAR_LEVEL) throw new Error(`${at}.level is ${JSON.stringify(f.level)}, not 0 or 1`);
    return { kind: f.kind as FiducialKind, x: f.x, y: f.y, level: f.level };
  });
}

/**
 * A view's dots from its payload, checked: the pixels, their indices (an empty list beside dots is
 * no indices), and their lattices and levels (both null: a one-level board, ChArUco). A view that
 * is not labelled may carry no dot keys at all (a stepped pose's payload).
 */
function readDots(p: Record<string, unknown>, where: string): LevelledDots {
  if (!('image_points' in p)) {
    if (p.status === 'ok') throw new Error(`${where}: the view is labelled but carries no dots`);
    return oneLevelDots([], null);
  }
  const points = pairs(p.image_points, `${where}: image_points`);
  const n = points.length;
  if (p.status === 'ok' && n === 0) throw new Error(`${where}: the view is labelled but carries no dots`);
  const rawIndices = 'grid_indices' in p ? pairs(p.grid_indices, `${where}: grid_indices`) : [];
  if (rawIndices.length !== 0 && rawIndices.length !== n) {
    throw new Error(`${where} has ${rawIndices.length} grid indices for ${n} dots`);
  }
  const indices = rawIndices.length === 0 ? null : rawIndices;
  const lattice = p.lattice ?? null;
  const level = p.level ?? null;
  return levelledDots(points, indices, lattice, level, where);
}

/**
 * Dots with their lattices and levels, checked: both null is a one-level board (every dot near,
 * one lattice); otherwise one lattice name and one level (0 or 1) per dot.
 */
export function levelledDots(
  points: Pixel[], indices: [number, number][] | null, lattice: unknown, level: unknown, where: string,
): LevelledDots {
  const n = points.length;
  if (lattice === null && level === null) return oneLevelDots(points, indices);
  if (!Array.isArray(lattice) || !Array.isArray(level)) {
    throw new Error(`${where}: lattice ${JSON.stringify(lattice)} and level ${JSON.stringify(level)} are not both lists, or both null`);
  }
  if (lattice.length !== n || level.length !== n) {
    throw new Error(`${where} has ${lattice.length} lattices and ${level.length} levels for ${n} dots`);
  }
  lattice.forEach((l, k) => {
    if (typeof l !== 'string') throw new Error(`${where}: lattice[${k}] is ${JSON.stringify(l)}, not a lattice name`);
  });
  level.forEach((l, k) => {
    if (l !== NEAR_LEVEL && l !== FAR_LEVEL) throw new Error(`${where}: level[${k}] is ${JSON.stringify(l)}, not 0 or 1`);
  });
  return { points, indices, lattice: lattice as string[], level: level as number[] };
}

/**
 * One view's overlay from a detection payload: a flat view (`_view_payload`, detect_views and
 * restore_detections) or a stepped pose (`_detection_payload`). Every payload carries `status`,
 * `reason`, `fiducials` and `anchored_by`; one without them was made before the backend sent them,
 * and is refused naming the field. A view the fiducials labelled must name them, and fiducials need dots
 * to size their rings by; anything else throws naming `where`.
 */
export function readViewOverlay(payload: unknown, where: string): ViewOverlay {
  if (!isRecord(payload)) throw new Error(`${where} is ${JSON.stringify(payload)}, not a detection`);
  return withFiducials(readDots(payload, where), payload, where);
}

/**
 * A view's `reason`: text, or null when the backend gives none. Empty text (a labelled view's
 * reason on the flat and stepped routes) is no reason.
 */
function readReason(v: unknown, where: string): string | null {
  if (v === null || v === '') return null;
  if (typeof v !== 'string') throw new Error(`${where}: reason is ${JSON.stringify(v)}, not text or null`);
  return v;
}

/**
 * A view's overlay from its dots (read by the caller, as each route sends them) and the payload's
 * `status`, `reason`, `fiducials` and `anchored_by`, checked as `readViewOverlay` checks them. The
 * multi-camera resolve's images send their dots under their own names, and come through here.
 */
export function withFiducials(dots: LevelledDots, payload: Record<string, unknown>, where: string): ViewOverlay {
  for (const key of ['status', 'reason', 'fiducials', 'anchored_by']) {
    if (!(key in payload)) throw new Error(`${where}: the detection carries no ${key}; detect again`);
  }
  const anchoredBy = payload.anchored_by;
  if (anchoredBy !== null && typeof anchoredBy !== 'string') {
    throw new Error(`${where}: anchored_by is ${JSON.stringify(anchoredBy)}, not text or null`);
  }
  const fiducials = readFiducials(payload.fiducials, where);
  const kind = anchorKind(anchoredBy, where);
  if (kind === 'fiducials' && (fiducials === null || fiducials.length === 0)) {
    throw new Error(`${where}: labelled by ${anchoredBy}, but names no fiducial`);
  }
  if (fiducials !== null && fiducials.length > 0 && dotSpacingPx(dots) === null) {
    throw new Error(`${where}: ${fiducials.length} fiducials, but no two dots of one lattice to size their rings by`);
  }
  return { dots, fiducials, anchoredBy, status: readViewStatus(payload.status, where), reason: readReason(payload.reason, where) };
}
