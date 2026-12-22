"use client";

import React from "react";
import { CameraName } from "@/components/shared/CameraName";
import { type CameraPxPerMm, pxPerMmText } from "@/lib/pxPerMm";

/** One large image scale: whose it is, the value, and what stands beside it. */
export const PxPerMmTile: React.FC<{ label: React.ReactNode; value: string; note: string | null }> = ({ label, value, note }) => (
  <div className="p-3 bg-muted rounded">
    <div className="text-xs text-muted-foreground flex items-center gap-1">{label}</div>
    <div className="text-2xl font-semibold">{value}</div>
    {note && <div className="text-sm text-muted-foreground">({note})</div>}
  </div>
);

/**
 * The image scale of every camera of a model, on the board plane: the value at the image centre
 * and its range across the image. A camera that has none shows the backend's reason.
 */
export const PxPerMmTiles: React.FC<{ scales: CameraPxPerMm[] }> = ({ scales }) => (
  <div className="flex flex-wrap gap-3">
    {scales.map((s) => {
      if ("error" in s) {
        return (
          <div key={s.camera} role="alert" className="p-3 border border-amber-300 bg-amber-50 rounded text-sm text-amber-800 max-w-xl">
            <CameraName camera={s.camera} />: the scale could not be computed ({s.error})
          </div>
        );
      }
      const { value, range } = pxPerMmText(s.scale);
      return <PxPerMmTile key={s.camera} label={<CameraName camera={s.camera} />} value={value} note={range} />;
    })}
  </div>
);
