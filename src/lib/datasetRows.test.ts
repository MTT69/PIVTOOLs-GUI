import { describe, expect, it } from "vitest";
import { datasetRowCount, firstMispairedRow, removeDatasetRow, withNewDatasetRow } from "@/lib/datasetRows";

describe("firstMispairedRow", () => {
  it("is null when every row's boxes are saved at the same index", () => {
    expect(firstMispairedRow(["/a", "/b"], ["/x", "/y"])).toBeNull();
  });

  it("is null for a half-filled last row (the saved lists only differ in length)", () => {
    expect(firstMispairedRow(["/a", "/b"], ["/x", ""])).toBeNull();
    expect(firstMispairedRow(["/a"], ["/x", "/y"])).toBeNull();
  });

  it("names the row whose source is saved beside another row's base path", () => {
    // Saved: source_paths [/a, /c], base_paths [/x, /y]: /c pairs with /y, which sits in row 1.
    expect(firstMispairedRow(["/a", "", "/c"], ["/x", "/y", ""])).toBe(1);
  });

  it("names the row when the empty box is in the base column", () => {
    expect(firstMispairedRow(["/a", "/b", "/c"], ["/x", "", "/z"])).toBe(1);
  });
});

describe("datasetRowCount", () => {
  it("is the longer of the two box lists", () => {
    expect(datasetRowCount(["/a", "/b"], ["/x"])).toBe(2);
    expect(datasetRowCount(["/a"], ["/x", "/y", "/z"])).toBe(3);
    expect(datasetRowCount([], [])).toBe(0);
  });
});

describe("withNewDatasetRow", () => {
  it("adds an empty source and an empty base box on one new row", () => {
    expect(withNewDatasetRow(["/a"], ["/x"])).toEqual({ sources: ["/a", ""], bases: ["/x", ""] });
  });

  it("pads the shorter list so the new boxes share a row", () => {
    expect(withNewDatasetRow(["/a", "/b"], ["/x"])).toEqual({ sources: ["/a", "/b", ""], bases: ["/x", "", ""] });
  });
});

describe("removeDatasetRow", () => {
  it("removes the source and the base path of the row together", () => {
    const out = removeDatasetRow(["/a", "/b", "/c"], ["/x", "/y", "/z"], 1, null);
    expect(out.sources).toEqual(["/a", "/c"]);
    expect(out.bases).toEqual(["/x", "/z"]);
  });

  it("re-indexes the dataset selection: the removed one goes, those above move down", () => {
    const out = removeDatasetRow(["/a", "/b", "/c"], ["/x", "/y", "/z"], 1, [0, 1, 2]);
    expect(out.activePaths).toEqual([0, 1]);
  });

  it("counts the dataset over the filled source boxes before it", () => {
    // Box 1 is empty (never saved), so box 2 is saved dataset 1.
    const out = removeDatasetRow(["/a", "", "/c"], ["/x", "/y", "/z"], 2, [1]);
    expect(out.activePaths).toBeNull();
    expect(out.sources).toEqual(["/a", ""]);
  });

  it("leaves the selection unsent when the row's source box was never saved", () => {
    const out = removeDatasetRow(["/a", ""], ["/x", "/y"], 1, [0]);
    expect(out.activePaths).toBeUndefined();
    expect(out.bases).toEqual(["/x"]);
  });

  it("selects every dataset (null) once the last one is removed", () => {
    expect(removeDatasetRow(["/a"], ["/x"], 0, [0]).activePaths).toBeNull();
  });

  it("removes a row that only has a base path", () => {
    const out = removeDatasetRow(["/a"], ["/x", "/y"], 1, [0]);
    expect(out).toEqual({ sources: ["/a"], bases: ["/x"], activePaths: undefined });
  });
});
