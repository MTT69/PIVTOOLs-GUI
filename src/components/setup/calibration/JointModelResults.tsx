"use client";

import React from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CalibrationFigureGallery } from "@/components/setup/CalibrationFigureGallery";
import type { JointCameraParams, JointModel, JointPlacement, JointPolynomialParams } from "@/lib/jointCalibration";
import { ExcludedViewsLine } from "./ExcludedViewsLine";
import { JointImageTable } from "./JointImageTable";
import { PoseDiversityPanel } from "./PoseDiversityPanel";

/** The joint solve is the Planar tab's multi-camera route; its figure requests name that method. */
const PLANAR_METHOD = "planar";

/** Cubic basis term labels, aligned with the backend basis order in PolynomialModel. */
const POLY_BASIS = ["1", "s", "s²", "s³", "t", "t²", "t³", "s·t", "s²·t", "s·t²"];

/** True when a per_camera entry carries pinhole intrinsics (vs the polynomial mm-RMS shape). */
function isPinholeParams(
  p: JointCameraParams | JointPolynomialParams | undefined,
): p is JointCameraParams {
  return !!p && "fx" in p;
}

const Metric: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div>
    <div className="text-muted-foreground text-xs">{label}</div>
    <div className="font-medium">{value}</div>
  </div>
);

const ParamRow: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="flex items-baseline justify-between gap-3">
    <span className="text-muted-foreground text-xs">{label}</span>
    <span className="font-mono text-xs">{value}</span>
  </div>
);

/**
 * The saved joint model of a multi-camera rig: per-camera RMS and parameters (the pinhole
 * intrinsics and pose, or the polynomial's fitted cubic), the pose-diversity diagnostic, the
 * baselines, every image's row (how it was labelled and its RMS), and the proof figures.
 */
