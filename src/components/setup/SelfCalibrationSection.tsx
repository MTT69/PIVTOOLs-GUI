"use client";
import React, { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { useSelfCalibration } from "@/hooks/useSelfCalibration";
import { fixedOrNotFinite } from "@/lib/selfCalibration";
import { type NumberFieldRule, parseNumberField } from "@/lib/numberField";
import { FiguresUnwrittenLines } from "@/components/setup/calibration/FiguresUnwrittenLines";

/** The image pairs correlated: a whole number of at least 1, the settings schema's rule for fit.self_cal_n_images. */
const IMAGE_COUNT: NumberFieldRule = { kind: 'integer', min: 1 };
/**
 * The correlation window sides (px) and overlaps (%) offered. A saved run's value that is not
 * one of them is offered too, labelled as the saved run's, so the box shows what Run sends.
 */
const WINDOW_SIZES = [32, 64, 128];
const OVERLAPS = [25, 50, 75];

interface SelfCalibrationSectionProps {
  cam1: number;
  cam2: number;
  hasModel: boolean;
  sourcePathIdx: number;
  /** The source settings' fit.self_cal_n_images, null until they load. */
  settingsNImages: number | null;
  /** Read the saved model again: a completed run changed it. */
  onBaked: () => unknown;
}

/**
 * Stereo self-calibration (Wieneke 2005) on the calibration backend. Slots into the
 * stereo tabs below the model results, gated on a saved stereo model. Recovers the
 * laser-sheet Z-offset and tilt from the recorded particle images and bakes that
 * correction into both camera models (the DaVis convention), so 3C reconstruction sits
 * on the true sheet. To undo, regenerate the stereo model and re-run.
 */
export const SelfCalibrationSection: React.FC<SelfCalibrationSectionProps> = ({
  cam1, cam2, hasModel, sourcePathIdx, settingsNImages, onBaked,
}) => {
  const sc = useSelfCalibration(cam1, cam2, sourcePathIdx, settingsNImages, onBaked);
  const [nImagesInput, setNImagesInput] = useState(String(sc.nImages ?? ""));
  // The entry as typed: a count it reads as is used at once; one it cannot read is refused on
  // the line and Run waits, never changed to another count.
  const nImagesRead = parseNumberField(nImagesInput, IMAGE_COUNT);

  // A count from elsewhere (the settings, a saved run) replaces the text unless the text already reads as it.
  React.useEffect(() => {
    setNImagesInput((text) => {
      const read = parseNumberField(text, IMAGE_COUNT);
      return read.ok && read.value === sc.nImages ? text : String(sc.nImages ?? "");
    });
  }, [sc.nImages]);

  if (!hasModel) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Self-Calibration
          {sc.hasSelfCal && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
              <CheckCircle2 className="h-3 w-3 mr-1" />
              Baked into model
            </span>
          )}
        </CardTitle>
        <CardDescription>
          Correct laser-sheet misalignment (Wieneke 2005) from the recorded particle
          images. Recovers the sheet Z-offset and tilt and bakes the correction into
          both camera models, so 3C reconstruction sits on the true sheet. To undo,
          regenerate the stereo model and re-run.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Source dataset for the correlation frames */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <Label className="text-xs">Particle-image dataset (base path)</Label>
            <Select
              value={String(sc.basePathIdx)}
              onValueChange={(v) => sc.setBasePathIdx(parseInt(v))}
            >
              <SelectTrigger className="h-8">
                <SelectValue placeholder={sc.basePaths.length ? "Select a dataset" : "No PIV dataset"} />
              </SelectTrigger>
              <SelectContent>
                {sc.basePaths.map((p, i) => (
                  <SelectItem key={i} value={String(i)} title={p}>
                    {p.split(/[\\/]/).filter(Boolean).slice(-2).join("/") || p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {sc.basePathsError && (
              <p role="alert" className="mt-1 text-xs text-red-600 whitespace-pre-wrap">{sc.basePathsError}</p>
            )}
            {!sc.basePathsError && sc.basePaths.length === 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                No PIV dataset (base path) is configured; add one in Setup.
              </p>
            )}
          </div>
          <div className="flex items-end gap-2 pb-1">
            <Switch id="sc-filters" checked={sc.applyFilters} onCheckedChange={sc.setApplyFilters} />
            <Label htmlFor="sc-filters" className="text-xs">
              Apply PIV pre-filters (recommended; removes static background)
            </Label>
          </div>
        </div>

        {/* Parameters */}
        <div className="space-y-3">
          <h4 className="text-sm font-semibold">Parameters</h4>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <Label className="text-xs">Number of Images</Label>
              <Input type="text" inputMode="numeric" value={nImagesInput}
                onChange={(e) => {
                  setNImagesInput(e.target.value);
                  const read = parseNumberField(e.target.value, IMAGE_COUNT);
                  if (read.ok) sc.setNImages(read.value);
                }} className="h-8" />
              {!nImagesRead.ok && sc.nImages !== null && (
                <p className="text-xs text-red-600">Number of Images: {nImagesRead.error}</p>
              )}
            </div>
            <div>
              <Label className="text-xs">Window Size (px)</Label>
              <Select value={String(sc.windowSize)} onValueChange={(v) => sc.setWindowSize(parseInt(v))}>
                <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {WINDOW_SIZES.map((w) => <SelectItem key={w} value={String(w)}>{w}</SelectItem>)}
                  {!WINDOW_SIZES.includes(sc.windowSize) && (
                    <SelectItem value={String(sc.windowSize)}>{sc.windowSize} px (saved run)</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Overlap (%)</Label>
              <Select value={String(sc.overlap)} onValueChange={(v) => sc.setOverlap(parseFloat(v))}>
                <SelectTrigger className="h-8"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {OVERLAPS.map((o) => <SelectItem key={o} value={String(o)}>{o}%</SelectItem>)}
                  {!OVERLAPS.includes(sc.overlap) && (
                    <SelectItem value={String(sc.overlap)}>{sc.overlap}% (saved run)</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        <Button onClick={sc.runSelfCalibration} disabled={sc.isRunning || sc.nImages === null || !nImagesRead.ok} className="bg-blue-600 hover:bg-blue-700 text-white">
          {sc.isRunning ? (<><Loader2 className="h-4 w-4 mr-2 animate-spin" />Running Self-Calibration...</>) : "Run Self-Calibration"}
        </Button>

        {sc.isRunning && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-sm">
              <span className="text-muted-foreground">{sc.jobStatus || "Starting..."}</span>
              <span className="font-medium">{sc.jobProgress}%</span>
            </div>
            <div className="w-full bg-muted rounded-full h-2">
              <div className="bg-blue-600 h-2 rounded-full transition-all duration-300" style={{ width: `${sc.jobProgress}%` }} />
            </div>
          </div>
        )}

        {sc.error && (
          <Alert variant="destructive" role="alert">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="whitespace-pre-wrap break-words">{sc.error}</AlertDescription>
          </Alert>
        )}

        {/* Results */}
        {sc.result && (
          <div className="space-y-4">
            <h4 className="text-sm font-semibold flex items-center gap-2">
              This run&apos;s correction (added to the baked sheet)
              {sc.result.converged ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">Converged</span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">Did not converge</span>
              )}
            </h4>
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="p-3 bg-muted rounded"><div className="text-xs text-muted-foreground">Z-offset</div><div className="text-sm font-semibold">{fixedOrNotFinite(sc.result.z_offset, 4, " mm")}</div></div>
              <div className="p-3 bg-muted rounded"><div className="text-xs text-muted-foreground">Tilt X</div><div className="text-sm font-semibold">{fixedOrNotFinite(sc.result.tilt_x_deg, 4, "°")}</div></div>
              <div className="p-3 bg-muted rounded"><div className="text-xs text-muted-foreground">Tilt Y</div><div className="text-sm font-semibold">{fixedOrNotFinite(sc.result.tilt_y_deg, 4, "°")}</div></div>
              <div className="p-3 bg-muted rounded"><div className="text-xs text-muted-foreground">Final RMS</div><div className="text-sm font-semibold">{fixedOrNotFinite(sc.result.final_rms_disparity, 4, " px")}</div></div>
              <div className="p-3 bg-muted rounded"><div className="text-xs text-muted-foreground">Iterations</div><div className="text-sm font-semibold">{sc.result.n_iterations}</div></div>
              <div className="p-3 bg-muted rounded"><div className="text-xs text-muted-foreground">Converged</div><div className="text-sm font-semibold">{sc.result.converged ? "Yes" : "No"}</div></div>
            </div>
            <FiguresUnwrittenLines unwritten={sc.result.figures_unwritten} />

            {sc.result.history.length > 0 && (
              <details className="border rounded">
                <summary className="p-3 cursor-pointer text-sm font-semibold">Convergence History ({sc.result.history.length} iterations)</summary>
                <div className="p-3 pt-0 overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b">
                        <th className="text-left p-1.5">Iter</th>
                        <th className="text-right p-1.5">RMS (px)</th>
                        <th className="text-right p-1.5">&Delta;Z (mm)</th>
                        <th className="text-right p-1.5">&Delta;tilt_x (rad)</th>
                        <th className="text-right p-1.5">&Delta;tilt_y (rad)</th>
                        <th className="text-right p-1.5">Z total (mm)</th>
                        <th className="text-right p-1.5">tilt_x total (rad)</th>
                        <th className="text-right p-1.5">tilt_y total (rad)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sc.result.history.map((h) => (
                        <tr key={h.iteration} className="border-b last:border-0">
                          <td className="p-1.5">{h.iteration}</td>
                          <td className="text-right p-1.5 font-mono">{fixedOrNotFinite(h.rms_disparity, 4)}</td>
                          <td className="text-right p-1.5 font-mono">{fixedOrNotFinite(h.delta_z, 4)}</td>
                          <td className="text-right p-1.5 font-mono">{fixedOrNotFinite(h.delta_tilt_x, 6)}</td>
                          <td className="text-right p-1.5 font-mono">{fixedOrNotFinite(h.delta_tilt_y, 6)}</td>
                          <td className="text-right p-1.5 font-mono">{fixedOrNotFinite(h.cumulative_z, 4)}</td>
                          <td className="text-right p-1.5 font-mono">{fixedOrNotFinite(h.cumulative_tilt_x, 6)}</td>
                          <td className="text-right p-1.5 font-mono">{fixedOrNotFinite(h.cumulative_tilt_y, 6)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </div>
        )}

        {/* Total sheet baked into the record, across every run (shown alongside a fresh run's
            increment, so the two are never confused). RMS/iterations are the last run's. */}
        {sc.hasSelfCal && sc.status && (
          <div className="p-3 bg-muted rounded text-sm">
            <div className="font-semibold mb-1">
              Total sheet ({sc.status.n_bakes} run{sc.status.n_bakes === 1 ? "" : "s"})
            </div>
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div>Z-offset: <span className="font-mono">{fixedOrNotFinite(sc.status.z_offset, 4, " mm")}</span></div>
              <div>Tilt X: <span className="font-mono">{fixedOrNotFinite(sc.status.tilt_x_deg, 4, "°")}</span></div>
              <div>Tilt Y: <span className="font-mono">{fixedOrNotFinite(sc.status.tilt_y_deg, 4, "°")}</span></div>
              <div>RMS: <span className="font-mono">{fixedOrNotFinite(sc.status.final_rms_disparity, 4, " px")}</span></div>
              <div>Iterations: <span className="font-mono">{sc.status.n_iterations}</span></div>
              <div>Converged: <span className="font-mono">{sc.status.converged ? "Yes" : "No"}</span></div>
            </div>
          </div>
        )}

        {/* Diagnostic figures gallery (saved into the calibration source folder) */}
        {sc.figures.length > 0 && (
          <details className="border rounded" open>
            <summary className="p-3 cursor-pointer text-sm font-semibold">Diagnostic Figures ({sc.figures.length})</summary>
            <div className="p-3 pt-0 grid grid-cols-1 md:grid-cols-2 gap-3">
              {sc.figures.map((name) => (
                <a key={name} href={sc.figureUrl(name)} target="_blank" rel="noreferrer"
                  className="border rounded overflow-hidden bg-white hover:ring-2 hover:ring-blue-400">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={sc.figureUrl(name)} alt={name} className="w-full h-auto" />
                  <div className="px-2 py-1 bg-muted text-xs text-muted-foreground">{name}</div>
                </a>
              ))}
            </div>
          </details>
        )}
      </CardContent>
    </Card>
  );
};

export default SelfCalibrationSection;
