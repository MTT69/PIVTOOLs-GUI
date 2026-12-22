import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { fetchPreview, previewCaption, previewUrl } from "@/lib/pivPreview";

const source = { dataset: 1, camera: 2, pair: 1998 };
const style = { varType: "uy", cmap: "default", lowerLimit: "", upperLimit: " 4.5 " };
const query = (url: string) => Object.fromEntries(new URL(url, "http://x").searchParams);

describe("previewUrl", () => {
  it("asks for a test's pair by its number in the full run", () => {
    expect(query(previewUrl(source, style, "last"))).toEqual(
      { base_path_idx: "1", camera: "2", index: "1998", var: "uy", upper_limit: "4.5", test: "last" });
  });

  it("names no test for the full run", () => {
    expect(query(previewUrl(source, { ...style, cmap: "viridis" }, null))).toEqual(
      { base_path_idx: "1", camera: "2", index: "1998", var: "uy", upper_limit: "4.5", cmap: "viridis" });
  });

  it("refuses a limit that is not a number, naming its box", () => {
    expect(() => previewUrl(source, { ...style, lowerLimit: "abc" }, null)).toThrow(/^Lower limit: /);
  });
});

describe("fetchPreview", () => {
  const failing = (status: number, message: string) => async () => { throw new ApiError(message, status); };

  it("answers null for a pair that is not on disk", async () => {
    expect(await fetchPreview(source, style, null, failing(404, "PIV result file not found: D:/a/01998.mat"))).toBeNull();
  });

  it("throws for any other failure, a missing coordinates file included", async () => {
    await expect(fetchPreview(source, style, null, failing(404, "Coordinates not found"))).rejects.toThrow("Coordinates");
    await expect(fetchPreview(source, style, null, async () => ({}))).rejects.toThrow("no image");
  });
});

it("captions the picture with the pair, camera and base folder", () => {
  expect(previewCaption(source, [{ index: 1, source: "D:\\raw\\b", base: "D:\\out\\Speed_10\\" }]))
    .toBe("Pair 1998, camera 2, Speed_10");
});
