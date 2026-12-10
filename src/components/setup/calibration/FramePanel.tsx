"use client";

import React, { useEffect, useMemo, useState } from "react";
import ZoomableCanvas, { type MarkerPoint, type OverlayLine } from "@/components/viewer/zoomableCanvas";
import { CameraName } from "@/components/shared/CameraName";
import { errorMessage, fetchJson } from "@/lib/api";
import { CLICK_ROLE_COLOR, type Pixel, type WorldFramePayload } from "@/lib/calibrationClicks";

/** What each frame source means, in the user's terms. */
const MODE_TEXT: Record<string, string> = {
  clicks: "from your 3 clicks (origin, +X, +Y) on camera 1's datum view",
  fiducials: "from the board's fiducial marks",
  image: "image-anchored: +X is the board axis nearest image-right, +Y the axis nearest image-up, the origin the board's bottom-left corner",
  scale_factor: "from the scale factor's origin and axis directions",
};

/**
 * Where +Z of the world frame points: out of the board's front face, as DaVis has it, whichever
 * face camera 1 sees.
 */
export const Z_AXIS_TEXT = "+Z leaves the board's front face, as in DaVis (away from camera 1 when camera 1 sees the back face).";

/** Arrowhead size as a fraction of the arrow, and its half-angle. */
const HEAD_FRACTION = 0.25;
const HEAD_HALF_ANGLE_RAD = Math.PI / 7;

/** The shaft and two head strokes of an arrow from `a` to `b`. */
function arrow(a: Pixel, b: Pixel, color: string): OverlayLine[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const back = Math.atan2(-dy, -dx);
  const head = (sign: 1 | -1): OverlayLine => ({
    x1: b[0], y1: b[1], color,
    x2: b[0] + HEAD_FRACTION * len * Math.cos(back + sign * HEAD_HALF_ANGLE_RAD),
    y2: b[1] + HEAD_FRACTION * len * Math.sin(back + sign * HEAD_HALF_ANGLE_RAD),
  });
  return [{ x1: a[0], y1: a[1], x2: b[0], y2: b[1], color }, head(1), head(-1)];
}

interface FrameImage {
  image: string;
  stats: { vmin_pct: number; vmax_pct: number };
}

/**
 * The world frame of a saved model: where it came from (`mode`), the origin's world X, Y, and
 * the +X and +Y arrows drawn from the frame's origin pixel on the datum view the RECORD names
 * (`datum_camera`, `datum_frame`), never the form's current datum, which may have changed since
 * the model was calibrated. Arrows are drawn only on a frame set on an image (`image_used`);
 * when the frame has no pixels to draw, the backend's `arrows_note` says why.
 */
export function FramePanel({ frame, sourcePathIdx, refreshKey }: {
  frame: WorldFramePayload | null;
  sourcePathIdx: number;
  /** The tab's frame-cache key: a change of source, format or folders re-reads the image. */
  refreshKey: string;
}) {
  const drawable = !!(frame?.image_used && frame.origin && frame.x_axis && frame.y_axis);
  const camera = frame?.image_used ? frame.datum_camera : null;
  const datumFrame = frame?.image_used ? frame.datum_frame : null;
  const [img, setImg] = useState<{ key: string; data: FrameImage | null; error: string | null } | null>(null);
  const key = `${sourcePathIdx}|${camera}|${datumFrame}|${refreshKey}`;

  useEffect(() => {
    if (!drawable || camera == null || datumFrame == null) return;
    let live = true;
    fetchJson<FrameImage>(
      `/backend/calibration/frame?camera=${camera}&idx=${datumFrame}&source_path_idx=${sourcePathIdx}&format=jpeg`,
    ).then(
      (data) => { if (live) setImg({ key, data, error: null }); },
      (e) => { if (live) setImg({ key, data: null, error: `The datum view could not be read: ${errorMessage(e)}` }); },
    );
    return () => { live = false; };
  }, [drawable, camera, datumFrame, sourcePathIdx, key]);

  const overlay = useMemo((): { lines: OverlayLine[]; markers: MarkerPoint[] } => {
    if (!frame?.origin || !frame.x_axis || !frame.y_axis) return { lines: [], markers: [] };
    return {
      lines: [...arrow(frame.origin, frame.x_axis, CLICK_ROLE_COLOR.x_axis), ...arrow(frame.origin, frame.y_axis, CLICK_ROLE_COLOR.y_axis)],
      markers: [
        { x: frame.origin[0], y: frame.origin[1], color: CLICK_ROLE_COLOR.origin, label: "Origin" },
        { x: frame.x_axis[0], y: frame.x_axis[1], color: CLICK_ROLE_COLOR.x_axis, label: "+X" },
        { x: frame.y_axis[0], y: frame.y_axis[1], color: CLICK_ROLE_COLOR.y_axis, label: "+Y" },
      ],
    };
  }, [frame]);

  if (!frame) return null;
  const shown = img && img.key === key ? img : null;
  return (
    <div className="space-y-2">
      <p className="text-sm">
        World frame {MODE_TEXT[frame.mode] ?? `from "${frame.mode}"`}.
        {" "}Origin at X = {frame.origin_mm[0]} mm, Y = {frame.origin_mm[1]} mm. {Z_AXIS_TEXT}
      </p>
      {!drawable && (
        <p className="text-xs text-muted-foreground">
          No arrows to draw: {frame.image_used ? frame.arrows_note : "the frame was set on no calibration image."}
        </p>
      )}
      {drawable && shown?.error && <p role="alert" className="text-xs text-red-700">{shown.error}</p>}
      {drawable && camera != null && shown?.data && (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <CameraName camera={camera} />, view {datumFrame} (the datum view this model was calibrated on): +X in red, +Y in blue.
          </p>
          <div className="h-[300px] relative">
            <ZoomableCanvas
              src={shown.data.image}
              vmin={shown.data.stats.vmin_pct}
              vmax={shown.data.stats.vmax_pct}
              colormap="gray"
              title="World frame"
              overlayLines={overlay.lines}
              overlayLineWidth={3}
              markerPoints={overlay.markers}
            />
          </div>
        </div>
      )}
    </div>
  );
}
