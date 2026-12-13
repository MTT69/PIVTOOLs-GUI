import { describe, expect, it } from "vitest";
import { leaveCommit } from "@/lib/sourcePicker";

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
