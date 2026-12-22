import { describe, expect, it } from "vitest";
import { baseForSource, leaveCommit, pickedPath } from "@/lib/sourcePicker";

describe("leaveCommit", () => {
  it("commits the typed text, sanitized, when the box is left after typing (by Tab, mouse or Browse alike)", () => {
    expect(leaveCommit(true, "  '/data/run 2'  ")).toBe("/data/run 2");
    expect(leaveCommit(true, "/data/run2")).toBe("/data/run2");
  });

  it("commits nothing when nothing was typed since the last commit (a click through the box, a leave after Enter)", () => {
    expect(leaveCommit(false, "/data/run2")).toBeNull();
  });

  it("commits an emptied box as empty: clearing the path is an edit too", () => {
    expect(leaveCommit(true, "   ")).toBe("");
  });
});

describe("the source and base of one pick", () => {
  it("is the folder itself for a folder", () => {
    const pick = { kind: "folder" as const, path: "D:\\data\\run1", folder: "D:\\data\\run1" };
    expect([pickedPath(pick).save, baseForSource(pick)]).toEqual(["D:\\data\\run1", "D:\\data\\run1"]);
  });

  it("is the .set and the folder holding it for a recording", () => {
    const pick = { kind: "recording" as const, path: "D:\\data\\Jet.set", folder: "D:\\data" };
    expect([pickedPath(pick).save, baseForSource(pick)]).toEqual(["D:\\data\\Jet.set", "D:\\data"]);
  });

  it("is the folder holding the images, twice, for an image series", () => {
    const pick = { kind: "run" as const, path: "D:\\data\\B1.tif", folder: "D:\\data" };
    expect([pickedPath(pick).save, baseForSource(pick)]).toEqual(["D:\\data", "D:\\data"]);
  });
});
