import { describe, expect, it } from "vitest";
import { pxPerMmText, readPxPerMm } from "@/lib/pxPerMm";

const WHERE = "the model reply";

describe("readPxPerMm", () => {
  it("reads each camera's scale, in camera order", () => {
    expect(readPxPerMm({ 10: { center: 24.9, min: 24.8, max: 25 }, 2: { center: 51.9, min: 51.2, max: 52.4 } }, WHERE)).toEqual([
      { camera: 2, scale: { center: 51.9, min: 51.2, max: 52.4 } },
      { camera: 10, scale: { center: 24.9, min: 24.8, max: 25 } },
    ]);
  });

  it("keeps the reason of a camera whose scale could not be computed", () => {
    expect(readPxPerMm({ 1: { error: "no px/mm: the model turns over" } }, WHERE))
      .toEqual([{ camera: 1, error: "no px/mm: the model turns over" }]);
  });

  it("refuses a reply without the scales, without a model's camera, or with a value that is not one", () => {
    expect(() => readPxPerMm(undefined, WHERE)).toThrow(/the model reply.*px_per_mm/);
    expect(() => readPxPerMm(51.9, WHERE)).toThrow(/px_per_mm/);
    expect(() => readPxPerMm({}, WHERE)).toThrow(/px_per_mm/);
    expect(() => readPxPerMm({ 1: { center: 5, min: 5, max: 5 } }, WHERE, [1, 2])).toThrow(/camera 2/);
    expect(() => readPxPerMm({ 1: { center: 5, min: 5 } }, WHERE)).toThrow(/camera 1/);
    expect(() => readPxPerMm({ 1: { center: 5, min: null, max: 5 } }, WHERE)).toThrow(/camera 1/);
    expect(() => readPxPerMm({ 1: { error: "" } }, WHERE)).toThrow(/camera 1/);
  });
});

describe("pxPerMmText", () => {
  it("gives the centre and the range across the image", () => {
    expect(pxPerMmText({ center: 51.92, min: 51.18, max: 52.41 }))
      .toEqual({ value: "51.9 px/mm", range: "51.2 to 52.4 across the image" });
  });

  it("gives one number when the range rounds to the same", () => {
    expect(pxPerMmText({ center: 51.92, min: 51.88, max: 51.94 })).toEqual({ value: "51.9 px/mm", range: null });
  });

  it("keeps the range when only one end rounds to the centre", () => {
    expect(pxPerMmText({ center: 51.6, min: 51.6, max: 56.57 }).range).toBe("51.6 to 56.6 across the image");
  });

  it("keeps three figures on a coarse scale", () => {
    expect(pxPerMmText({ center: 3.418, min: 3.402, max: 3.431 }))
      .toEqual({ value: "3.42 px/mm", range: "3.40 to 3.43 across the image" });
    expect(pxPerMmText({ center: 0.5123, min: 0.5123, max: 0.5123 })).toEqual({ value: "0.512 px/mm", range: null });
  });
});
