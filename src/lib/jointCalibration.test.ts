import { describe, expect, it } from "vitest";
import { FIDUCIAL_COLOR, LEVEL_COLOR, UNKNOWN_LEVEL_COLOR, viewBanner, fiducialRings, levelledLines, levelledPoints } from "@/lib/boardOverlay";
import { jointOverlay, readJointModel, readJointResolve } from "@/lib/jointCalibration";

/** One image of a resolve_grid reply, as the backend sends it. */
const image = (over: Record<string, unknown>) => ({
  camera: 1, frame: 1, status: "ok", labelled_by: "fiducials", partner: null, moved_board: false, n: 4,
  points: [[0, 0], [10, 0], [0, 10], [10, 10]],
  global_index: [[0, 0], [1, 0], [0, 1], [1, 1]],
  levels: null, lattices: null,
  fiducials: [{ kind: "triangle", x: 5, y: 5, level: 0 }], anchored_by: "between_site_fiducials",
  reason: null, needs_tie: false, candidates: [],
  ...over,
});

/** A resolve_grid reply's images, read for a flat board, or a stepped one when `stepped`. */
const resolveOf = (images: unknown[], stepped = false) => {
  const answer = readJointResolve({ success: true, images, errors: [], clicks_ignored: null, persist_skipped: null }, stepped);
  if (answer.kind !== "resolved") throw new Error(`not resolved: ${answer.kind}`);
  return answer.resolve;
};

describe("jointOverlay", () => {
  it("draws a flat board's labelled image as one level, meshed by its global indices, its fiducial ringed", () => {
    const shown = jointOverlay(resolveOf([image({})]).images, 1)[1];
    expect(new Set(levelledPoints(shown.dots).map((p) => p.color))).toEqual(new Set([LEVEL_COLOR[0]]));
    expect(levelledLines(shown.dots)).toHaveLength(4);
    expect(fiducialRings(shown).map(({ x, y }) => [x, y])).toEqual([[5, 5]]);
    expect(viewBanner(shown)).toBeNull();
  });

  it("draws a stepped board's labelled image by level and lattice, never joining the two", () => {
    const shown = jointOverlay(resolveOf([image({
      global_index: [[0, 0], [1, 0], [0, 0], [1, 0]], levels: [0, 0, 1, 1], lattices: ["A", "A", "B", "B"],
    })], true).images, 1)[1];
    expect(levelledPoints(shown.dots).map((p) => p.color)).toEqual([LEVEL_COLOR[0], LEVEL_COLOR[0], LEVEL_COLOR[1], LEVEL_COLOR[1]]);
    expect(levelledLines(shown.dots).map((l) => l.color)).toEqual([LEVEL_COLOR[0], LEVEL_COLOR[1]]);
  });

  it("draws a flat board's image not labelled yet in blue without a grid, and says it needs clicks", () => {
    const shown = jointOverlay(resolveOf([image({
      labelled_by: "unlabelled", status: "needs_clicks", global_index: null, fiducials: [], anchored_by: null, needs_tie: true,
    })]).images, 1)[1];
    expect(shown.dots.points).toHaveLength(4);
    expect(new Set(levelledPoints(shown.dots).map((p) => p.color))).toEqual(new Set([LEVEL_COLOR[0]]));
    expect(levelledLines(shown.dots)).toEqual([]);
    expect(viewBanner(shown)).toBe("Needs 3 clicks");
  });

  it("draws a stepped board's image not placed yet in the unknown-level colour, never blue, orange or red", () => {
    const shown = jointOverlay(resolveOf([image({
      labelled_by: "unlabelled", status: "needs_clicks", global_index: null, fiducials: [], anchored_by: null, needs_tie: true,
    })], true).images, 1)[1];
    expect(shown.dots.level).toBeNull();
    expect(new Set(levelledPoints(shown.dots).map((p) => p.color))).toEqual(new Set([UNKNOWN_LEVEL_COLOR]));
    expect([LEVEL_COLOR[0], LEVEL_COLOR[1], FIDUCIAL_COLOR]).not.toContain(UNKNOWN_LEVEL_COLOR);
    expect(levelledLines(shown.dots)).toEqual([]);
  });

  it("keeps an image with no dots, so its banner still says it was refused and why", () => {
    const shown = jointOverlay(resolveOf([image({
      status: "refused", labelled_by: "unlabelled", n: 0, points: [], global_index: null, fiducials: [], anchored_by: null,
      reason: "no board found",
    })]).images, 1);
    expect(Object.keys(shown)).toEqual(["1"]);
    expect(viewBanner(shown[1])).toBe("Refused: no board found");
  });

  it("draws nothing extra on a ChArUco board", () => {
    const shown = jointOverlay(resolveOf([image({ fiducials: null, anchored_by: null, labelled_by: "fiducials" })]).images, 1)[1];
    expect(fiducialRings(shown)).toEqual([]);
    expect(viewBanner(shown)).toBeNull();
  });

  it("holds only the asked camera's images", () => {
    const images = resolveOf([image({}), image({ camera: 2, frame: 3 })]).images;
    expect(Object.keys(jointOverlay(images, 2))).toEqual(["3"]);
  });
});

