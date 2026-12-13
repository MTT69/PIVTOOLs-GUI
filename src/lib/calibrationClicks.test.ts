import { describe, expect, it } from "vitest";
import { type ViewState, labelledViewCount } from "@/lib/calibrationClicks";

const view = (camera: number, frame: number, status: ViewState["status"]): ViewState => ({
  camera, frame, status, reason: status === "ok" ? "" : "why", nPoints: status === "ok" ? 100 : 0,
});

describe("labelledViewCount", () => {
  it("counts one camera's labelled views, from the whole detection, not the views shown so far", () => {
    const views = [
      view(1, 1, "ok"), view(1, 2, "ok"), view(1, 3, "refused"), view(1, 4, "needs_clicks"),
      view(2, 1, "ok"),
    ];
    expect(labelledViewCount(views, 1)).toBe(2);
    expect(labelledViewCount(views, 2)).toBe(1);
    expect(labelledViewCount(views, 3)).toBe(0);
  });
});
