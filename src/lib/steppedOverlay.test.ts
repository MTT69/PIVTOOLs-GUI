import { describe, expect, it } from "vitest";
import { LEVEL_COLOR, type LevelledDots, levelledLines, levelledPoints } from "@/lib/steppedOverlay";

const NEAR = LEVEL_COLOR[0];
const FAR = LEVEL_COLOR[1];

/**
 * A stepped board seen by one camera: a 2 x 2 near lattice "a" (level 0) and a 2 x 2 far lattice
 * "b" (level 1). Both lattices use indices (0..1, 0..1), and the far lattice sits 5 px right of the
 * near one, so index-adjacent dots across the step are also pixel neighbours.
 */
const STEPPED: LevelledDots = {
  points: [
    [0, 0], [10, 0], [0, 10], [10, 10],
    [5, 0], [15, 0], [5, 10], [15, 10],
  ],
  indices: [
    [0, 0], [1, 0], [0, 1], [1, 1],
    [0, 0], [1, 0], [0, 1], [1, 1],
  ],
  lattice: ["a", "a", "a", "a", "b", "b", "b", "b"],
  level: [0, 0, 0, 0, 1, 1, 1, 1],
};

const segment = (l: { x1: number; y1: number; x2: number; y2: number }) => `${l.x1},${l.y1}-${l.x2},${l.y2}`;

describe("levelledPoints", () => {
  it("keeps every dot at its pixel, in order, in its level's colour", () => {
    expect(levelledPoints(STEPPED)).toEqual([
      { x: 0, y: 0, color: NEAR }, { x: 10, y: 0, color: NEAR },
      { x: 0, y: 10, color: NEAR }, { x: 10, y: 10, color: NEAR },
      { x: 5, y: 0, color: FAR }, { x: 15, y: 0, color: FAR },
      { x: 5, y: 10, color: FAR }, { x: 15, y: 10, color: FAR },
    ]);
  });

  it("colours the two levels differently", () => {
    expect(NEAR).not.toBe(FAR);
  });

  it("follows each dot's own level when the levels are interleaved", () => {
    const dots: LevelledDots = {
      points: [[1, 2], [3, 4], [5, 6]],
      indices: [[0, 0], [0, 0], [1, 0]],
      lattice: ["b", "a", "b"],
      level: [1, 0, 1],
    };
    expect(levelledPoints(dots).map((p) => p.color)).toEqual([FAR, NEAR, FAR]);
  });
});

describe("levelledLines", () => {
  it("draws each lattice's grid once, in that lattice's level colour", () => {
    const lines = levelledLines(STEPPED);
    const byColour = (c: string) => lines.filter((l) => l.color === c).map(segment).sort();
    expect(byColour(NEAR)).toEqual(["0,0-0,10", "0,0-10,0", "0,10-10,10", "10,0-10,10"]);
    expect(byColour(FAR)).toEqual(["15,0-15,10", "5,0-15,0", "5,0-5,10", "5,10-15,10"]);
    expect(lines).toHaveLength(8);
  });

  it("never joins a dot to a dot of the other level, though they share indices", () => {
    const near = new Set(STEPPED.points.slice(0, 4).map(([x, y]) => `${x},${y}`));
    for (const l of levelledLines(STEPPED)) {
      expect(near.has(`${l.x1},${l.y1}`)).toBe(near.has(`${l.x2},${l.y2}`));
    }
  });

  it("joins only index neighbours: no diagonals, and a missing dot leaves a gap", () => {
    // Near lattice with (1, 1) not detected: three dots, two lines, no diagonal (1, 0)-(0, 1).
    const dots: LevelledDots = {
      points: [[0, 0], [10, 0], [0, 10]],
      indices: [[0, 0], [1, 0], [0, 1]],
      lattice: ["a", "a", "a"],
      level: [0, 0, 0],
    };
    expect(levelledLines(dots).map(segment).sort()).toEqual(["0,0-0,10", "0,0-10,0"]);
  });

  it("draws nothing for a single dot or an empty board", () => {
    expect(levelledLines({ points: [[3, 3]], indices: [[0, 0]], lattice: ["a"], level: [0] })).toEqual([]);
    expect(levelledLines({ points: [], indices: [], lattice: [], level: [] })).toEqual([]);
  });
});
