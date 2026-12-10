"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Camera, CheckCircle2, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NumberField } from "@/components/shared/NumberField";
import { PathPicker } from "@/components/shared/PathPicker";
import { CameraName, CameraSelectItem } from "@/components/shared/CameraName";
import { CameraIdentityProvider } from "@/contexts/CameraIdentityContext";
import CalibrationImageViewer, { type FrameDetectionData } from "@/components/viewer/CalibrationImageViewer";
import type { MarkerPoint, OverlayLine } from "@/components/viewer/zoomableCanvas";
import { ValidationAlert } from "@/components/setup/ValidationAlert";
import { SetActiveButton } from "@/components/setup/SetActiveButton";
import { ApplyDatasetButtons, ApplyJobsStatus, defaultDatasetIdx } from "@/components/setup/ApplyToDatasets";
import { FirstFrameNumber } from "@/components/setup/FirstFrameNumber";
import { CameraSubfolderInputs, Im7SubfolderToggle, usesCameraFolders } from "@/components/setup/CameraSubfolderInputs";
import { CalibrationSourceLine } from "@/components/setup/CalibrationSourceLine";
import { SourceDiagnosis } from "@/components/setup/SourceDiagnosis";
import { ChangedSinceGenerate } from "@/components/setup/ChangedSinceGenerate";
import { CalibrationFigureGallery } from "@/components/setup/CalibrationFigureGallery";
import { SelfCalibrationSection } from "@/components/setup/SelfCalibrationSection";
import { InterpolatorSelect } from "@/components/setup/InterpolatorSelect";
import { BoardPicker } from "@/components/setup/calibration/BoardPicker";
import { ViewStatusList } from "@/components/setup/calibration/ViewStatusList";
import { ClicksIgnoredNote, RedetectNotice } from "@/components/setup/calibration/DetectionNotices";
import { FiguresUnwrittenLines } from "@/components/setup/calibration/FiguresUnwrittenLines";
import { ClickPanel } from "@/components/setup/calibration/ClickPanel";
import { PairSaveRow, SameDotsPair, type SameDotsSide } from "@/components/setup/calibration/SameDotsPair";
import { FramePanel, Z_AXIS_TEXT } from "@/components/setup/calibration/FramePanel";
import { FRAME_NUMBER, MIN_CORNERS, VIEW_COUNT, numOrNull, positiveIntOrNull } from "@/hooks/calibration/shared";
import { ANY_NUMBER_OR_AUTO, numberFieldText } from "@/lib/numberField";
import { type BoardBlock } from "@/lib/calibrationBoard";
import { LEVEL_LABEL, viewKey } from "@/lib/calibrationClicks";
import {
  type StereoConfig, type StereoModel, STEREO_CONFIGS, useStereoCalibration,
} from "@/hooks/calibration/useStereoCalibration";
import type { SteppedPose } from "@/hooks/calibration/useSteppedStereo";

interface StereoCalibrationProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  cameraOptions: number[];
  sourcePaths: string[];
  refetchConfig: () => Promise<void>;
}

/** `calibration.active` of this tab. */
const STEREO_METHOD = "stereo";

/** What each stereo configuration means to the user. */
const STEREO_CONFIG_TEXT: Record<StereoConfig, string> = {
  auto: "Auto (read from the detections)",
  same_side: "Same side (both cameras see the front face)",
  transmission: "Transmission (one camera sees the plate from behind)",
};

/** Overlay colours of a stepped board's two levels (detector level 0 is nearer the camera). */
const LEVEL_COLOR: Record<number, string> = { 0: "rgba(80, 140, 255, 1)", 1: "rgba(255, 120, 120, 1)" };

/** A stepped pose's dots in their levels' colours. */
function steppedPoints(pose: SteppedPose): { x: number; y: number; color: string }[] {
  return pose.points.map(([x, y], k) => ({ x, y, color: LEVEL_COLOR[pose.level[k]] }));
}

