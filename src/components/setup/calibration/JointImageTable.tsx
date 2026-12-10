"use client";

import React from "react";
import { CameraName } from "@/components/shared/CameraName";
import { type JointModelImage, labelledByText } from "@/lib/jointCalibration";

/** Decimals of a per-image reprojection RMS in px. */
const RMS_DECIMALS = 3;

/**
 * Every image of a saved joint solve, one row each: the camera and image, how the image was
 * labelled (fiducials, datum clicks, tied to another image, skipped), a badge on a moved-board
 * link (the same camera at another board position), its dots and its reprojection RMS. A wrong
 * pairing shows as a high RMS on its row; nothing gates it.
 */
export const JointImageTable: React.FC<{ images: JointModelImage[] }> = ({ images }) => {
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
              <th className="px-2 py-1 text-right">RMS (px)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((im) => (
              <tr key={`${im.camera}:${im.frame}`} className="border-b last:border-0">
                <td className="px-2 py-1 whitespace-nowrap"><CameraName camera={im.camera} /></td>
                <td className="px-2 py-1">{im.frame}</td>
                <td className={`px-2 py-1 ${im.labelledBy === "skipped" ? "text-muted-foreground" : ""}`}>
                  {labelledByText(im.labelledBy, im.partner)}
                  {im.movedBoard && (
                    <span
                      className="ml-2 inline-block rounded border border-amber-400 bg-amber-50 px-1 text-[10px] text-amber-800"
                      title="Tied to the same camera at another board position, by three dots recognised in both"
                    >
                      moved board
                    </span>
                  )}
                </td>
                <td className="px-2 py-1 text-right font-mono">{im.n}</td>
                <td className="px-2 py-1 text-right font-mono">
                  {im.rmsPx === null ? "—" : im.rmsPx.toFixed(RMS_DECIMALS)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