export const JointModelResults: React.FC<{
  model: JointModel;
  cameraOptions: number[];
  sourcePathIdx: number;
  /** The stored placements, for the board index a placed image's row names. */
  placements: JointPlacement[];
}> = ({ model, cameraOptions, sourcePathIdx, placements }) => {
  const cams = (model.cameras && model.cameras.length ? model.cameras : cameraOptions)
    .slice()
    .sort((a, b) => a - b);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Joint Model Results</CardTitle>
        <CardDescription>
          {model.model_type === "polynomial"
            ? "Per-camera polynomial maps fitted in one shared global frame"
            : "One shared released board, jointly solved across all cameras"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {model.model_type === "polynomial" ? (
          <>
            <table className="text-sm">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="pr-6 pb-1">Camera</th>
                  <th className="pr-6 pb-1">RMS X (mm)</th>
                  <th className="pb-1">RMS Y (mm)</th>
                </tr>
              </thead>
              <tbody>
                {cams.map((cam) => {
                  const r = model.per_camera?.[String(cam)];
                  const poly = r && "rms_x_mm" in r ? r : undefined;
                  return (
                    <tr key={cam}>
                      <td className="pr-6 font-medium">{cam}</td>
                      <td className="pr-6 font-mono">{poly ? poly.rms_x_mm.toFixed(4) : "—"}</td>
                      <td className="font-mono">{poly ? poly.rms_y_mm.toFixed(4) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <ExcludedViewsLine views={model.excluded_views} />
            {model.missing_cameras && model.missing_cameras.length > 0 && (
              <div className="mt-1 text-sm text-amber-700">
                No polynomial record for{" "}
                {model.missing_cameras.map((c) => `Cam ${c}`).join(", ")} — the model is
                partial; regenerate it.
              </div>
            )}

            {/* The fitted cubic per camera: pixel normalisation and the two 10-term coefficient
                vectors (image px to world mm), the polynomial analogue of the pinhole card. */}
            <div className="grid md:grid-cols-2 gap-3">
              {cams.map((cam) => {
                const r = model.per_camera?.[String(cam)];
                const poly = r && "coeffs_x" in r ? r : undefined;
                if (!poly) return null;
                return (
                  <div key={cam} className="border rounded p-3 text-sm space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">Camera {cam}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        RMS ({poly.rms_x_mm.toFixed(4)}, {poly.rms_y_mm.toFixed(4)}) mm ·{" "}
                        {poly.image_width} × {poly.image_height}
                      </span>
                    </div>
                    <ParamRow label="Normalisation x0, sx" value={`${poly.x0.toFixed(1)}, ${poly.sx.toFixed(1)} px`} />
                    <ParamRow label="Normalisation y0, sy" value={`${poly.y0.toFixed(1)}, ${poly.sy.toFixed(1)} px`} />
                    <div className="pt-1">
                      <div className="text-muted-foreground text-xs mb-0.5">Cubic coefficients (X mm, Y mm)</div>
                      <table className="font-mono text-[11px] w-full">
                        <tbody>
                          {POLY_BASIS.map((b, i) => (
                            <tr key={b}>
                              <td className="pr-3 text-muted-foreground">{b}</td>
                              <td className="pr-3 text-right">{poly.coeffs_x[i]?.toExponential(3) ?? "—"}</td>
                              <td className="text-right">{poly.coeffs_y[i]?.toExponential(3) ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
              <Metric label="Overall RMS" value={`${model.rms_px?.toFixed(4) ?? "—"} px`} />
              <Metric label="Board dots" value={String(model.n_board_dots ?? "—")} />
              <Metric label="Spacing" value={`${model.spacing_mm?.toFixed(2) ?? "—"} mm`} />
              <Metric label="Release" value={model.board_release ?? "—"} />
              {/* Cross-camera board agreement is 0 by construction for a joint solve (one shared
                  board), and the optimizer's convergence flag reads "no" on excellent sub-pixel
                  fits, so neither is shown: the overall RMS is the quality number. */}
            </div>
            <ExcludedViewsLine views={model.excluded_views} />
            {model.k2_fixed_cameras && model.k2_fixed_cameras.length > 0 && (
              <div className="text-sm text-muted-foreground">
                Radial k2 held fixed, not fitted, for {model.k2_fixed_cameras.length === 1 ? "camera" : "cameras"}{" "}
                {model.k2_fixed_cameras.join(", ")}: too few labelled images to fit it (the fix-k2 setting).
              </div>
            )}

            {/* Per-camera intrinsics and extrinsics (camera position and rotation relative to the
                board). Focal length is px only: mm would need the sensor pixel size. */}
            <div className="grid md:grid-cols-2 gap-3">
              {cams.map((cam) => {
                const p = model.per_camera?.[String(cam)];
                const rms = model.per_camera_rms?.[String(cam)];
                const sz = model.image_sizes?.[String(cam)];
                if (!isPinholeParams(p)) {
                  return (
                    <div key={cam} className="border rounded p-3 text-sm">
                      <div className="font-semibold mb-1">Camera {cam}</div>
                      <div className="text-muted-foreground">
                        RMS {rms !== undefined ? `${rms.toFixed(4)} px` : "—"}
                        {sz ? ` · ${sz[0]} × ${sz[1]}` : ""}
                      </div>
                    </div>
                  );
                }
                const k3 = p.dist[4];
                return (
                  <div key={cam} className="border rounded p-3 text-sm space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">Camera {cam}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        RMS {p.rms_px.toFixed(4)} px · {p.image_size[0]} × {p.image_size[1]}
                      </span>
                    </div>
                    <ParamRow
                      label="Focal length f"
                      value={`${p.fx.toFixed(2)} px${Math.abs(p.fx - p.fy) > 1e-6 ? ` (fy ${p.fy.toFixed(2)})` : ""}`}
                    />
                    <ParamRow label="Principal point" value={`(${p.cx.toFixed(2)}, ${p.cy.toFixed(2)}) px`} />
                    <ParamRow
                      label="Radial k1, k2"
                      value={`${p.dist[0].toExponential(3)}, ${p.dist[1].toExponential(3)}${model.k2_fixed_cameras?.includes(cam) ? " (k2 fixed)" : ""}`}
                    />
                    <ParamRow label="Tangential p1, p2" value={`${p.dist[2].toExponential(3)}, ${p.dist[3].toExponential(3)}`} />
                    {k3 !== undefined && Math.abs(k3) > 0 && <ParamRow label="Radial k3" value={k3.toExponential(3)} />}
                    <ParamRow label="Position rel. board" value={`(${p.position_mm.map((x) => x.toFixed(1)).join(", ")}) mm`} />
                    <ParamRow label="Rotation" value={`(${p.rotation_deg.map((x) => x.toFixed(2)).join(", ")})°`} />
                  </div>
                );
              })}
            </div>

            {/* null: the record predates the diagnostic, so nothing is shown (no fabricated all-clear). */}
            {model.pose_diversity && <PoseDiversityPanel pd={model.pose_diversity} />}

            {model.baselines_mm && Object.keys(model.baselines_mm).length > 0 && (
              <div className="text-sm">
                <span className="text-muted-foreground">Baselines: </span>
                <span className="font-mono">
                  {Object.entries(model.baselines_mm).map(([k, v]) => `${k}: ${v.toFixed(1)} mm`).join("  ·  ")}
                </span>
              </div>
            )}
          </>
        )}

        <JointImageTable images={model.images} placements={placements} />

        {/* Proof figures written beside the joint record; nothing when none exist. */}
        <CalibrationFigureGallery
          query={{ joint: 1, method: PLANAR_METHOD, source_path_idx: sourcePathIdx }}
          trigger={model}
        />
      </CardContent>
    </Card>
  );
};
