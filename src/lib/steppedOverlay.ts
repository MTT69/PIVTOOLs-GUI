/**
 * How a stepped board's labelled dots are drawn over an image: each dot in its level's colour,
 * and the grid of each lattice on its own. A stepped board's two lattices share drawing indices
 * (i, j), so a mesh by index alone would join dots across the step. Pure module.
 */

import type { OverlayLine } from '@/components/viewer/zoomableCanvas';
import type { Pixel } from '@/lib/calibrationClicks';

/** Overlay colours of a stepped board's two levels (detector level 0 is nearer the camera). */
export const LEVEL_COLOR: Record<number, string> = { 0: 'rgba(80, 140, 255, 1)', 1: 'rgba(255, 120, 120, 1)' };

/** One image's labelled dots on a stepped board, row-aligned: pixel, index, lattice and level per dot. */
export interface LevelledDots {
  points: Pixel[];
  /** Each dot's (i, j) within its lattice. */
  indices: [number, number][];
  /** Each dot's lattice name: the two lattices share (i, j). */
  lattice: string[];
  /** Each dot's level, 0 (near) or 1 (far). */
  level: number[];
}

/** The dots in their levels' colours. */
export function levelledPoints(dots: LevelledDots): { x: number; y: number; color: string }[] {
  return dots.points.map(([x, y], k) => ({ x, y, color: LEVEL_COLOR[dots.level[k]] }));
}

/** The grid lines of each lattice on its own, in its dots' level colour. */
export function levelledLines(dots: LevelledDots): OverlayLine[] {
  const at = new Map<string, number>();
  dots.indices.forEach(([i, j], k) => at.set(`${dots.lattice[k]}|${i},${j}`, k));
  const lines: OverlayLine[] = [];
  dots.indices.forEach(([i, j], k) => {
    const [x1, y1] = dots.points[k];
    const color = LEVEL_COLOR[dots.level[k]];
    for (const key of [`${dots.lattice[k]}|${i + 1},${j}`, `${dots.lattice[k]}|${i},${j + 1}`]) {
      const n = at.get(key);
      if (n !== undefined) lines.push({ x1, y1, x2: dots.points[n][0], y2: dots.points[n][1], color });
    }
  });
  return lines;
}