/** Grid lines of one stepped pose, each lattice on its own: the two lattices share drawing indices. */
function steppedLines(pose: SteppedPose): OverlayLine[] {
  const at = new Map<string, number>();
  pose.indices.forEach(([i, j], k) => at.set(`${pose.lattice[k]}|${i},${j}`, k));
  const lines: OverlayLine[] = [];
  pose.indices.forEach(([i, j], k) => {
    const [x1, y1] = pose.points[k];
    const color = LEVEL_COLOR[pose.level[k]];
    for (const key of [`${pose.lattice[k]}|${i + 1},${j}`, `${pose.lattice[k]}|${i},${j + 1}`]) {
      const n = at.get(key);
      if (n !== undefined) lines.push({ x1, y1, x2: pose.points[n][0], y2: pose.points[n][1], color });
    }
  });
  return lines;
}

/** The world frame a generate will take, before there is a saved model to draw it from. */
function pendingFrameText(board: BoardBlock | null, datumClicked: boolean): string {
  if (datumClicked) return "from your 3 clicks (origin, +X, +Y) on camera 1's datum view";
  if (board == null) return "from the board, once one is chosen";
  if (board.kind === "preset") return "from the board's fiducial marks on camera 1's datum view";
  if (board.kind === "charuco") {
    return "image-anchored on camera 1's datum view (+X the board axis nearest image-right, +Y the axis nearest image-up, the origin the board's bottom-left corner), unless you click the origin, +X and +Y corners there";
  }
  return "from 3 clicks on camera 1's datum view, which a custom dot board needs";
}

