"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NumberField, NumberInput } from "@/components/shared/NumberField";
import { PathPicker } from "@/components/shared/PathPicker";
import { CameraName } from "@/components/shared/CameraName";
import { CalibrationSourceLine } from "@/components/setup/CalibrationSourceLine";
import { SourceDiagnosis } from "@/components/setup/SourceDiagnosis";
import { ValidationAlert } from "@/components/setup/ValidationAlert";
import { FirstFrameNumber } from "@/components/setup/FirstFrameNumber";
import { CameraSubfolderInputs, Im7SubfolderToggle, usesCameraFolders } from "@/components/setup/CameraSubfolderInputs";
import { ChangedSinceGenerate } from "@/components/setup/ChangedSinceGenerate";
import { CalibrationFigureGallery } from "@/components/setup/CalibrationFigureGallery";
import { SetActiveButton } from "@/components/setup/SetActiveButton";
import { ApplyDatasetButtons, ApplyJobsStatus, defaultDatasetIdx } from "@/components/setup/ApplyToDatasets";
import { BoardPicker } from "@/components/setup/calibration/BoardPicker";
import { type RowStatus, ViewStatusList } from "@/components/setup/calibration/ViewStatusList";
import { CharucoLinkPanel } from "@/components/setup/calibration/CharucoLinkPanel";
import { JointGridViewer } from "@/components/setup/calibration/JointGridViewer";
import { MovedBoardBadge } from "@/components/setup/calibration/JointImageTable";
import { JointPlacePanel, JointTiePanel, JointTiesList } from "@/components/setup/calibration/JointTiePanels";
import { JointJobOutcome } from "@/components/setup/calibration/JointJobOutcome";
import { JointModelResults } from "@/components/setup/calibration/JointModelResults";
import { JointOriginInput } from "@/components/setup/calibration/JointOriginInput";
import { ClicksIgnoredNote, RedetectNotice } from "@/components/setup/calibration/DetectionNotices";
import { DetectProgress } from "@/components/setup/calibration/DetectProgress";
import { ModelBuildProgress } from "@/components/setup/calibration/ModelBuildProgress";
import { PxPerMmTiles } from "@/components/setup/calibration/PxPerMm";
import { FiguresUnwrittenLines } from "@/components/setup/calibration/FiguresUnwrittenLines";
import { ClickPanel } from "@/components/setup/calibration/ClickPanel";
import { FramePanel } from "@/components/setup/calibration/FramePanel";
import CalibrationImageViewer from "@/components/viewer/CalibrationImageViewer";
import { CameraIdentityProvider } from "@/contexts/CameraIdentityContext";
import { useNumberField } from "@/hooks/useNumberField";
import { ANY_NUMBER_OR_AUTO, numberFieldText } from "@/lib/numberField";
import { type ClickRecord, labelledViewCount, viewKey, type ViewState } from "@/lib/calibrationClicks";
import {
  type ImageRef, STEPPED_JOINT_PINHOLE_ONLY, labelledByText, placementAt,
} from "@/lib/jointCalibration";
import { overlayLegend } from "@/lib/boardOverlay";
import { type CameraPxPerMm, readPxPerMm } from "@/lib/pxPerMm";
import {
  FRAME_NUMBER, MIN_CORNERS, PIV_TYPES, VIEW_COUNT, type ModelData, type PivType, loaded, numOrNull, positiveIntOrNull,
} from "@/hooks/calibration/shared";
import {
  PLANAR_MODEL_TYPES, type PlanarCalibration as PlanarState, type PlanarModelType, modelRms, usePlanarCalibration,
} from "@/hooks/calibration/usePlanarCalibration";

/** The `calibration.active` id of this tab, and the `method` its requests name. */
const PLANAR_METHOD = "planar";

const MODEL_TYPE_LABEL: Record<PlanarModelType, string> = {
  polynomial: "Polynomial (cubic image-to-world map; a 3D polynomial on a stepped board)",
  pinhole: "Pinhole (OpenCV intrinsics, distortion and one pose per view)",
};

const PIV_TYPE_LABEL: Record<PivType, string> = { instantaneous: "Instantaneous", ensemble: "Ensemble" };

/** The parts of config.yaml this tab reads (the Set as Active button reads `calibration`). */
interface PlanarConfig {
  paths: { base_paths: string[]; camera_count?: number };
  calibration?: { active?: string };
}

type UpdateConfig = (path: string[], value: unknown) => void;

interface PlanarCalibrationProps {
  config: PlanarConfig;
  updateConfig: UpdateConfig;
  cameraOptions: number[];
  sourcePaths: string[];
  refetchConfig: () => Promise<void>;
}

/**
 * The Planar tab: one camera's model from views of a board (dot, ChArUco or stepped), or the
 * joint solve of a multi-camera rig on any of them. Sections in order: Images, Board,
 * Detect, Frame, Model, Calibrate, Apply.
 */
