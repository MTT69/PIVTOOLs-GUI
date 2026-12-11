"use client";

import React from "react";
import { CameraName } from "@/components/shared/CameraName";
import { type JointModelImage, type JointPlacement, labelledByText, placementAt } from "@/lib/jointCalibration";

/** The badge of an image tied to an image at another board position (another image number, any camera). */
export const MovedBoardBadge: React.FC = () => (
  <span
    className="ml-2 inline-block rounded border border-amber-400 bg-amber-50 px-1 text-[10px] text-amber-800"
    title="Tied to an image at another board position, by three dots recognised in both"
  >
    moved board
  </span>
);

/** Decimals of a per-image RMS (px for a pinhole solve, mm for a polynomial one). */
const RMS_DECIMALS = 3;

/** An image's residual with its unit: px for a pinhole solve, mm for a polynomial one; a dash outside the solve. */
function rmsText(im: JointModelImage): string {
  if (im.rmsPx !== null) return `${im.rmsPx.toFixed(RMS_DECIMALS)} px`;
  if (im.rmsMm !== null) return `${im.rmsMm.toFixed(RMS_DECIMALS)} mm`;
  return "—";
}

/**
 * Every image of a saved joint solve, one row each: the camera and image, how the image was
 * labelled (fiducials, datum clicks, tied to another image, placed by its board index, skipped),
 * a badge on a moved-board link (a partner at another board position, any camera), its dots, its
 * residual (reprojection RMS in px, or the polynomial's in-plane RMS in mm) and why an image is
 * left out. A wrong same-position tie shows as a high RMS; nothing gates it.
 */
export const JointImageTable: React.FC<{ images: JointModelImage[]; placements: JointPlacement[] }> = ({ images, placements }) => {
  if (images.length === 0) return null;
  const rows = [...images].sort((a, b) => a.camera - b.camera || a.frame - b.frame);
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-semibold">Per image</h4>
      <div className="max-h-80 overflow-auto border rounded">
        <table className="w-full text-xs">
          <thead className="bg-muted sticky top-0">
            <tr className="text-left text-muted-foreground">
              <th className="px-2 py-1">Camera</th>
              <th className="px-2 py-1">Image</th>
              <th className="px-2 py-1">Labelled by</th>
              <th className="px-2 py-1 text-right">Dots</th>
              <th className="px-2 py-1 text-right">RMS</th>
              <th className="px-2 py-1">Left out because</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((im) => (
              <tr key={`${im.camera}:${im.frame}`} className="border-b last:border-0">
                <td className="px-2 py-1 whitespace-nowrap"><CameraName camera={im.camera} /></td>
                <td className="px-2 py-1">{im.frame}</td>
                <td className={`px-2 py-1 ${im.labelledBy === "skipped" ? "text-muted-foreground" : ""}`}>
                  {labelledByText(im.labelledBy, im.partner, placementAt(placements, im.camera, im.frame)?.index ?? null)}
                  {im.movedBoard && <MovedBoardBadge />}
                </td>
                <td className="px-2 py-1 text-right font-mono">{im.n}</td>
                <td className="px-2 py-1 text-right font-mono whitespace-nowrap">{rmsText(im)}</td>
                <td className="px-2 py-1 text-muted-foreground">{im.reason ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
