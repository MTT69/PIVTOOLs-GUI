import { describe, expect, it } from "vitest";
import { MIN_DEVICE_PX, drawSize } from "@/lib/overlaySize";

// A 5312 px wide view fitted to a 406 px wide picture: the browser check's whole-picture zoom.
const FIT_ZOOM = 406 / 5312;

describe("drawSize", () => {
  it("keeps the image-pixel size when it already shows at least the floor on screen", () => {
    expect(drawSize(4.8, 1, 1, 1)).toBe(4.8);
    expect(drawSize(4.8, 0.5, 1, 1)).toBe(4.8);
  });

  it("scales up on screen when zoomed in: the image size is kept, so screen size = image size x zoom", () => {
    expect(drawSize(4.8, 4, 1, 1) * 4).toBeCloseTo(19.2);
  });

  it("raises a size that would show under the floor to exactly the floor on screen", () => {
    // A 4.8 px line at whole-picture zoom shows 0.37 px wide; the floor holds it at 1 CSS px.
    expect(4.8 * FIT_ZOOM).toBeLessThan(1);
    expect(drawSize(4.8, FIT_ZOOM, 1, 1) * FIT_ZOOM).toBeCloseTo(1);
    expect(drawSize(53, FIT_ZOOM, 5, 2) * FIT_ZOOM).toBeCloseTo(5);
  });

  it("never draws under one device pixel, on a screen with fewer device pixels than CSS pixels", () => {
    // Browser zoomed out to 50 %: one CSS px is half a device pixel, so a 1 CSS px floor becomes 2.
    expect(MIN_DEVICE_PX).toBe(1);
    expect(drawSize(0.1, 1, 1, 0.5)).toBeCloseTo(2);
    // A high-density screen keeps the CSS floor: 1 CSS px is already 2 device pixels.
    expect(drawSize(0.1, 1, 1, 2)).toBeCloseTo(1);
  });

  it("refuses a zoom or device pixel ratio that is not a positive number", () => {
    expect(() => drawSize(1, 0, 1, 1)).toThrow(/zoom/);
    expect(() => drawSize(1, Number.NaN, 1, 1)).toThrow(/zoom/);
    expect(() => drawSize(1, 1, 1, 0)).toThrow(/device pixel ratio/);
  });
});
