/**
 * How big an overlay mark is drawn on screen. Pure module.
 *
 * Overlay geometry (a dot's ring, a grid line) is given in image pixels, so it grows with the
 * picture when zoomed in. At whole-picture zoom a large camera image is shown at a small fraction
 * of its size (a 5312 px wide view at about 0.08), where an image-pixel line falls under one
 * screen pixel and drops out. Each size therefore has a floor in CSS pixels: on screen a mark is
 * its image size times the zoom, never under its floor, and never under one device pixel
 * (`drawSize`). A fiducial's red ring is the exception: it is a fixed size on screen at every zoom
 * (`screenFixedSize`), so zooming in never makes it cover the neighbouring dots.
 */

/** The thinnest a mark is drawn, in device pixels: anything thinner is not drawn whole. */
export const MIN_DEVICE_PX = 1;

/** Overlay grid lines: one CSS pixel at least, so every line of every lattice shows whole. */
export const LINE_MIN_CSS_PX = 1;
/** A dot's hollow ring: its radius at least 2 CSS pixels, a small circle at whole-picture zoom. */
export const DOT_RING_MIN_RADIUS_CSS_PX = 2;
/** A dot's hollow ring line: one CSS pixel at least. */
export const DOT_RING_MIN_WIDTH_CSS_PX = 1;
/** The solid centre of a ringed dot, and a dot drawn solid: a radius of 1 CSS pixel at least, a 2 px dot. */
export const DOT_CENTRE_MIN_RADIUS_CSS_PX = 1;
/** A solid dot (the non-calibration overlays): a radius of 2 CSS pixels at least. */
export const SOLID_DOT_MIN_RADIUS_CSS_PX = 2;
/**
 * The size to draw a mark at, in image pixels, so that on screen it shows `imagePx x zoom` CSS
 * pixels, never under `minCssPx` CSS pixels nor under one device pixel. `zoom` is CSS pixels per
 * image pixel; `devicePixelRatio` is device pixels per CSS pixel (window.devicePixelRatio).
 */
export function drawSize(imagePx: number, zoom: number, minCssPx: number, devicePixelRatio: number): number {
  checkView(zoom, devicePixelRatio);
  const floorCss = Math.max(minCssPx, MIN_DEVICE_PX / devicePixelRatio);
  return Math.max(imagePx, floorCss / zoom);
}

/**
 * The size to draw a mark at, in image pixels, so that on screen it shows `cssPx` CSS pixels at
 * every zoom (never under one device pixel). The overlay draws through the zoom, so the image size
 * shrinks as the zoom grows and the mark keeps its size on screen.
 */
export function screenFixedSize(cssPx: number, zoom: number, devicePixelRatio: number): number {
  checkView(zoom, devicePixelRatio);
  return Math.max(cssPx, MIN_DEVICE_PX / devicePixelRatio) / zoom;
}

/**
 * The overlay canvas's transform from image pixels to its device pixels, as the six numbers
 * `CanvasRenderingContext2D.setTransform(a, b, c, d, e, f)` takes: the picture's zoom (CSS pixels
 * per image pixel) and pan (`offset`, CSS pixels), at the screen's density.
 */
export function overlayTransform(
  zoom: number, offset: { x: number; y: number }, devicePixelRatio: number,
): [number, number, number, number, number, number] {
  checkView(zoom, devicePixelRatio);
  const k = devicePixelRatio * zoom;
  return [k, 0, 0, k, devicePixelRatio * offset.x, devicePixelRatio * offset.y];
}

/** Throws unless the zoom and the device pixel ratio are both positive numbers. */
function checkView(zoom: number, devicePixelRatio: number): void {
  if (!(zoom > 0) || !Number.isFinite(zoom)) throw new Error(`overlay zoom is ${zoom}, not a positive number`);
  if (!(devicePixelRatio > 0) || !Number.isFinite(devicePixelRatio)) {
    throw new Error(`device pixel ratio is ${devicePixelRatio}, not a positive number`);
  }
}
