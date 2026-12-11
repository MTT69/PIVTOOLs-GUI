"use client";

import React, { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { JointPoseDiversity } from "@/lib/jointCalibration";

/**
 * The joint pinhole solve's pose-diversity diagnostic. A low RMS does not prove the intrinsics
 * are determined; this is the detector for the case the RMS cannot see. A degenerate pose set is
 * red, a hint or a flagged view amber; the full plain-text report opens on demand.
 */
export const PoseDiversityPanel: React.FC<{ pd: JointPoseDiversity }> = ({ pd }) => {
  const [open, setOpen] = useState(false);
  const lowTilt = pd.cameras.filter((c) => pd.flag_low_tilt[String(c)]);
  const hints = pd.cameras.filter(
    (c) => pd.flag_single_azimuth[String(c)] || pd.flag_constant_standoff[String(c)]
  );
  const tone = pd.degenerate
    ? "border-red-300 bg-red-50"
    : pd.flagged_views.length > 0 || hints.length > 0
      ? "border-amber-300 bg-amber-50"
      : "border-gray-200 bg-gray-50";
  return (
    <Alert className={tone}>
      <AlertDescription className="text-sm space-y-1">
        {pd.degenerate ? (
          <div className="flex items-start gap-2 text-red-800">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
            <span>
              <strong>Pose set is DEGENERATE.</strong> {lowTilt.length === 1 ? "Camera" : "Cameras"}{" "}
              {lowTilt.join(", ")} never tilted the board. The RMS above is not evidence that the intrinsics are identifiable;
              every camera&apos;s focal length is suspect. Re-shoot with the board tilted 15&deg;
              or more in several directions.
            </span>
          </div>
        ) : (
          <div className="text-muted-foreground">
            Pose diversity: no degeneracy detected (absence of a flag is not a certificate of
            quality).
          </div>
        )}
        {hints.length > 0 && (
          <div className="text-amber-800">
            {hints.map((c) => {
              const k = String(c);
              const parts = [
                pd.flag_single_azimuth[k] ? "tilted about one axis only" : null,
                pd.flag_constant_standoff[k] ? "never moved in depth" : null,
              ].filter(Boolean);
              return `cam ${c}: ${parts.join(", ")}`;
            }).join("; ")}
            .
          </div>
        )}
        {pd.flagged_views.length > 0 && (
          <div className="text-amber-800">
            Views above 2x their camera&apos;s median RMS:{" "}
            {pd.flagged_views
              .map(([c, v]) => `cam ${c} view ${v} (${(pd.view_rms_px[`${c}-${v}`] ?? NaN).toFixed(2)} px)`)
              .join(", ")}
            .
          </div>
        )}
        <button
          type="button"
          className="text-xs underline text-muted-foreground"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? "Hide" : "Show"} full report
        </button>
        {open && (
          <pre className="text-xs font-mono whitespace-pre-wrap text-foreground">{pd.report}</pre>
        )}
      </AlertDescription>
    </Alert>
  );
};
