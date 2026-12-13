import { describe, expect, it } from "vitest";
import {
  FIDUCIAL_COLOR, FIDUCIAL_RING_RADIUS_PER_SPACING, LEVEL_COLOR, type LevelledDots, UNKNOWN_LEVEL_COLOR, type ViewOverlay,
  dotSpacingPx, viewBanner, fiducialRings, levelledLines, levelledPoints, oneLevelDots, overlayLegend, readViewOverlay,
  unknownLevelDots,
} from "@/lib/boardOverlay";

const NEAR = LEVEL_COLOR[0];
const FAR = LEVEL_COLOR[1];

/** The colours the owner chose on the rig: blue for one level, orange for the other; fiducials red. */
const BLUE = "rgba(80, 140, 255, 1)";
const ORANGE = "rgba(255, 150, 40, 1)";
const RED = "rgba(255, 40, 40, 1)";
/** Dots whose level is not known yet (a stepped board's image not placed on the rig): grey. */
const GREY = "rgba(170, 170, 170, 1)";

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

/** A flat board's 3 x 2 grid at a 20 px pitch: one level, one lattice. */
const FLAT = oneLevelDots(
  [[100, 100], [120, 100], [140, 100], [100, 120], [120, 120], [140, 120]],
  [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]],
);

const segment = (l: { x1: number; y1: number; x2: number; y2: number }) => `${l.x1},${l.y1}-${l.x2},${l.y2}`;

const view = (over: Partial<ViewOverlay>): ViewOverlay => ({
  dots: FLAT, fiducials: [], anchoredBy: null, status: "ok", reason: null, ...over,
});

/** View 13 of the rig day's Type 7 set: motion-blurred, refused outright. */
const NO_LATTICE = "no lattice whose marks the mark model explains";

describe("level colours", () => {
  it("are blue for the near level and orange for the far one", () => {
    expect(NEAR).toBe(BLUE);
    expect(FAR).toBe(ORANGE);
  });

  it("draw a one-level board in blue only, dots and grid", () => {
    const colours = new Set([...levelledPoints(FLAT), ...levelledLines(FLAT)].map((p) => p.color));
    expect([...colours]).toEqual([BLUE]);
  });

  it("draw dots whose levels are not known in grey, a colour no level or fiducial claims", () => {
    const dots = unknownLevelDots([[0, 0], [10, 0], [5, 0]]);
    expect(dots.level).toBeNull();
    expect(dots.indices).toBeNull();
    expect(levelledPoints(dots).map((p) => p.color)).toEqual([GREY, GREY, GREY]);
    expect([BLUE, ORANGE, RED]).not.toContain(UNKNOWN_LEVEL_COLOR);
    expect(levelledLines(dots)).toEqual([]);
  });

  it("draw a two-level board in blue and orange, nothing else", () => {
    const colours = new Set([...levelledPoints(STEPPED), ...levelledLines(STEPPED)].map((p) => p.color));
    expect([...colours].sort()).toEqual([ORANGE, BLUE].sort());
  });
});