export const StereoCalibration: React.FC<StereoCalibrationProps> = ({
  config, updateConfig, cameraOptions, sourcePaths, refetchConfig,
}) => {
  const s = useStereoCalibration(cameraOptions, refetchConfig);
  const { core, clicks } = s;
  const { cam1, cam2, activeCam, setActiveCam, datumFrame, sourcePathIdx, board } = core;

  // ---------- Viewer: the shown camera and view, the overlay, the click session ----------
  const [currentFrame, setCurrentFrame] = useState<number | null>(null);
  const handleFrameChange = useCallback((idx: number) => setCurrentFrame(idx), []);
  const shownCam = activeCam ?? cam1;
  const { isStepped, loadPose } = s;
  useEffect(() => {
    if (isStepped && shownCam != null && currentFrame != null) void loadPose(shownCam, currentFrame);
  }, [isStepped, shownCam, currentFrame, loadPose]);

  /** One camera's detected points by view, as the viewers draw them; undefined when it has none. */
  const detectionsOf = useCallback((cam: number): Record<number, FrameDetectionData> | undefined => {
    const out: Record<number, FrameDetectionData> = {};
    if (isStepped) {
      for (const [f, pose] of Object.entries(s.steppedOverlay[cam] ?? {})) {
        out[Number(f)] = { grid_points: pose.points, grid_indices: pose.indices };
      }
    } else {
      for (const [f, det] of Object.entries(core.detections[cam] ?? {})) {
        out[Number(f)] = { grid_points: det.grid_points, grid_indices: det.grid_indices };
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }, [isStepped, s.steppedOverlay, core.detections]);
  const savedDetections = useMemo(
    () => (shownCam == null ? undefined : detectionsOf(shownCam)), [shownCam, detectionsOf]);

  // A stepped pose is drawn level by level, each lattice's grid on its own.
  const steppedShown = isStepped && shownCam != null && currentFrame != null && core.showOverlay
    ? s.steppedOverlay[shownCam]?.[currentFrame] ?? null
    : null;
  const steppedShownPoints = useMemo(() => (steppedShown ? steppedPoints(steppedShown) : undefined), [steppedShown]);
  const steppedGrid = useMemo(() => (steppedShown ? steppedLines(steppedShown) : undefined), [steppedShown]);

  const target = clicks.target;
  const onTarget = target != null && shownCam === target.camera && currentFrame === target.frame;
  const pointNoun = board?.kind === "charuco" ? "corner" : "dot";
  const markers: MarkerPoint[] = onTarget ? clicks.markers : [];

  // ---------- Both cameras at a view tied by clicks, side by side ----------
  const { sameDots } = s;
  const pairFrame = sameDots.frame;
  useEffect(() => {
    if (!isStepped || pairFrame == null || cam1 == null || cam2 == null) return;
    void loadPose(cam1, pairFrame);
    void loadPose(cam2, pairFrame);
  }, [isStepped, pairFrame, cam1, cam2, loadPose]);
  /** One camera's side of the pair: its clicks, and what its viewer draws (a stepped pose level by level). */
  const pairSide = (picks: typeof sameDots.a, cam: number, frame: number): SameDotsSide => {
    const pose = isStepped && core.showOverlay ? s.steppedOverlay[cam]?.[frame] ?? null : null;
    return {
      picks,
      title: <><CameraName camera={cam} />{cam === cam1 ? " (camera 1)" : " (camera 2)"}, view {frame}</>,
      note: cam === cam1 && frame === datumFrame ? "These clicks also set the world frame." : null,
      detections: detectionsOf(cam),
      overlayPoints: pose ? steppedPoints(pose) : undefined,
      overlayLines: pose ? steppedLines(pose) : undefined,
    };
  };

  // ---------- Form fields ----------
  const basePaths: string[] = config.paths.base_paths;
  const model = s.stereoModel;
  const hasModel = model != null;

  if (cameraOptions.length < 2) {
    return (
      <Card>
        <CardHeader><CardTitle>Stereo calibration</CardTitle></CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Stereo calibration needs two cameras. Set the camera count in Setup to 2 or more.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <CameraIdentityProvider identities={core.cameraIdentities}>
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Stereo calibration</CardTitle>
          <CardDescription>
            Two pinhole cameras and their relative pose, for 3-component vectors. The board picks the detector;
            the world frame is camera 1&apos;s.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {core.loadError && (
            <div role="alert" className="text-sm text-red-700 flex items-center gap-1">
              <AlertTriangle className="h-4 w-4 shrink-0" />{core.loadError}
            </div>
          )}
          {s.modelReadError && (
            <div role="alert" className="text-sm text-red-700 flex items-center gap-1">
              <AlertTriangle className="h-4 w-4 shrink-0" />{s.modelReadError}
            </div>
          )}

          {/* ---------- Camera pair ---------- */}
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">Cameras</h3>
            <div className="grid md:grid-cols-3 gap-4">
              <div>
                <label className="text-sm font-medium">Base path</label>
                <Select value={String(sourcePathIdx)} onValueChange={(v) => core.setSourcePathIdx(Number(v))}>
                  <SelectTrigger><SelectValue placeholder="Pick base path" /></SelectTrigger>
                  <SelectContent>
                    {sourcePaths.map((p, i) => <SelectItem key={i} value={String(i)}>{p}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">
                  Which calibration source this tab edits, one per PIV source path (Settings → Directories).
                </p>
              </div>
              <div>
                <label className="text-sm font-medium">Camera 1 (sets the world frame)</label>
                <Select value={cam1 == null ? undefined : String(cam1)} onValueChange={(v) => core.setCam1(Number(v))}
                  disabled={!core.formReady}>
                  <SelectTrigger><SelectValue placeholder="loading" /></SelectTrigger>
                  <SelectContent>
                    {cameraOptions.map((c) => <CameraSelectItem key={c} camera={c} disabled={c === cam2} />)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm font-medium">Camera 2</label>
                <Select value={cam2 == null ? undefined : String(cam2)} onValueChange={(v) => core.setCam2(Number(v))}
                  disabled={!core.formReady}>
                  <SelectTrigger><SelectValue placeholder="loading" /></SelectTrigger>
                  <SelectContent>
                    {cameraOptions.map((c) => <CameraSelectItem key={c} camera={c} disabled={c === cam1} />)}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </section>

          {!core.formReady || cam1 == null || cam2 == null || datumFrame == null ? (
            !core.loadError && <p className="text-sm text-muted-foreground">Loading the calibration settings…</p>
          ) : (
            <>
              {/* ---------- Images ---------- */}
              <section className="space-y-4 border-t pt-4">
                <h3 className="text-sm font-semibold">Images</h3>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Calibration images location</label>
                  <PathPicker
                    value={core.calibrationSources[sourcePathIdx] || ""}
                    onChange={core.setSourcePath}
                    onPick={core.pickSourcePath}
                    onBlurPath={core.leaveSourcePath}
                    placeholder="/path/to/calibration/images"
                    aria-label="Calibration images location"
                    dialogTitle="Choose the calibration images"
                  />
                  <CalibrationSourceLine
                    line={core.sourceLine}
                    onPickRecording={core.pickSourcePath}
                    onApplyCameras={core.applyDetectedCameras}
                  />
                </div>
                <div className="grid md:grid-cols-3 gap-4">
                  <div>
                    <label className="text-sm font-medium">Image type</label>
                    <Select value={core.imageType || undefined} onValueChange={core.setImageType}>
                      <SelectTrigger><SelectValue placeholder="Pick the image type" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="standard">Standard (TIFF/PNG/JPG)</SelectItem>
                        <SelectItem value="cine">Phantom CINE</SelectItem>
                        <SelectItem value="lavision_set">LaVision recording (.set + .ims folder)</SelectItem>
                        <SelectItem value="lavision_im7">LaVision images (.im7)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <label className="text-sm font-medium">Image format</label>
                    <Input value={core.imageFormat} onChange={(e) => core.setImageFormat(e.target.value)} placeholder="calib%05d.tif" />
                  </div>
                  <div>
                    <label className="text-sm font-medium">Number of views</label>
                    <NumberField
                      value={positiveIntOrNull(core.numImages)}
                      rule={VIEW_COUNT}
                      placeholder="auto"
                      onCommit={(v) => { core.setNumImages(numberFieldText(v)); return true; }}
                    />
                    <p className="text-xs text-muted-foreground mt-1">Blank counts the images found.</p>
                    {core.autoViewCountText && <p className="text-xs text-muted-foreground">{core.autoViewCountText}</p>}
                  </div>
                </div>
                {core.zeroBasedIndexing != null && (
                  <FirstFrameNumber imageType={core.imageType} zeroBased={core.zeroBasedIndexing} onChange={core.setZeroBasedIndexing} />
                )}
                {core.useCameraSubfolders != null && (
                  <>
                    <Im7SubfolderToggle
                      id="stereo-use-camera-subfolders"
                      imageType={core.imageType}
                      cameraCount={config?.paths?.camera_count}
                      checked={core.useCameraSubfolders}
                      onCheckedChange={core.setUseCameraSubfolders}
                    />
                    {usesCameraFolders(core.imageType, config?.paths?.camera_count, core.useCameraSubfolders) && (
                      <CameraSubfolderInputs
                        cameras={[cam1, cam2]}
                        cameraSubfolders={core.cameraSubfolders}
                        setSubfolderFor={core.setSubfolderFor}
                        sourcePath={core.calibrationSources[sourcePathIdx] || ""}
                      />
                    )}
                  </>
                )}
                {core.validation && (
                  <div className="space-y-1">
                    <ValidationAlert
                      validation={{ valid: core.validation.valid, checked: !core.validating, error: core.validation.error || null }}
                      pendingLabel="Validating…"
                      customSuccessMessage={core.validation.valid
                        ? `Found ${core.validation.matching_count} matching view pairs` : undefined}
                    />
                    {!core.validating && (
                      <div className="flex gap-4 text-xs">
                        {[cam1, cam2].map((c) => {
                          const v = core.validation?.cameras[c];
                          return v ? (
                            <span key={c} className={v.valid ? "text-green-700" : "text-red-700"}>
                              Camera {c}: {v.found_count} images{v.error ? ` (${v.error})` : ""}
                            </span>
                          ) : null;
                        })}
                      </div>
                    )}
                  </div>
                )}
                <SourceDiagnosis entries={core.diagnosis} onApply={core.applySuggestion} busy={core.validating} />
                {core.skippedRecords.length > 0 && (
                  <div role="alert" className="text-xs text-amber-700 space-y-0.5">
                    <p>These saved models could not be read when this settings form was built from them:</p>
                    {core.skippedRecords.map((r) => <p key={r} className="font-mono">{r}</p>)}
                  </div>
                )}
              </section>

              {/* ---------- Board ---------- */}
              <section className="space-y-2 border-t pt-4">
                <h3 className="text-sm font-semibold">Board</h3>
                <BoardPicker board={board} loaded={core.formReady} onChange={core.setBoard} idPrefix="stereo" />
              </section>

              {/* ---------- Detect ---------- */}
              <section className="space-y-3 border-t pt-4">
                <h3 className="text-sm font-semibold">Detect</h3>
                <div className="grid md:grid-cols-3 gap-4">
                  <div>
                    <label className="text-sm font-medium">Datum view</label>
                    <NumberField value={datumFrame} rule={FRAME_NUMBER}
                      onCommit={(v) => { core.setDatumFrame(v); return true; }} />
                    <p className="text-xs text-muted-foreground mt-1">
                      The view (1-based) where camera 1 sets the world frame. Both cameras must label it.
                    </p>
                  </div>
                  {board?.kind === "charuco" && (
                    <div>
                      <label className="text-sm font-medium">Minimum corners</label>
                      <NumberField value={s.minCorners} rule={MIN_CORNERS}
                        onCommit={(v) => { s.setMinCorners(v); return true; }} />
                      <p className="text-xs text-muted-foreground mt-1">ChArUco corners a view needs to be used.</p>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <Button variant="outline" onClick={() => void s.detect()}
                    disabled={s.detecting || board == null || !core.validation?.valid}>
                    {s.detecting && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                    Detect both cameras
                  </Button>
                  {s.detecting && s.detectProgress != null && (
                    <span className="text-xs text-muted-foreground">{s.detectProgress.toFixed(0)}%</span>
                  )}
                  {board == null && <span className="text-xs text-muted-foreground">Choose a board first.</span>}
                </div>
                {s.detectError && (
                  <p role="alert" className="text-sm text-amber-700 flex items-center gap-1">
                    <AlertTriangle className="h-4 w-4 shrink-0" />{s.detectError}
                  </p>
                )}
                {core.detectionsStale && !isStepped && <p className="text-sm text-muted-foreground">{core.detectionsStale}</p>}
                <RedetectNotice reason={s.redetect} detecting={s.detecting} onDetect={() => void s.detect()} />
                <ClicksIgnoredNote sentence={s.clicksIgnored} />
                {board != null && board.kind !== "charuco" && s.views.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    The two cameras are matched dot for dot by their labels. Where either camera&apos;s view needs clicks,
                    click the same three dots (origin, +X and +Y) in both cameras at that view: at {isStepped
                      ? "the datum view"
                      : "every view both cameras detect"}. Click on either camera&apos;s row opens both side by side.
                  </p>
                )}
                {[cam1, cam2].map((cam) => {
                  const camViews = s.views.filter((v) => v.camera === cam);
                  const levels = s.datumLevels.find((d) => d.camera === cam);
                  return camViews.length === 0 ? null : (
                    <div key={cam} className="space-y-1">
                      <h4 className="text-sm font-medium flex items-center gap-1">
                        <CameraName camera={cam} />{cam === cam1 ? " (camera 1)" : " (camera 2)"}
                      </h4>
                      {levels && (
                        <p className="text-xs text-muted-foreground">
                          Datum view {levels.frame}: {levels.nNear} dots on the {LEVEL_LABEL[0]}, {levels.nFar} on the {LEVEL_LABEL[1]}.
                        </p>
                      )}
                      <ViewStatusList
                        views={camViews}
                        stored={s.storedClicks}
                        answers={s.answers}
                        skipped={s.skipped}
                        activeKey={target ? viewKey(target.camera, target.frame) : null}
                        canClick={s.canClick}
                        frameKey={viewKey(cam1, datumFrame)}
                        pointNoun={pointNoun}
                        note={s.tieNote}
                        onClick={(v, record) => { setActiveCam(v.camera); s.clickView(v, record); }}
                        onSkip={s.skip}
                        onUnskip={s.unskip}
                        onClearClicks={(v) => void clicks.removeClicks({ camera: v.camera, frame: v.frame })}
                        disabled={clicks.busy || s.detecting}
                      />
                    </div>
                  );
                })}
                <ClickPanel clicks={clicks} setsWorldFrame={target != null && target.camera === cam1 && target.frame === datumFrame}
                  pointNoun={pointNoun} />
                {pairFrame != null && (
                  <SameDotsPair
                    header={<div className="text-sm font-medium">Clicking both cameras at view {pairFrame}</div>}
                    first={pairSide(sameDots.a, cam1, pairFrame)}
                    second={pairSide(sameDots.b, cam2, pairFrame)}
                    waiting=""
                    viewer={{
                      sourcePathIdx, numImages: core.frameCount, refreshKey: core.viewerRefreshKey,
                      showOverlay: core.showOverlay, onShowOverlayChange: core.setShowOverlay, loading: core.modelLoading,
                    }}
                    busy={sameDots.busy}
                    pointNoun={pointNoun}
                    footer={(
                      <PairSaveRow label="Save clicks" onSave={() => void sameDots.save()} onCancel={sameDots.cancel}
                        busy={sameDots.busy}
                        problem={sameDots.a.problem ? `Camera ${cam1}: ${sameDots.a.problem}`
                          : sameDots.b.problem ? `Camera ${cam2}: ${sameDots.b.problem}` : null}
                        error={sameDots.error} />
                    )}
                  />
                )}

                {core.validation?.valid && shownCam != null && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1 bg-muted rounded-md p-1 w-fit">
                      {[cam1, cam2].map((c) => (
                        <Button key={c} variant={shownCam === c ? "default" : "ghost"} size="sm" className="h-7 px-3"
                          onClick={() => setActiveCam(c)}>
                          <Camera className="h-3 w-3 mr-1" />Camera {c}
                        </Button>
                      ))}
                    </div>
                    {isStepped && (
                      <p className="text-xs text-muted-foreground">
                        Blue dots are on the {LEVEL_LABEL[0]}, red on the {LEVEL_LABEL[1]}.
                      </p>
                    )}
                    <CalibrationImageViewer
                      backendUrl="/backend"
                      sourcePathIdx={sourcePathIdx}
                      camera={shownCam}
                      numImages={core.frameCount}
                      refreshKey={core.viewerRefreshKey}
                      stereoParams={{ cam1, cam2 }}
                      onFrameChange={handleFrameChange}
                      externalFrame={target?.frame}
                      savedDetections={savedDetections}
                      showSavedOverlay={core.showOverlay}
                      onSavedOverlayChange={core.setShowOverlay}
                      externalOverlayPoints={steppedShownPoints}
                      externalOverlayLines={steppedGrid}
                      pointSelectMode={onTarget && clicks.role != null}
                      onPointSelect={(px, py) => { if (onTarget) void clicks.handlePoint(px, py); }}
                      selectedMarkers={markers}
                      detectionLoading={core.modelLoading}
                    />
                  </div>
                )}
              </section>

              {/* ---------- Frame ---------- */}
              <section className="space-y-2 border-t pt-4">
                <h3 className="text-sm font-semibold">Frame</h3>
                {core.loadedWorldFrame ? (
                  <FramePanel frame={core.loadedWorldFrame}
                    sourcePathIdx={sourcePathIdx} refreshKey={core.viewerRefreshKey} />
                ) : (
                  <p className="text-sm">
                    The world frame will be taken {pendingFrameText(board, s.datumClicked)}. {Z_AXIS_TEXT}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Camera 2 sets no frame: it is placed in camera 1&apos;s frame by its own labels.
                </p>
                {!s.datumClicked && (
                  <div className="flex items-center gap-1 text-xs flex-wrap">
                    <span className="text-muted-foreground">Origin world X</span>
                    <Input className="h-7 w-20 text-xs" value={s.originX} onChange={(e) => s.setOriginX(e.target.value)} />
                    <span className="text-muted-foreground">Y</span>
                    <Input className="h-7 w-20 text-xs" value={s.originY} onChange={(e) => s.setOriginY(e.target.value)} />
                    <span className="text-muted-foreground">mm, sent with Generate (blank: the origin at X = 0, Y = 0)</span>
                    {!s.typedOrigin.ok && <span role="alert" className="text-red-700">{s.typedOrigin.error}</span>}
                  </div>
                )}
              </section>

              {/* ---------- Model ---------- */}
              <section className="space-y-3 border-t pt-4">
                <h3 className="text-sm font-semibold">Model</h3>
                <p className="text-sm">Pinhole: each camera&apos;s intrinsics and distortion, and the pose of camera 2 relative to camera 1.</p>
                {s.showFixK2 && core.fixK2 != null && (
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Switch id="stereo-fix-k2" checked={core.fixK2} onCheckedChange={core.setFixK2} />
                      <Label htmlFor="stereo-fix-k2" className="text-sm">
                        Fix radial k2 = 0 (a camera fits fewer than {s.fewViewLimit} views)
                      </Label>
                    </div>
                    <p className="text-xs text-muted-foreground ml-10">
                      {core.fixK2
                        ? `k2 is held at 0 in a camera fitting fewer than ${s.fewViewLimit} views: so few views of a plane cannot constrain the r⁴ radial term, and a free k2 corrupts the focal length and the stereo angle.`
                        : `k2 is fitted: do this only if you trust fewer than ${s.fewViewLimit} views to pin the r⁴ radial term.`}
                    </p>
                  </div>
                )}
                {isStepped && s.stereoConfig != null && (
                  <div className="max-w-md">
                    <label className="text-sm font-medium">Stereo arrangement</label>
                    <Select value={s.stereoConfig} onValueChange={(v) => s.setStereoConfig(v as StereoConfig)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {STEREO_CONFIGS.map((c) => <SelectItem key={c} value={c}>{STEREO_CONFIG_TEXT[c]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </section>

              {/* ---------- Calibrate ---------- */}
              <section className="space-y-3 border-t pt-4">
                <h3 className="text-sm font-semibold">Calibrate</h3>
                <div className="max-w-xs">
                  <label className="text-sm font-medium">Δt (seconds)</label>
                  <NumberField value={numOrNull(core.dt)} rule={ANY_NUMBER_OR_AUTO}
                    onCommit={(v) => { core.setDt(numberFieldText(v)); return true; }} />
                  <p className="text-xs text-muted-foreground mt-1">Time between the two frames of a PIV pair, stamped into the model.</p>
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <Button onClick={() => void s.generate()} disabled={s.generating || s.generateBlocked !== null}
                    title={s.generateBlocked ?? undefined} className="bg-blue-600 hover:bg-blue-700 text-white">
                    {s.generating ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Generating…</> : "Generate stereo model"}
                  </Button>
                  {s.generateBlocked && <span className="text-xs text-muted-foreground">{s.generateBlocked}</span>}
                </div>
                <ChangedSinceGenerate fields={core.changedSinceGenerate} />
                {s.generateError && (
                  <div role="alert" className="p-3 border border-red-300 rounded bg-red-50 text-red-800 text-sm space-y-1">
                    <p className="font-semibold flex items-center gap-1"><AlertTriangle className="h-4 w-4" />The stereo calibration was refused</p>
                    <p className="whitespace-pre-wrap">{s.generateError}</p>
                  </div>
                )}
                {s.generated && model && (
                  <p className="text-sm text-green-700 flex items-center gap-1">
                    <CheckCircle2 className="h-4 w-4" />Stereo calibration done: RMS camera {model.cam1} {model.rmsCam1.toFixed(4)} px,
                    camera {model.cam2} {model.rmsCam2.toFixed(4)} px.
                  </p>
                )}
                {core.figuresUnwritten && <FiguresUnwrittenLines unwritten={core.figuresUnwritten} />}
                {s.datumAnchor && (
                  <p className="text-xs text-muted-foreground">
                    Datum view labelled by: {[cam1, cam2].map((c) => `camera ${c} ${s.datumAnchor?.[c] === "clicks" ? "its clicks" : "the fiducials"}`).join(", ")}.
                  </p>
                )}
              </section>

              {/* ---------- Apply ---------- */}
              <section className="space-y-3 border-t pt-4">
                <h3 className="text-sm font-semibold">Apply</h3>
                <div className="flex gap-2 items-center flex-wrap">
                  <span className="text-sm font-medium">Reconstruct 3D vectors:</span>
                  <Select value={core.pivType ?? undefined} onValueChange={(v) => core.setPivType(v as "instantaneous" | "ensemble")}
                    disabled={core.applyRunning}>
                    <SelectTrigger className="w-[130px]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="instantaneous">Instantaneous</SelectItem>
                      <SelectItem value="ensemble">Ensemble</SelectItem>
                    </SelectContent>
                  </Select>
                  <InterpolatorSelect value={core.interpolator} onValueChange={core.setInterpolator} disabled={core.applyRunning} />
                  <ApplyDatasetButtons
                    basePaths={basePaths}
                    defaultIdx={defaultDatasetIdx(config)}
                    jobs={core.applyJobs}
                    onApply={(datasets) => { if (core.pivType) void core.startApply(core.pivType, datasets); }}
                    disabled={!hasModel || core.pivType == null}
                    title={!hasModel ? "Generate or load a stereo model first" : "Reconstruct 3D velocity vectors"}
                    buttonClassName="border border-green-500 bg-white text-green-700 hover:bg-green-50"
                  />
                  <SetActiveButton method={STEREO_METHOD} config={config} updateConfig={updateConfig} />
                </div>
                <ApplyJobsStatus jobs={core.applyJobs} basePaths={basePaths} title="3D reconstruction" onCancel={core.cancelApply} />
              </section>
            </>
          )}
        </CardContent>
      </Card>

      {model && cam1 != null && cam2 != null && (
        <StereoModelCard model={model} query={{ method: STEREO_METHOD, camera_pair: `${cam1},${cam2}`, source_path_idx: sourcePathIdx }} />
      )}

      {cam1 != null && cam2 != null && (
        <SelfCalibrationSection cam1={cam1} cam2={cam2} hasModel={hasModel} sourcePathIdx={sourcePathIdx} />
      )}
    </div>
    </CameraIdentityProvider>
  );
};

/** The saved stereo model: per-camera RMS and intrinsics, the rig's angle and baseline, its figures. */
function StereoModelCard({ model, query }: {
  model: StereoModel;
  query: { source_path_idx: number } & Record<string, string | number>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Stereo model</CardTitle>
        <CardDescription>Cameras {model.cam1} and {model.cam2}, in the order the model was solved.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {model.modelType !== "pinhole" && (
          <p role="alert" className="text-sm text-red-700">
            The saved model is a {model.modelType} model, which the Stereo tab does not make. Generate to replace it with a pinhole model.
          </p>
        )}
        <div className="grid md:grid-cols-2 lg:grid-cols-5 gap-4">
          <Metric label={`RMS camera ${model.cam1}`} value={`${model.rmsCam1.toFixed(4)} px`} />
          <Metric label={`RMS camera ${model.cam2}`} value={`${model.rmsCam2.toFixed(4)} px`} />
          <Metric label="Angle between the optical axes" value={model.angleDeg != null ? `${model.angleDeg.toFixed(2)}°` : "—"} />
          <Metric label="Baseline" value={model.baselineMm != null ? `${model.baselineMm.toFixed(2)} mm` : "—"} />
          <Metric label="Stereo RMS" value={model.stereoRmsPx != null ? `${model.stereoRmsPx.toFixed(4)} px` : "—"} />
        </div>
        <p className="text-xs text-muted-foreground">
          {model.nPairs != null && `${model.nPairs} view pairs used. `}
          {model.method && `Cross-camera pose: ${model.method}. `}
          {model.stereoConfig && `Arrangement: ${model.stereoConfig.replace("_", " ")}.`}
        </p>
        {model.gated.length > 0 && (
          <p className="text-sm text-amber-700">
            The reprojection gate removed {model.gated.map((g) => `${g.n} dots from camera ${g.camera}${g.limitPx != null ? ` (above ${g.limitPx.toFixed(2)} px)` : ""}`).join(", ")}.
          </p>
        )}
        <div className="grid md:grid-cols-2 gap-6">
          {[{ cam: model.cam1, intr: model.intrinsics1 }, { cam: model.cam2, intr: model.intrinsics2 }].map(({ cam, intr }) => (
            <div key={cam} className="p-3 border rounded space-y-2">
              <h4 className="text-sm font-semibold">Camera {cam}</h4>
              {intr ? (
                <>
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <span><span className="text-muted-foreground">fx / fy:</span> {intr.fx.toFixed(1)} / {intr.fy.toFixed(1)} px</span>
                    <span><span className="text-muted-foreground">cx / cy:</span> {intr.cx.toFixed(1)} / {intr.cy.toFixed(1)} px</span>
                  </div>
                  <div className="font-mono text-xs bg-muted p-2 rounded">
                    distortion [{intr.dist_coeffs.map((d) => d.toFixed(6)).join(", ")}]
                  </div>
                </>
              ) : (
                <p className="text-xs text-red-700">The model reply carries no intrinsics for this camera.</p>
              )}
            </div>
          ))}
        </div>
        <CalibrationFigureGallery query={query} trigger={model} />
      </CardContent>
    </Card>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="p-3 bg-muted rounded">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}
