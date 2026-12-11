"use client";

import React from "react";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { readFiguresUnwritten } from "@/lib/figuresUnwritten";
import { readJointCameraRms } from "@/lib/jointCalibration";
import type { JointJobStatus } from "@/hooks/calibration/useJointSolve";
import { ExcludedViewsLine } from "./ExcludedViewsLine";
import { FiguresUnwrittenLines } from "./FiguresUnwrittenLines";

/**
 * One amber line per camera whose proof figures (detection overlays, dewarp) were not
 * written because its views could not be read again, with the reason; nothing when every
 * camera's were. The completed job always says which, so a missing field is a broken answer.
 */
const FiguresSkippedLine: React.FC<{ skipped?: Record<string, string> }> = ({ skipped }) => {
  if (skipped === undefined) {
    return (
      <div className="mt-1 text-sm text-red-700">
        The completed job did not say whether its figures were written (no figures_skipped)
      </div>
    );
  }
  const cameras = Object.keys(skipped).sort((a, b) => Number(a) - Number(b));
  if (cameras.length === 0) return null;
  return (
    <div className="mt-1 text-sm text-amber-700">
      {cameras.map((c) => (
        <div key={c}>
          Figures not written for Cam {c} (the calibration is unaffected): {skipped[c]}
        </div>
      ))}
    </div>
  );
};

/**
 * A joint solve's progress while it runs, and its outcome: the reprojection RMS (overall and per
 * camera), the views left out, and the figures not written; or why it failed.
 */
export const JointJobProgress: React.FC<{ jobStatus: JointJobStatus | null }> = ({ jobStatus }) => {
  if (!jobStatus) return null;

  if (jobStatus.status === "running" || jobStatus.status === "starting") {
    const pct = jobStatus.progress ?? 0;
    return (
      <div className="p-3 border rounded bg-blue-50">
        <div className="flex items-center gap-2 text-sm mb-2">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          <strong>Joint solve:</strong>
          <span className="capitalize">{jobStatus.status}</span>
        </div>
        <div className="w-full bg-gray-200 h-2 rounded overflow-hidden">
          <div className="h-2 bg-blue-600 transition-all" style={{ width: `${pct}%` }} />
        </div>
        <div className="text-xs text-muted-foreground mt-1">
          {pct.toFixed(0)}%
          {jobStatus.processed !== undefined && jobStatus.total !== undefined && (
            <span>
              {" "}
              | detecting {jobStatus.processed}/{jobStatus.total}
            </span>
          )}
        </div>
      </div>
    );
  }

  if (jobStatus.status === "failed") {
    return (
      <div role="alert" className="p-3 border rounded bg-red-50 text-red-700 text-sm">
        <AlertTriangle className="h-4 w-4 inline mr-2" />
        Joint solve failed: {jobStatus.error}
      </div>
    );
  }

  // Completed: the reprojection RMS is the quality number. The optimizer's convergence flag is not
  // shown: its strict 1e-4 px stopping tolerance reads "did not converge" on excellent sub-pixel fits.
  // The poll refused a completed status without its units (`readCompleted`), so they are stated.
  const unit = jobStatus.rms_units;
  // The poll checked every camera's RMS when the job completed, so this read does not throw.
  const perCam = readJointCameraRms(jobStatus.cameras, jobStatus.per_camera_rms, "joint/generate/status");
  const overall = jobStatus.rms_px;
  return (
    <div className="p-3 border rounded bg-green-50 text-green-700 text-sm">
      <CheckCircle2 className="h-4 w-4 inline mr-2" />
      Joint model generated
      {typeof overall === "number" && Number.isFinite(overall) && (
        <span className="ml-2">— reprojection RMS {overall.toFixed(2)} {unit}</span>
      )}
      <span className="ml-1 text-green-600">
        (per camera: {perCam.map(({ camera, rms }) => `camera ${camera} ${rms.toFixed(2)}`).join(", ")} {unit})
      </span>
      <ExcludedViewsLine views={jobStatus.excluded_views} />
      {jobStatus.persist_skipped && (
        <div className="mt-1 text-sm text-amber-700">
          The detections this solve made were not saved (the model is): {jobStatus.persist_skipped}
        </div>
      )}
      <FiguresSkippedLine skipped={jobStatus.figures_skipped} />
      {/* The poll checked it when the job completed, so this read does not throw. */}
      <FiguresUnwrittenLines unwritten={readFiguresUnwritten(jobStatus.figures_unwritten, "joint/generate/status")} />
    </div>
  );
};
