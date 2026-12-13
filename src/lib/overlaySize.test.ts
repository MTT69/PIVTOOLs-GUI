import { describe, expect, it } from "vitest";
import { MIN_DEVICE_PX, drawSize, overlayTransform, screenFixedSize } from "@/lib/overlaySize";
import { FIDUCIAL_RING_RADIUS_CSS_PX, FIDUCIAL_RING_WIDTH_CSS_PX } from "@/lib/boardOverlay";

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

describe("screenFixedSize (a fiducial's red ring)", () => {
  const ZOOMS = [1, 4, 16, FIT_ZOOM];

  it("shows the same radius on screen whatever the zoom: it does not grow when zoomed in", () => {
    for (const zoom of ZOOMS) {
      expect(screenFixedSize(FIDUCIAL_RING_RADIUS_CSS_PX, zoom, 1) * zoom).toBeCloseTo(FIDUCIAL_RING_RADIUS_CSS_PX);
      expect(screenFixedSize(FIDUCIAL_RING_WIDTH_CSS_PX, zoom, 1) * zoom).toBeCloseTo(FIDUCIAL_RING_WIDTH_CSS_PX);
    }
  });

  it("is drawn on the canvas at its CSS size times the device pixel ratio, at every zoom", () => {
    for (const dpr of [1, 2]) {
      for (const zoom of ZOOMS) {
        // The canvas draws image pixels through the overlay transform: its x scale is canvas px per image px.
        const canvasPerImagePx = overlayTransform(zoom, { x: 13, y: -7 }, dpr)[0];
        expect(screenFixedSize(FIDUCIAL_RING_RADIUS_CSS_PX, zoom, dpr) * canvasPerImagePx)
          .toBeCloseTo(FIDUCIAL_RING_RADIUS_CSS_PX * dpr);
      }
    }
  });

  it("never draws a line under one device pixel", () => {
    // Browser zoomed out to 50 %: 1.5 CSS px is 0.75 device px, raised to 1 device px (2 CSS px).
    expect(screenFixedSize(FIDUCIAL_RING_WIDTH_CSS_PX, 4, 0.5) * 4).toBeCloseTo(2);
  });

  it("refuses a zoom or device pixel ratio that is not a positive number", () => {
    expect(() => screenFixedSize(7, 0, 1)).toThrow(/zoom/);
    expect(() => screenFixedSize(7, 1, Number.NaN)).toThrow(/device pixel ratio/);
  });
});

describe("overlayTransform", () => {
  it("puts an image pixel where the zoomed, panned picture shows it, in device pixels", () => {
    // The ring is drawn at the fiducial's image pixel through this transform, so its centre lands
    // on the fiducial on screen at every zoom and density.
    const fiducial = { x: 1234.5, y: 678.25 };
    const offset = { x: 40, y: -12 };
    for (const dpr of [1, 2]) {
      for (const zoom of [1, 4, 16]) {
        const [a, b, c, d, e, f] = overlayTransform(zoom, offset, dpr);
        const canvasX = a * fiducial.x + c * fiducial.y + e;
        const canvasY = b * fiducial.x + d * fiducial.y + f;
        expect(canvasX).toBeCloseTo(dpr * (zoom * fiducial.x + offset.x));
        expect(canvasY).toBeCloseTo(dpr * (zoom * fiducial.y + offset.y));
      }
    }
  });
});