describe("readJointResolve", () => {
  it("answers saved detections made under other settings with the backend's sentence, for the rig page to show", () => {
    const sentence = "The saved detections were made with another board; detect again.";
    expect(readJointResolve({ success: false, reason: "stale_detections", stale_reason: sentence }, true))
      .toEqual({ kind: "stale", staleReason: sentence });
    expect(() => readJointResolve({ success: false, reason: "stale_detections", stale_reason: "" }, true)).toThrow(/stale_reason/);
  });

  it("refuses an image made before fiducials were sent", () => {
    const old: Record<string, unknown> = image({});
    delete old.fiducials;
    expect(() => resolveOf([old])).toThrow(/camera 1, image 1.*fiducials/);
  });

  it("refuses a stepped board's placed image without levels, and levels on a flat board", () => {
    expect(() => resolveOf([image({})], true)).toThrow(/camera 1, image 1.*placed.*stepped.*no levels/);
    expect(() => resolveOf([image({
      global_index: [[0, 0], [1, 0], [0, 0], [1, 0]], levels: [0, 0, 1, 1], lattices: ["A", "A", "B", "B"],
    })])).toThrow(/camera 1, image 1.*levels.*flat board/);
  });
});

describe("readJointModel", () => {
  const camera = {
    coeffs_x: Array(10).fill(0), coeffs_y: Array(10).fill(0), x0: 0, sx: 1, y0: 0, sy: 1,
    rms_x_mm: 0.01, rms_y_mm: 0.01, image_width: 100, image_height: 80,
  };
  const reply = (px_per_mm: unknown) => ({
    exists: true, datum_clicks: null, origin_mm: null, pairings: [], placements: [], skipped: [], inputs_error: null,
    board: "a flat board", cameras: [1, 2], excluded_views: [], images: [], geometry: {}, model_type: "polynomial",
    per_camera: { "1": camera, "2": camera }, missing_cameras: [], px_per_mm,
  });
  const scale = { center: 51.9, min: 51.2, max: 52.4 };

  it("reads each camera's image scale, or the reason it has none", () => {
    expect(readJointModel(reply({ "1": scale, "2": { error: "the map folds" } })).model?.px_per_mm)
      .toEqual([{ camera: 1, scale }, { camera: 2, error: "the map folds" }]);
  });

  it("refuses a model whose reply leaves a camera's scale out", () => {
    expect(() => readJointModel(reply({ "1": scale }))).toThrow(/joint\/model.*px_per_mm has no entry for camera 2/);
    expect(() => readJointModel(reply(undefined))).toThrow(/px_per_mm/);
  });
});