export const PlanarCalibration: React.FC<PlanarCalibrationProps> = ({
  config, updateConfig, cameraOptions, sourcePaths, refetchConfig,
}) => {
  const planar = usePlanarCalibration(cameraOptions, refetchConfig);
  const { core } = planar;

  return (
    <CameraIdentityProvider identities={core.cameraIdentities}>
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>Planar calibration</CardTitle>
            <CardDescription>
              A camera model from views of a calibration board: a dot board, a ChArUco board or a stepped board.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <SourceSection planar={planar} sourcePaths={sourcePaths} />
            {core.loadError && (
              <div role="alert" className="text-sm text-red-600 flex items-center gap-1">
                <AlertTriangle className="h-4 w-4" />{core.loadError}
              </div>
            )}
            {core.formReady ? (
              <PlanarForm planar={planar} config={config} updateConfig={updateConfig} />
            ) : (
              // A failed load says why above; the form stays hidden until the settings load.
              !core.loadError && (
                <p className="text-sm text-muted-foreground">
                  {(core.calibrationSources[core.sourcePathIdx] ?? "").trim()
                    ? "Loading the calibration settings…"
                    : "Set the calibration images location: its settings load from there."}
                </p>
              )
            )}
          </CardContent>
        </Card>
        {core.formReady && (planar.multiCamera
          ? core.jointModel && (
            <JointModelResults model={core.jointModel} sourcePathIdx={core.sourcePathIdx}
              placements={planar.ties.placements} />
          )
          : <ModelResults planar={planar} />)}
      </div>
    </CameraIdentityProvider>
  );
};