describe("levelledPoints", () => {
  it("keeps every dot at its pixel, in order, in its level's colour", () => {
    expect(levelledPoints(STEPPED)).toEqual([
      { x: 0, y: 0, color: NEAR }, { x: 10, y: 0, color: NEAR },
      { x: 0, y: 10, color: NEAR }, { x: 10, y: 10, color: NEAR },
      { x: 5, y: 0, color: FAR }, { x: 15, y: 0, color: FAR },
      { x: 5, y: 10, color: FAR }, { x: 15, y: 10, color: FAR },
    ]);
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

  it("never joins two lattices of one level", () => {
    // Two lattices on level 0 sharing indices: each meshed on its own.
    const dots: LevelledDots = {
      points: [[0, 0], [10, 0], [3, 3], [13, 3]],
      indices: [[0, 0], [1, 0], [0, 0], [1, 0]],
      lattice: ["a", "a", "b", "b"],
      level: [0, 0, 0, 0],
    };
    expect(levelledLines(dots).map(segment).sort()).toEqual(["0,0-10,0", "3,3-13,3"]);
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

  it("draws nothing for a single dot, an empty board, or dots without indices", () => {
    expect(levelledLines({ points: [[3, 3]], indices: [[0, 0]], lattice: ["a"], level: [0] })).toEqual([]);
    expect(levelledLines({ points: [], indices: [], lattice: [], level: [] })).toEqual([]);
    expect(levelledLines(oneLevelDots([[0, 0], [10, 0]], null))).toEqual([]);
  });
});

describe("dotSpacingPx", () => {
  it("is the pitch of a flat grid", () => {
    expect(dotSpacingPx(FLAT)).toBe(20);
  });

  it("measures within a lattice, not across the step to the other level", () => {
    // The far lattice sits 5 px from the near one; the pitch within each lattice is 10 px.
    expect(dotSpacingPx(STEPPED)).toBe(10);
  });

  it("is null when no lattice holds two dots", () => {
    expect(dotSpacingPx({ points: [[0, 0], [5, 0]], indices: null, lattice: ["A", "B"], level: [0, 1] })).toBeNull();
  });
});

describe("fiducialRings", () => {
  it("draws nothing on a ChArUco board (fiducials null)", () => {
    expect(fiducialRings(view({ fiducials: null }))).toEqual([]);
  });

  it("draws nothing when no fiducial was read (an empty list)", () => {
    expect(fiducialRings(view({ fiducials: [] }))).toEqual([]);
  });

  it("draws one red ring at each fiducial's pixel, sized by the dot spacing", () => {
    const rings = fiducialRings(view({
      fiducials: [{ kind: "triangle", x: 110, y: 110, level: 0 }, { kind: "rectangle", x: 130.5, y: 110.25, level: 1 }],
      anchoredBy: "between_site_fiducials",
    }));
    expect(rings.map(({ x, y, color }) => ({ x, y, color }))).toEqual([
      { x: 110, y: 110, color: RED }, { x: 130.5, y: 110.25, color: RED },
    ]);
    expect(FIDUCIAL_COLOR).toBe(RED);
    for (const r of rings) {
      expect(r.radius).toBeCloseTo(FIDUCIAL_RING_RADIUS_PER_SPACING * 20);
      // A ring, not a filled dot: its line is thinner than its radius, so the mark shows through.
      expect(r.width).toBeLessThan(r.radius / 2);
    }
  });

  it("keeps the ring inside the cell between dots, clear of the neighbouring dots", () => {
    expect(FIDUCIAL_RING_RADIUS_PER_SPACING).toBeGreaterThan(0);
    expect(FIDUCIAL_RING_RADIUS_PER_SPACING).toBeLessThan(Math.SQRT1_2);
  });
});

describe("viewBanner", () => {
  it("says a refused view was refused, with its reason, not that its fiducials were not read", () => {
    const refused = view({ status: "refused", reason: NO_LATTICE, dots: oneLevelDots([], null) });
    expect(viewBanner(refused)).toBe(`Refused: ${NO_LATTICE}`);
    expect(viewBanner({ ...refused, reason: null })).toBe("Refused");
  });

  it("says a refused ChArUco view was refused too: the status is the board's, whatever its kind", () => {
    expect(viewBanner(view({ status: "refused", reason: "board not detected", fiducials: null, dots: oneLevelDots([], null) })))
      .toBe("Refused: board not detected");
  });

  it("says a view that needs clicks needs them, with its reason", () => {
    const needs = view({ status: "needs_clicks", reason: "fiducials not found", dots: oneLevelDots([], null) });
    expect(viewBanner(needs)).toBe("Needs 3 clicks: fiducials not found");
    expect(viewBanner({ ...needs, reason: null })).toBe("Needs 3 clicks");
  });

  it("says nothing on a labelled ChArUco view", () => {
    expect(viewBanner(view({ fiducials: null }))).toBeNull();
  });

  it("says nothing when fiducials were read", () => {
    expect(viewBanner(view({ fiducials: [{ kind: "cross", x: 1, y: 2, level: 0 }], anchoredBy: "rings" }))).toBeNull();
  });

  it("says the fiducials were not read on a labelled view nothing named as its anchor", () => {
    expect(viewBanner(view({ fiducials: [], anchoredBy: null }))).toBe("Fiducials not read");
  });

  it("says the clicks labelled the view instead", () => {
    expect(viewBanner(view({ fiducials: [], anchoredBy: "clicks" }))).toBe("Fiducials not read: labelled by your clicks");
  });

  it("says a tie to the other image labelled the view", () => {
    expect(viewBanner(view({ fiducials: [], anchoredBy: "tied" })))
      .toBe("Fiducials not read: labelled by your clicks, tied to the other image");
  });
});

/** A flat dot board's view as `_view_payload` sends it. */
const flatPayload = (over: Record<string, unknown> = {}) => ({
  status: "ok", reason: "", n_points: 3,
  image_points: [[0, 0], [10, 0], [0, 10]],
  grid_indices: [[0, 0], [1, 0], [0, 1]],
  lattice: ["A", "A", "A"], level: [0, 0, 0], anchored: true,
  fiducials: [{ kind: "opencircle", x: 5, y: 5, level: 0 }], anchored_by: "rings",
  ...over,
});

/** A payload without one key, as a reply made before the key was sent. */
const without = (payload: Record<string, unknown>, key: string) => {
  const out = { ...payload };
  delete out[key];
  return out;
};

describe("readViewOverlay", () => {
  it("reads a flat view's dots, lattices, levels, fiducials and anchor", () => {
    expect(readViewOverlay(flatPayload(), "detect_views: camera 1, view 2")).toEqual({
      dots: {
        points: [[0, 0], [10, 0], [0, 10]], indices: [[0, 0], [1, 0], [0, 1]],
        lattice: ["A", "A", "A"], level: [0, 0, 0],
      },
      fiducials: [{ kind: "opencircle", x: 5, y: 5, level: 0 }],
      anchoredBy: "rings",
      status: "ok",
      reason: null,
    });
  });

  it("reads a stepped pose that is not labelled (no dot keys) as no dots, with its status and reason", () => {
    const pose = { ok: false, status: "needs_clicks", reason: "click", image_size: [640, 480], n_points: 0, fiducials: [], anchored_by: null };
    expect(readViewOverlay(pose, "pose")).toEqual({
      dots: { points: [], indices: null, lattice: [], level: [] }, fiducials: [], anchoredBy: null,
      status: "needs_clicks", reason: "click",
    });
  });

  it("reads a refused flat view (no dots) with its reason, so its banner says it was refused", () => {
    const read = readViewOverlay(flatPayload({
      status: "refused", reason: NO_LATTICE, n_points: 0, image_points: [], grid_indices: [], lattice: [], level: [],
      anchored: false, fiducials: [], anchored_by: null,
    }), "v");
    expect(read.status).toBe("refused");
    expect(read.reason).toBe(NO_LATTICE);
    expect(viewBanner(read)).toBe(`Refused: ${NO_LATTICE}`);
  });

  it("refuses a view without a known status, or a reason that is not text", () => {
    expect(() => readViewOverlay(without(flatPayload(), "status"), "v")).toThrow(/v/);
    expect(() => readViewOverlay(flatPayload({ status: "maybe" }), "v")).toThrow(/maybe/);
    expect(() => readViewOverlay(flatPayload({ reason: 3 }), "v")).toThrow(/reason/);
  });

  it("reads a ChArUco view (no lattices, levels or fiducials) as one level", () => {
    const read = readViewOverlay(flatPayload({ lattice: null, level: null, fiducials: null, anchored_by: null }), "v");
    expect(read.dots.level).toEqual([0, 0, 0]);
    expect(new Set(read.dots.lattice).size).toBe(1);
    expect(read.fiducials).toBeNull();
  });

  it("reads dots without indices as dots with no grid", () => {
    expect(readViewOverlay(flatPayload({ grid_indices: [] }), "v").dots.indices).toBeNull();
  });

  it("refuses a reply made before fiducials were sent (detect again)", () => {
    expect(() => readViewOverlay(without(flatPayload(), "fiducials"), "detect_views: camera 1, view 2"))
      .toThrow(/detect_views: camera 1, view 2.*fiducials/);
    expect(() => readViewOverlay(without(flatPayload(), "anchored_by"), "v")).toThrow(/anchored_by/);
  });

  it("refuses a labelled view without dots, whether the dot keys are missing or empty", () => {
    expect(() => readViewOverlay({ status: "ok", fiducials: [], anchored_by: "clicks" }, "pose")).toThrow(/pose.*no dots/);
    expect(() => readViewOverlay(flatPayload({
      image_points: [], grid_indices: [], lattice: [], level: [], fiducials: [], anchored_by: "clicks",
    }), "v")).toThrow(/v.*no dots/);
  });

  it("refuses rows of different lengths, a level other than 0 or 1, and one of lattice or level alone", () => {
    expect(() => readViewOverlay(flatPayload({ level: [0, 0] }), "v")).toThrow(/v/);
    expect(() => readViewOverlay(flatPayload({ level: [0, 2, 0] }), "v")).toThrow(/level/);
    expect(() => readViewOverlay(flatPayload({ lattice: null }), "v")).toThrow(/lattice/);
    expect(() => readViewOverlay(flatPayload({ grid_indices: [[0, 0]] }), "v")).toThrow(/v/);
  });

  it("refuses a fiducial of an unknown kind, off level, or not at a finite pixel", () => {
    expect(() => readViewOverlay(flatPayload({ fiducials: [{ kind: "star", x: 1, y: 1, level: 0 }] }), "v")).toThrow(/star/);
    expect(() => readViewOverlay(flatPayload({ fiducials: [{ kind: "cross", x: 1, y: 1, level: 3 }] }), "v")).toThrow(/level/);
    expect(() => readViewOverlay(flatPayload({ fiducials: [{ kind: "cross", x: null, y: 1, level: 0 }] }), "v")).toThrow(/v/);
  });

  it("refuses a view the fiducials labelled that names none of them", () => {
    expect(() => readViewOverlay(flatPayload({ fiducials: [], anchored_by: "between_site_fiducials" }), "v"))
      .toThrow(/between_site_fiducials/);
  });

  it("refuses fiducials on a view whose dots give no spacing to size their rings by", () => {
    expect(() => readViewOverlay(flatPayload({
      image_points: [], grid_indices: [], lattice: [], level: [],
    }), "v")).toThrow(/v/);
  });

  it("refuses an anchor it does not know", () => {
    expect(() => readViewOverlay(flatPayload({ fiducials: [], anchored_by: "magic" }), "v")).toThrow(/magic/);
  });

  it("reads a click anchor that agrees with the fiducials, rings drawn and no banner", () => {
    const read = readViewOverlay(flatPayload({ anchored_by: "clicks (agrees with rings)" }), "v");
    expect(fiducialRings(read)).toHaveLength(1);
    expect(viewBanner(read)).toBeNull();
  });
});

describe("overlayLegend", () => {
  it("names blue and orange by level on a stepped board, and the red fiducial rings", () => {
    expect(overlayLegend("stepped")).toBe(
      "Blue dots are on the near level (nearer the camera), orange on the far level; each level's grid is drawn on its own. "
      + "Red rings mark the fiducials the view was labelled by.",
    );
  });

  it("on the rig, says grey dots are on an image whose levels are not known until it is placed", () => {
    expect(overlayLegend("stepped", true)).toBe(
      "Blue dots are on the near level (nearer the camera), orange on the far level; each level's grid is drawn on its own. "
      + "Grey dots are on an image not placed yet: their levels are not known until it is placed. "
      + "Red rings mark the fiducials the view was labelled by.",
    );
    expect(overlayLegend("dotboard", true)).toBe(overlayLegend("dotboard"));
  });

  it("names one colour on a flat dot board, and the red fiducial rings", () => {
    expect(overlayLegend("dotboard")).toBe("Dots and their grid are drawn in blue. Red rings mark the fiducials the view was labelled by.");
  });

  it("names no fiducials on a ChArUco board", () => {
    expect(overlayLegend("charuco")).toBe("Corners and their grid are drawn in blue.");
  });
});