/** The calibration images location and which PIV source path it belongs to. */
function SourceSection({ planar, sourcePaths }: { planar: PlanarState; sourcePaths: string[] }) {
  const { core } = planar;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label className="text-sm font-medium">Calibration images location</Label>
        <PathPicker
          value={core.calibrationSources[core.sourcePathIdx] || ""}
          onChange={core.setSourcePath}
          onPick={core.pickSourcePath}
          onBlurPath={core.leaveSourcePath}
          placeholder="/path/to/calibration/images"
          aria-label="Calibration images location"
          dialogTitle="Choose the calibration images"
        />
        <CalibrationSourceLine line={core.sourceLine} onPickRecording={core.pickSourcePath} onApplyCameras={core.applyDetectedCameras} />
      </div>
      <div className="grid md:grid-cols-2 gap-4">
        <div>
          <Label className="text-sm font-medium">Base path</Label>
          <Select value={String(core.sourcePathIdx)} onValueChange={(v) => core.setSourcePathIdx(Number(v))}>
            <SelectTrigger><SelectValue placeholder="Pick base path" /></SelectTrigger>
            <SelectContent>
              {sourcePaths.map((p, i) => <SelectItem key={i} value={String(i)}>{p}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground mt-1">
            The PIV source path this calibration belongs to (Settings → Directories). Models are saved in the calibration images folder.
          </p>
        </div>
        <div>
          <Label className="text-sm font-medium">Cameras</Label>
          <div className="text-sm text-muted-foreground mt-2 p-2 bg-muted rounded">
            {core.cameraOptions.length > 0
              ? `${core.cameraOptions.length === 1 ? "Camera" : "Cameras"} ${core.cameraOptions.join(", ")}`
              : "No cameras configured"}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Every section after the source, rendered once the source's settings have loaded. */
function PlanarForm({ planar, config, updateConfig }: { planar: PlanarState; config: PlanarConfig; updateConfig: UpdateConfig }) {
  const { core } = planar;
  const camera = loaded(core.camera, "rig.camera");
  const datumFrame = loaded(core.datumFrame, "rig.datum_frame");
  const pivType = loaded(core.pivType, "rig.piv_type");
  const basePaths: string[] = config.paths.base_paths;
  const setActive = <SetActiveButton method={PLANAR_METHOD} config={config} updateConfig={updateConfig} />;

  return (
    <>
      <ImagesSection planar={planar} config={config} />
      <BoardSection planar={planar} />
      {core.board ? (
        <>
          {planar.multiCamera
            ? <RigDetectSection planar={planar} datumFrame={datumFrame} />
            : <DetectSection planar={planar} camera={camera} datumFrame={datumFrame} />}
          <div className="border-t pt-4 space-y-2">
            <h3 className="text-sm font-semibold">Frame</h3>
            {planar.multiCamera ? (
              <RigFrame planar={planar} datumFrame={datumFrame} />
            ) : core.loadedWorldFrame ? (
              <FramePanel
                frame={core.loadedWorldFrame}
                sourcePathIdx={core.sourcePathIdx}
                refreshKey={core.viewerRefreshKey}
              />
            ) : (
              <p className="text-xs text-muted-foreground">The world frame shows here once a model is calibrated.</p>
            )}
          </div>
          <ModelSection planar={planar} />
          <CalibrateSection planar={planar} camera={camera} />
          <ApplySection planar={planar} config={config} basePaths={basePaths} pivType={pivType} setActive={setActive} />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Choose the board to detect, calibrate and apply.</p>
      )}
    </>
  );
}

/** Images: type, file pattern, view count, numbering, camera folders, and the validation answer. */
function ImagesSection({ planar, config }: { planar: PlanarState; config: PlanarConfig }) {
  const { core } = planar;
  const cameraCount = config?.paths?.camera_count;
  return (
    <div className="border-t pt-4 space-y-4">
      <h3 className="text-sm font-semibold">Images</h3>
      <div className="grid md:grid-cols-3 gap-4">
        <div>
          <Label htmlFor="planar-image-type" className="text-sm font-medium">Image type</Label>
          <Select value={core.imageType} onValueChange={core.setImageType}>
            <SelectTrigger id="planar-image-type"><SelectValue placeholder="Choose the image type" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="standard">Standard (TIFF/PNG/JPG)</SelectItem>
              <SelectItem value="cine">Phantom CINE</SelectItem>
              <SelectItem value="lavision_set">LaVision recording (.set + .ims folder)</SelectItem>
              <SelectItem value="lavision_im7">LaVision images (.im7)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="planar-image-format" className="text-sm font-medium">Image format</Label>
          <Input id="planar-image-format" value={core.imageFormat} onChange={(e) => core.setImageFormat(e.target.value)} placeholder="calib%05d.tif" />
        </div>
        <div>
          <Label htmlFor="planar-n-views" className="text-sm font-medium">Number of views</Label>
          <NumberField
            id="planar-n-views"
            value={positiveIntOrNull(core.numImages)}
            rule={VIEW_COUNT}
            placeholder="auto"
            onCommit={(v) => { core.setNumImages(numberFieldText(v)); return true; }}
          />
          <p className="text-xs text-muted-foreground mt-1">Leave blank to count the images found.</p>
          {core.autoViewCountText && <p className="text-xs text-muted-foreground">{core.autoViewCountText}</p>}
        </div>
      </div>
      <FirstFrameNumber
        imageType={core.imageType}
        zeroBased={loaded(core.zeroBasedIndexing, "image.zero_based_indexing")}
        onChange={core.setZeroBasedIndexing}
      />
      <Im7SubfolderToggle
        id="planar-use-camera-subfolders"
        imageType={core.imageType}
        cameraCount={cameraCount}
        checked={loaded(core.useCameraSubfolders, "image.use_camera_subfolders")}
        onCheckedChange={core.setUseCameraSubfolders}
      />
      {usesCameraFolders(core.imageType, cameraCount, loaded(core.useCameraSubfolders, "image.use_camera_subfolders"))
        && core.cameraOptions.length > 1 && (
        <CameraSubfolderInputs
          cameras={core.cameraOptions}
          cameraSubfolders={core.cameraSubfolders}
          setSubfolderFor={core.setSubfolderFor}
          sourcePath={core.calibrationSources[core.sourcePathIdx] || ""}
        />
      )}
      {core.validation && (
        <ValidationAlert
          validation={{ valid: core.validation.valid, checked: !core.validating, error: core.validation.error || null }}
          pendingLabel="Validating…"
          customSuccessMessage={core.validation.valid ? `Found ${core.validation.matching_count} calibration images` : undefined}
        />
      )}
      <SourceDiagnosis entries={core.diagnosis} onApply={core.applySuggestion} busy={core.validating} />
      {core.skippedRecords.length > 0 && (
        <div role="alert" className="text-sm text-amber-800 bg-amber-50 border border-amber-300 rounded p-2 space-y-1">
          <p>These saved models could not be read when the settings were rebuilt, so the form did not take values from them:</p>
          <ul className="list-disc pl-5 text-xs">
            {core.skippedRecords.map((r) => <li key={r}>{r}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Board: the source's board, and for a ChArUco board the corners a view must show. */
function BoardSection({ planar }: { planar: PlanarState }) {
  const { core } = planar;
  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Board</h3>
      <BoardPicker board={core.board} loaded={core.formReady} onChange={core.setBoard} idPrefix="planar" />
      {planar.backend === "charuco" && (
        <div className="max-w-xs">
          <Label htmlFor="planar-min-corners" className="text-sm font-medium">Minimum corners per view</Label>
          <NumberField
            id="planar-min-corners"
            value={loaded(planar.minCorners, "methods.charuco.min_corners")}
            rule={MIN_CORNERS}
            onCommit={(v) => { planar.setMinCorners(v); return true; }}
          />
          <p className="text-xs text-muted-foreground mt-1">A view showing fewer ChArUco corners is left out.</p>
        </div>
      )}
    </div>
  );
}

/** Detect: the views with their overlay, one status row per view, and the click panel. */
function DetectSection({ planar, camera, datumFrame }: { planar: PlanarState; camera: number; datumFrame: number }) {
  const { core, clicks } = planar;
  const [currentFrame, setCurrentFrame] = useState<number>(datumFrame);
  const { steppedRoutes, loadPose } = planar;
  const handleFrameChange = useCallback((idx: number) => setCurrentFrame(idx), []);
  // The shown pose's overlay, read again when a detect or restore replaces the sequence.
  useEffect(() => {
    if (steppedRoutes) void loadPose(currentFrame);
  }, [steppedRoutes, currentFrame, loadPose]);

  const datumField = useNumberField({ value: datumFrame, rule: FRAME_NUMBER, onCommit: (v) => { core.setDatumFrame(v); return true; } });
  const target = clicks.target;
  const onTarget = !!target && target.camera === camera && target.frame === currentFrame;
  const activeKey = target ? viewKey(target.camera, target.frame) : null;
  const detectLabel = planar.backend === "charuco" ? "Detect markers" : "Detect dots";
  const pointNoun = planar.backend === "charuco" ? "corner" : "dot";

  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Detect</h3>
      <div className="flex items-end gap-4 flex-wrap">
        <div className="w-40">
          <Label htmlFor="planar-datum-frame" className="text-sm font-medium">Datum view</Label>
          <NumberInput id="planar-datum-frame" field={datumField} />
        </div>
        <Button variant="outline" size="sm" disabled={planar.detecting || !core.validation?.valid} onClick={() => void planar.detect()}>
          {detectLabel}
        </Button>
      </div>
      <DetectProgress job={planar.detectJob} />
      <p className="text-xs text-muted-foreground">
        The datum view is the board pose that holds the world frame (Z = 0 on the board&apos;s front face).
      </p>
      <RedetectNotice reason={planar.redetect} detecting={planar.detecting} onDetect={() => void planar.detect()} />
      {planar.detectError && (
        <div role="alert" className="text-sm text-red-600 flex items-center gap-1"><AlertTriangle className="h-4 w-4" />{planar.detectError}</div>
      )}
      {!steppedRoutes && core.detectionsStale && <p className="text-sm text-muted-foreground">{core.detectionsStale}</p>}
      {core.validation?.valid && planar.backend && (
        <p className="text-xs text-muted-foreground">{overlayLegend(planar.backend)}</p>
      )}
      {core.validation?.valid && (
        <CalibrationImageViewer
          backendUrl="/backend"
          sourcePathIdx={core.sourcePathIdx}
          camera={camera}
          numImages={core.frameCount}
          refreshKey={core.viewerRefreshKey}
          onFrameChange={handleFrameChange}
          detections={planar.overlay}
          labelledViews={labelledViewCount(planar.views, camera)}
          showSavedOverlay={core.showOverlay}
          onSavedOverlayChange={core.setShowOverlay}
          pointSelectMode={onTarget && clicks.role !== null}
          onPointSelect={(px, py) => { if (onTarget) void clicks.handlePoint(px, py); }}
          selectedMarkers={onTarget ? clicks.markers : []}
          externalFrame={target?.frame}
          detectionLoading={core.modelLoading}
        />
      )}
      <ClicksIgnoredNote sentence={planar.clicksIgnored} />
      <ViewStatusList
        views={planar.views}
        stored={planar.storedClicks}
        answers={planar.answers}
        skipped={planar.skipped}
        activeKey={activeKey}
        canClick={planar.canClick}
        frameKey={viewKey(camera, datumFrame)}
        pointNoun={pointNoun}
        onClick={(v: ViewState, record) => clicks.start({ camera: v.camera, frame: v.frame }, record)}
        onSkip={planar.skip}
        onUnskip={planar.unskip}
        onClearClicks={(v: ViewState) => void clicks.removeClicks({ camera: v.camera, frame: v.frame })}
        disabled={clicks.busy || planar.detecting}
      />
      <ClickPanel clicks={clicks} setsWorldFrame={!!target && target.camera === camera && target.frame === datumFrame}
        pointNoun={pointNoun} />
    </div>
  );
}

/**
 * Detect on a multi-camera rig: the datum view (the frame camera's image there holds the world
 * frame; the frame camera is the rig's lowest-numbered), Detect for every camera, one status list
 * per camera saying how each image is labelled, the click panel for the frame camera's datum view, Tie and Place on each image nothing labels (with the
 * open tie or placement, and the saved ones), and the rig's images with the live global grid.
 */
function RigDetectSection({ planar, datumFrame }: { planar: PlanarState; datumFrame: number }) {
  const { core, clicks, ties } = planar;
  const frameCamera = core.cameras[0];
  const [shownCamera, setShownCamera] = useState<number>(frameCamera);
  const shown = core.cameras.includes(shownCamera) ? shownCamera : frameCamera;
  const [currentFrame, setCurrentFrame] = useState<number>(datumFrame);

  const datumField = useNumberField({ value: datumFrame, rule: FRAME_NUMBER, onCommit: (v) => { core.setDatumFrame(v); return true; } });
  const target = clicks.target;
  const onTarget = !!target && target.camera === shown && target.frame === currentFrame;
  const activeKey = target ? viewKey(target.camera, target.frame) : null;
  const charuco = planar.backend === "charuco";
  const detectLabel = charuco ? "Detect markers" : "Detect dots";
  const pointNoun = charuco ? "corner" : "dot";
  const resolve = core.jointResolve;

  const imageAt = useMemo(
    () => new Map((resolve?.images ?? []).map((im) => [viewKey(im.camera, im.frame), im])),
    [resolve],
  );
  /** A row's status from the rig's resolve: how the image is labelled, or why it is not. */
  const datumMismatch = planar.datumMismatch;
  /** The frame camera's datum row while the datum clicks were made on another image: refused, with Remove clicks. */
  const isRefusedDatumRow = useCallback(
    (v: ViewState) => datumMismatch != null && v.camera === frameCamera && v.frame === datumFrame,
    [datumMismatch, frameCamera, datumFrame],
  );
  const placements = ties.placements;
  const describe = useCallback((v: ViewState): RowStatus | null => {
    // Datum clicks made on another image are refused on the datum row, never moved to it.
    if (datumMismatch && isRefusedDatumRow(v)) return { text: datumMismatch, tone: "refused" };
    const im = imageAt.get(viewKey(v.camera, v.frame));
    // A refused image (and one the resolve does not name) reads as its detection says.
    if (!im || im.status === "refused") return null;
    const points = `${im.n} ${pointNoun}s`;
    switch (im.labelledBy) {
      case "fiducials":
        return { text: `${points} labelled by ${charuco ? "their corner ids" : "the fiducials"}`, tone: "labelled" };
      case "datum_clicks":
        return { text: `${points} labelled by its clicks, which set the world frame`, tone: "labelled" };
      case "pairing":
        return {
          text: `${points}, ${labelledByText(im.labelledBy, im.partner, null)}`,
          tone: "labelled",
          badge: im.movedBoard ? <MovedBoardBadge /> : undefined,
        };
      case "placed":
        return {
          text: `${points}, ${labelledByText(im.labelledBy, null, placementAt(placements, v.camera, v.frame)?.index ?? null)}`,
          tone: "labelled",
        };
      case "skipped":
        return { text: "skipped, left out of the solve", tone: "skipped" };
      case "unlabelled":
        return {
          text: `not labelled yet${im.reason ? ` (${im.reason})` : ""}: ${charuco
            ? "skip it"
            : "tie it to a labelled image, place it by its board index, or skip it"}`,
          tone: "waiting",
        };
    }
  }, [datumMismatch, isRefusedDatumRow, imageAt, pointNoun, charuco, placements]);

  // One click session at a time: the datum clicks, a tie or a placement.
  const startClicks = (v: ViewState, record: ClickRecord | null) => {
    ties.close();
    setShownCamera(v.camera);
    clicks.start({ camera: v.camera, frame: v.frame }, record);
  };
  const startTie = (image: ImageRef) => { clicks.cancel(); ties.startTie(image); };
  const startPlacement = (image: ImageRef) => { clicks.cancel(); ties.startPlacement(image); };
  const busy = clicks.busy || planar.detecting || planar.skipSaving || ties.busy || ties.removing;

  /** Tie and Place on an image that waits for one (a ChArUco board's corner ids tie nothing). */
  const rowActions = (v: ViewState): React.ReactNode => {
    const im = imageAt.get(viewKey(v.camera, v.frame));
    if (charuco || !im?.needsTie) return null;
    const image: ImageRef = [v.camera, v.frame];
    return (
      <>
        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={busy}
          title={im.candidates.length === 0 ? "No image is labelled yet to tie it to" : undefined}
          onClick={() => startTie(image)}>
          Tie
        </Button>
        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={busy}
          onClick={() => startPlacement(image)}>
          Place
        </Button>
      </>
    );
  };
  const pairViewer = {
    sourcePathIdx: core.sourcePathIdx,
    numImages: core.frameCount,
    refreshKey: core.viewerRefreshKey,
    showOverlay: core.showOverlay,
    onShowOverlayChange: core.setShowOverlay,
    loading: core.modelLoading || planar.detecting,
  };

  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Detect</h3>
      <div className="flex items-end gap-4 flex-wrap">
        <div className="w-40">
          <Label htmlFor="planar-datum-frame" className="text-sm font-medium">Datum view</Label>
          <NumberInput id="planar-datum-frame" field={datumField} />
        </div>
        <Button variant="outline" size="sm" disabled={planar.detecting || !core.validation?.valid} onClick={() => void planar.detect()}>
          {detectLabel} on every camera
        </Button>
      </div>
      <DetectProgress job={planar.detectJob} />
      <p className="text-xs text-muted-foreground">
        The datum view is the board pose that holds the world frame (Z = 0 on the board&apos;s front face), on
        camera {frameCamera}. Only camera {frameCamera} must see the board there.
      </p>
      {datumMismatch && (
        // Shown here as well as on the datum row: the rig's resolve may refuse to answer at all
        // while the mismatch stands, and then there are no rows.
        <div role="alert" className="text-sm text-red-700 flex items-center gap-2 flex-wrap">
          <AlertTriangle className="h-4 w-4" />{datumMismatch}
          <Button variant="outline" size="sm" disabled={clicks.busy} onClick={planar.clearDatumClicks}>
            Clear the datum clicks
          </Button>
        </div>
      )}
      {planar.detectError && (
        <div role="alert" className="text-sm text-red-600 flex items-center gap-1"><AlertTriangle className="h-4 w-4" />{planar.detectError}</div>
      )}
      {/* The rig's saved detections were made under other settings: the backend's sentence says what changed. */}
      {core.detectionsStale && <p className="text-sm text-muted-foreground">{core.detectionsStale}</p>}
      <ClicksIgnoredNote sentence={planar.clicksIgnored} />
      {resolve && resolve.errors.length > 0 && (
        <div role="alert" className="text-sm text-red-700 space-y-0.5">
          {resolve.errors.map((e) => <p key={e}>{e}</p>)}
        </div>
      )}
      {planar.skipError && <p role="alert" className="text-sm text-red-700">{planar.skipError}</p>}
      {core.cameras.map((cam) => {
        const camViews = planar.views.filter((v) => v.camera === cam);
        return camViews.length === 0 ? null : (
          <div key={cam} className="space-y-1">
            <h4 className="text-sm font-medium flex items-center gap-1">
              <CameraName camera={cam} />{cam === frameCamera ? " (the lowest-numbered camera: the world frame)" : ""}
            </h4>
            <ViewStatusList
              views={camViews}
              stored={planar.storedClicks}
              answers={planar.answers}
              skipped={planar.skipped}
              activeKey={activeKey}
              canClick={planar.canClick}
              canSkip={planar.canSkip}
              describe={describe}
              clearsElsewhere={isRefusedDatumRow}
              actions={rowActions}
              frameKey={viewKey(frameCamera, datumFrame)}
              pointNoun={pointNoun}
              onClick={startClicks}
              onSkip={planar.skip}
              onUnskip={planar.unskip}
              onClearClicks={(v: ViewState) => {
                if (isRefusedDatumRow(v)) planar.clearDatumClicks();
                else void clicks.removeClicks({ camera: v.camera, frame: v.frame });
              }}
              disabled={busy}
            />
          </div>
        );
      })}
      <ClickPanel clicks={clicks} setsWorldFrame={!!target && target.camera === frameCamera && target.frame === datumFrame}
        pointNoun={pointNoun} />
      {charuco && resolve && <CharucoLinkPanel images={resolve.images} cameras={core.cameras} />}
      <JointTiePanel ties={ties} detections={core.detections} viewer={pairViewer} pointNoun={pointNoun} />
      <JointPlacePanel ties={ties} detections={core.detections} viewer={pairViewer} pointNoun={pointNoun} />
      {!charuco && <JointTiesList ties={ties} disabled={busy} />}
      {core.validation?.valid && planar.backend && (
        <p className="text-xs text-muted-foreground">{overlayLegend(planar.backend, true)}</p>
      )}
      {core.validation?.valid && (
        <JointGridViewer
          sourcePathIdx={core.sourcePathIdx}
          cameras={core.cameras}
          camera={shown}
          onCameraChange={setShownCamera}
          numImages={core.frameCount}
          refreshKey={core.viewerRefreshKey}
          detections={core.detections}
          showOverlay={core.showOverlay}
          onShowOverlayChange={core.setShowOverlay}
          onFrameChange={setCurrentFrame}
          externalFrame={target?.frame}
          pointSelectMode={onTarget && clicks.role !== null}
          onPointSelect={(px, py) => { if (onTarget) void clicks.handlePoint(px, py); }}
          markers={onTarget ? clicks.markers : []}
          loading={core.modelLoading || planar.detecting}
        />
      )}
    </div>
  );
}

/**
 * The world frame of a multi-camera rig: the board's own frame on the frame camera's (the rig's
 * lowest-numbered camera's) datum view (a dot
 * board's drawing, a ChArUco board's image default) unless that view is clicked; with no clicks,
 * the typed origin places it.
 */
function RigFrame({ planar, datumFrame }: { planar: PlanarState; datumFrame: number }) {
  const { core } = planar;
  const frameCamera = core.cameras[0];
  if (planar.datumMismatch) {
    return <p role="alert" className="text-xs text-red-700">{planar.datumMismatch}</p>;
  }
  if (planar.datumClicked) {
    return (
      <p className="text-xs text-muted-foreground">
        Camera {frameCamera}&apos;s clicks on datum view {datumFrame} set the world frame (origin, +X, +Y). Remove them
        in the Detect section to use the board&apos;s own frame.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        The world frame is the board&apos;s own on camera {frameCamera}&apos;s datum view {datumFrame}
        {planar.backend === "charuco" ? " (the image default)" : " (its drawing)"}. Click that view&apos;s row in the
        Detect section to set origin, +X and +Y yourself.
      </p>
      <JointOriginInput
        charuco={planar.backend === "charuco"}
        originX={planar.originX}
        setOriginX={planar.setOriginX}
        originY={planar.originY}
        setOriginY={planar.setOriginY}
        typed={planar.typedOrigin}
        unsaved={planar.originUnsaved}
        saving={planar.originSaving}
        saveError={planar.originSaveError}
        onSave={() => void planar.saveOrigin()}
        loading={core.modelLoading}
      />
    </div>
  );
}

/**
 * Model: polynomial or pinhole, and for a pinhole fit of few views whether k2 is held. A stepped
 * board on a multi-camera rig offers the pinhole only; a stored polynomial there shows no choice
 * and says why, and Calibrate waits for the pinhole to be chosen.
 */
function ModelSection({ planar }: { planar: PlanarState }) {
  const { core } = planar;
  const modelType = loaded(planar.modelType, "methods.planar.model_type");
  const pinholeOnly = planar.multiCamera && planar.isStepped;
  const offered: readonly PlanarModelType[] = pinholeOnly ? ["pinhole"] : PLANAR_MODEL_TYPES;
  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Model</h3>
      <div className="max-w-md">
        <Label htmlFor="planar-model-type" className="text-sm font-medium">Camera model</Label>
        <Select value={offered.includes(modelType) ? modelType : ""} onValueChange={(v) => planar.setModelType(v as PlanarModelType)}>
          <SelectTrigger id="planar-model-type"><SelectValue placeholder="Choose the camera model" /></SelectTrigger>
          <SelectContent>
            {offered.map((t) => <SelectItem key={t} value={t}>{MODEL_TYPE_LABEL[t]}</SelectItem>)}
          </SelectContent>
        </Select>
        {pinholeOnly && <p className="text-xs text-muted-foreground mt-1">{STEPPED_JOINT_PINHOLE_ONLY}</p>}
      </div>
      {planar.showFixK2 && (
        <div className="flex items-center gap-2">
          <Switch id="planar-fix-k2" checked={loaded(core.fixK2, "fit.fix_k2")} onCheckedChange={core.setFixK2} />
          <Label htmlFor="planar-fix-k2" className="text-sm">Hold k2 at 0 (the r⁴ radial distortion term)</Label>
        </div>
      )}
    </div>
  );
}

/**
 * Calibrate: Δt, the typed origin when the frame camera's datum has no clicks (a multi-camera rig's is in
 * the Frame section, stored with the joint inputs), and Calibrate. The model is built in a job
 * whose step and outcome show below the button.
 */
function CalibrateSection({ planar, camera }: { planar: PlanarState; camera: number }) {
  const { core } = planar;
  const dtField = useNumberField({ value: numOrNull(core.dt), rule: ANY_NUMBER_OR_AUTO, onCommit: (v) => { core.setDt(numberFieldText(v)); return true; } });
  const blocked = planar.generateBlocked;
  const multi = planar.multiCamera;

  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Calibrate</h3>
      <div className="grid md:grid-cols-3 gap-4">
        <div>
          <Label htmlFor="planar-dt" className="text-sm font-medium">Δt (seconds)</Label>
          <NumberInput id="planar-dt" field={dtField} />
          <p className="text-xs text-muted-foreground mt-1">Time between the two frames of a pair, stamped into the model.</p>
        </div>
        {!multi && !planar.datumClicked && (
          <div className="md:col-span-2">
            <Label className="text-sm font-medium">Origin (mm)</Label>
            <div className="flex gap-2">
              <Input aria-label="Origin X (mm)" placeholder="X" value={planar.originX} onChange={(e) => planar.setOriginX(e.target.value)} />
              <Input aria-label="Origin Y (mm)" placeholder="Y" value={planar.originY} onChange={(e) => planar.setOriginY(e.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              The world X, Y of the frame&apos;s origin. Blank is (0, 0). Clicking the datum view sets the origin with its clicks instead.
            </p>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        <Button
          onClick={() => void planar.generate()}
          disabled={planar.generating || blocked !== null}
          title={blocked ?? undefined}
          className="bg-blue-600 hover:bg-blue-700 text-white"
        >
          {planar.generating
            ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Calibrating…</>
            : multi ? `Calibrate cameras ${core.cameras.join(", ")}` : `Calibrate camera ${camera}`}
        </Button>
        {blocked && <span className="text-xs text-muted-foreground">{blocked}</span>}
      </div>
      <ChangedSinceGenerate fields={core.changedSinceGenerate} />
      <ModelBuildProgress job={planar.generateJob} />
      {multi && <JointJobOutcome jobStatus={planar.jointJob} />}
      {planar.generateError && (
        <div role="alert" className="text-sm text-red-700 bg-red-50 border rounded p-2 flex items-center gap-1">
          <AlertTriangle className="h-4 w-4" />Calibration failed: {planar.generateError}
        </div>
      )}
      {planar.generated && (
        <div className="text-sm text-green-700 bg-green-50 border rounded p-2 flex items-center gap-1">
          <CheckCircle2 className="h-4 w-4" />The model is calibrated and saved.
        </div>
      )}
      {core.figuresUnwritten && <FiguresUnwrittenLines unwritten={core.figuresUnwritten} />}
    </div>
  );
}

/** Apply: which vectors, which datasets, and making this method the active one. */
function ApplySection({ planar, config, basePaths, pivType, setActive }: {
  planar: PlanarState; config: PlanarConfig; basePaths: string[]; pivType: PivType; setActive: React.ReactNode;
}) {
  const { core } = planar;
  const hasModel = core.modelData?.exists === true;
  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Apply</h3>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm font-medium">Calibrate vectors:</span>
        <Select value={pivType} onValueChange={(v) => core.setPivType(v as PivType)} disabled={core.applyRunning}>
          <SelectTrigger className="w-[140px]"><SelectValue /></SelectTrigger>
          <SelectContent>{PIV_TYPES.map((t) => <SelectItem key={t} value={t}>{PIV_TYPE_LABEL[t]}</SelectItem>)}</SelectContent>
        </Select>
        <ApplyDatasetButtons
          basePaths={basePaths}
          defaultIdx={defaultDatasetIdx(config)}
          jobs={core.applyJobs}
          onApply={(datasets) => void core.startApply(pivType, datasets)}
          disabled={!hasModel}
          title={hasModel ? "Calibrate the vectors with the saved model" : "Calibrate a model first"}
          buttonClassName="bg-green-600 hover:bg-green-700 text-white"
          cameraCount={core.cameraOptions.length}
        />
        {setActive}
      </div>
      <ApplyJobsStatus jobs={core.applyJobs} basePaths={basePaths} title="Vector calibration" onCancel={core.cancelApply} />
    </div>
  );
}

/** The saved model's numbers, read from the model reply; a reply missing one is shown as an error. */
type ModelSummary =
  | { kind: "polynomial"; coeffsX: number[]; coeffsY: number[]; norm: [number, number, number, number] }
  | { kind: "polynomial3d"; planeRms: number[]; coeffsU: number[]; coeffsV: number[] }
  | { kind: "pinhole"; fx: number; fy: number; cx: number; cy: number; dist: number[] };

const numbers = (v: unknown, key: string): number[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === "number")) throw new Error(`the model reply's ${key} is not a list of numbers`);
  return v;
};
const number = (v: unknown, key: string): number => {
  if (typeof v !== "number") throw new Error(`the model reply has no ${key}`);
  return v;
};

function readModelSummary(d: ModelData): ModelSummary {
  switch (d.model_type) {
    case "polynomial":
      return {
        kind: "polynomial",
        coeffsX: numbers(d.coeffs_x, "coeffs_x"),
        coeffsY: numbers(d.coeffs_y, "coeffs_y"),
        norm: [number(d.x0, "x0"), number(d.sx, "sx"), number(d.y0, "y0"), number(d.sy, "sy")],
      };
    case "polynomial3d":
      return {
        kind: "polynomial3d",
        planeRms: numbers(d.plane_rms, "plane_rms"),
        coeffsU: numbers(d.coeffs_u, "coeffs_u"),
        coeffsV: numbers(d.coeffs_v, "coeffs_v"),
      };
    case "pinhole":
      return {
        kind: "pinhole",
        fx: number(d.fx, "fx"), fy: number(d.fy, "fy"), cx: number(d.cx, "cx"), cy: number(d.cy, "cy"),
        dist: numbers(d.dist_coeffs, "dist_coeffs"),
      };
    default:
      throw new Error(`the model reply names model type ${JSON.stringify(d.model_type)}, not a planar model`);
  }
}

const coeffText = (cs: number[]) => `[${cs.map((c) => c.toPrecision(6)).join(", ")}]`;

/** The saved model of the tab's camera: its image scale, its fit residual, its numbers and its proof figures. */
function ModelResults({ planar }: { planar: PlanarState }) {
  const { core } = planar;
  const data = core.modelData;
  const read = useMemo((): (
    { summary: ModelSummary; pxPerMm: CameraPxPerMm[]; error: null } | { summary: null; pxPerMm: null; error: string } | null
  ) => {
    if (!data || data.exists !== true) return null;
    try {
      return { summary: readModelSummary(data), pxPerMm: readPxPerMm(data.px_per_mm, "the model reply"), error: null };
    } catch (e) {
      return { summary: null, pxPerMm: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [data]);
  if (!data || !read || core.camera == null) return null;
  const rms = modelRms(data);
  const s = read.summary;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Camera model</CardTitle>
        <CardDescription>The saved model of camera {core.camera}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {read.error && <p role="alert" className="text-sm text-red-700">The saved model cannot be shown: {read.error}</p>}
        {read.pxPerMm && <PxPerMmTiles scales={read.pxPerMm} />}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
          <div><span className="text-muted-foreground">Model:</span><span className="ml-2 font-medium">{String(data.model_type)}</span></div>
          <div>
            <span className="text-muted-foreground">RMS residual:</span>
            <span className="ml-2 font-medium">{rms ? `${rms.value.toFixed(4)} ${rms.unit}` : "not stated by the model"}</span>
          </div>
          <div><span className="text-muted-foreground">Views used:</span><span className="ml-2 font-medium">{String(data.num_images_used)}</span></div>
        </div>
        {s?.kind === "polynomial" && (
          <div className="grid md:grid-cols-2 gap-4 text-xs">
            <div><h4 className="text-sm font-semibold mb-1">Coefficients X (mm)</h4><div className="font-mono bg-muted p-2 rounded break-all">{coeffText(s.coeffsX)}</div></div>
            <div><h4 className="text-sm font-semibold mb-1">Coefficients Y (mm)</h4><div className="font-mono bg-muted p-2 rounded break-all">{coeffText(s.coeffsY)}</div></div>
            <div className="text-sm">Normalisation: x0 {s.norm[0].toFixed(1)} px, sx {s.norm[1].toFixed(1)} px, y0 {s.norm[2].toFixed(1)} px, sy {s.norm[3].toFixed(1)} px</div>
          </div>
        )}
        {s?.kind === "polynomial3d" && (
          <div className="grid md:grid-cols-2 gap-4 text-xs">
            <div><h4 className="text-sm font-semibold mb-1">Coefficients u (px)</h4><div className="font-mono bg-muted p-2 rounded break-all">{coeffText(s.coeffsU)}</div></div>
            <div><h4 className="text-sm font-semibold mb-1">Coefficients v (px)</h4><div className="font-mono bg-muted p-2 rounded break-all">{coeffText(s.coeffsV)}</div></div>
            <div className="text-sm">RMS per level: {s.planeRms.map((r) => `${r.toFixed(4)} px`).join(", ")}</div>
          </div>
        )}
        {s?.kind === "pinhole" && (
          <div className="grid md:grid-cols-2 gap-4 text-sm">
            <div>fx {s.fx.toFixed(1)} px, fy {s.fy.toFixed(1)} px, cx {s.cx.toFixed(1)} px, cy {s.cy.toFixed(1)} px</div>
            <div><span className="text-muted-foreground">Distortion:</span><span className="ml-2 font-mono text-xs">{coeffText(s.dist)}</span></div>
          </div>
        )}
        <CalibrationFigureGallery
          query={{ method: PLANAR_METHOD, camera: core.camera, source_path_idx: core.sourcePathIdx }}
          trigger={data}
        />
      </CardContent>
    </Card>
  );
}
