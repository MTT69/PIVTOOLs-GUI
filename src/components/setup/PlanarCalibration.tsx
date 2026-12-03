"use client";

import React, { useCallback, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { NumberField, NumberInput } from "@/components/shared/NumberField";
import { PathPicker } from "@/components/shared/PathPicker";
import { CameraSelectItem } from "@/components/shared/CameraName";
import { CalibrationSourceLine } from "@/components/setup/CalibrationSourceLine";
import { SourceDiagnosis } from "@/components/setup/SourceDiagnosis";
import { ValidationAlert } from "@/components/setup/ValidationAlert";
import { FirstFrameNumber } from "@/components/setup/FirstFrameNumber";
import { CameraSubfolderInputs, Im7SubfolderToggle, usesCameraFolders } from "@/components/setup/CameraSubfolderInputs";
import { ChangedSinceGenerate } from "@/components/setup/ChangedSinceGenerate";
import { CalibrationFigureGallery } from "@/components/setup/CalibrationFigureGallery";
import { SetActiveButton } from "@/components/setup/SetActiveButton";
import { ApplyDatasetButtons, ApplyJobsStatus, defaultDatasetIdx } from "@/components/setup/ApplyToDatasets";
import { JointMultiCamera } from "@/components/setup/JointMultiCamera";
import { BoardPicker } from "@/components/setup/calibration/BoardPicker";
import { ViewStatusList } from "@/components/setup/calibration/ViewStatusList";
import { ClickPanel } from "@/components/setup/calibration/ClickPanel";
import { FramePanel } from "@/components/setup/calibration/FramePanel";
import CalibrationImageViewer from "@/components/viewer/CalibrationImageViewer";
import { CameraIdentityProvider } from "@/contexts/CameraIdentityContext";
import { useNumberField } from "@/hooks/useNumberField";
import { ANY_NUMBER_OR_AUTO, numberFieldText } from "@/lib/numberField";
import { storedRecord, viewKey, type ViewState } from "@/lib/calibrationClicks";
import {
  FRAME_NUMBER, MIN_CORNERS, PIV_TYPES, VIEW_COUNT, type ModelData, type PivType, numOrNull, positiveIntOrNull,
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

/** A value the settings reply always sets: null after `formReady` is a broken hydration. */
function loaded<T>(value: T | null, name: string): T {
  if (value === null) throw new Error(`The calibration settings loaded without ${name}`);
  return value;
}

/**
 * The Planar tab: one camera's model from views of a board (dot, ChArUco or stepped), or the
 * joint solve of a multi-camera rig on a dot or ChArUco board. Sections in order: Images, Board,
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
              <p className="text-sm text-muted-foreground">
                {(core.calibrationSources[core.sourcePathIdx] ?? "").trim()
                  ? "Loading the calibration settings…"
                  : "Set the calibration images location: its settings load from there."}
              </p>
            )}
          </CardContent>
        </Card>
        {core.formReady && !planar.joint && <ModelResults planar={planar} />}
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
      {planar.joint && core.board && (planar.backend === "dotboard" || planar.backend === "charuco") ? (
        <>
          <ModelSection planar={planar} />
          <JointMultiCamera
            board={planar.backend}
            cameraOptions={core.cameraOptions}
            sourcePathIdx={core.sourcePathIdx}
            numImages={core.frameCount}
            imageFormat={core.imageFormat}
            imageType={core.imageType}
            settingsEpoch={core.sourceEpoch}
            validationValid={!!core.validation?.valid}
            viewerRefreshKey={core.viewerRefreshKey}
            datumFrame={datumFrame}
            dt={numOrNull(core.dt)}
            calibrateVectors={core.startApply}
            applyJobs={core.applyJobs}
            isVectorCalibrating={core.applyRunning}
            onCancelApply={core.cancelApply}
            basePaths={basePaths}
            defaultDatasetIdx={defaultDatasetIdx(config)}
            pivType={pivType}
            onPivTypeChange={core.setPivType}
            setActiveControl={setActive}
          />
        </>
      ) : core.board ? (
        <>
          <DetectSection planar={planar} camera={camera} datumFrame={datumFrame} />
          <div className="border-t pt-4 space-y-2">
            <h3 className="text-sm font-semibold">Frame</h3>
            {core.loadedWorldFrame ? (
              <FramePanel
                frame={core.loadedWorldFrame}
                camera={camera}
                datumFrame={datumFrame}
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
      {planar.isStepped && core.cameraOptions.length > 1 && (
        <p className="text-xs text-muted-foreground">
          A stepped board is calibrated one camera at a time: pick the camera in the Detect section.
        </p>
      )}
    </div>
  );
}

/** Detect: the views with their overlay, one status row per view, and the click panel. */
function DetectSection({ planar, camera, datumFrame }: { planar: PlanarState; camera: number; datumFrame: number }) {
  const { core, clicks } = planar;
  const [currentFrame, setCurrentFrame] = useState<number>(datumFrame);
  const { isStepped, loadPose } = planar;
  const handleFrameChange = useCallback((idx: number) => {
    setCurrentFrame(idx);
    if (isStepped) void loadPose(idx);
  }, [isStepped, loadPose]);

  const datumField = useNumberField({ value: datumFrame, rule: FRAME_NUMBER, onCommit: (v) => { core.setDatumFrame(v); return true; } });
  const target = clicks.target;
  const onTarget = !!target && target.camera === camera && target.frame === currentFrame;
  const activeKey = target ? viewKey(target.camera, target.frame) : null;
  const detectLabel = planar.backend === "charuco" ? "Detect markers" : "Detect dots";

  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Detect</h3>
      <div className="flex items-end gap-4 flex-wrap">
        <div className="w-40">
          <Label htmlFor="planar-datum-frame" className="text-sm font-medium">Datum view</Label>
          <NumberInput id="planar-datum-frame" field={datumField} />
        </div>
        {isStepped && core.cameraOptions.length > 1 && (
          <div className="w-40">
            <Label className="text-sm font-medium">Camera</Label>
            <Select value={String(camera)} onValueChange={(v) => core.setCamera(Number(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{core.cameraOptions.map((c) => <CameraSelectItem key={c} camera={c} />)}</SelectContent>
            </Select>
          </div>
        )}
        <Button variant="outline" size="sm" disabled={planar.detecting || !core.validation?.valid} onClick={() => void planar.detect()}>
          {planar.detecting && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}{detectLabel}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        The datum view is the board pose that holds the world frame (Z = 0 on the board&apos;s front face).
      </p>
      {planar.redetect && (
        <div role="alert" className="text-sm text-amber-800 bg-amber-50 border border-amber-300 rounded p-2 flex items-center gap-2 flex-wrap">
          <AlertTriangle className="h-4 w-4" />
          <span className="flex-1">{planar.redetect}</span>
          <Button size="sm" variant="outline" disabled={planar.detecting} onClick={() => void planar.detect()}>Detect again</Button>
        </div>
      )}
      {planar.detectError && (
        <div role="alert" className="text-sm text-red-600 flex items-center gap-1"><AlertTriangle className="h-4 w-4" />{planar.detectError}</div>
      )}
      {!isStepped && core.detectionsStale && <p className="text-sm text-muted-foreground">{core.detectionsStale}</p>}
      {core.validation?.valid && (
        <CalibrationImageViewer
          backendUrl="/backend"
          sourcePathIdx={core.sourcePathIdx}
          camera={camera}
          numImages={core.frameCount}
          refreshKey={core.viewerRefreshKey}
          onFrameChange={handleFrameChange}
          savedDetections={planar.overlay}
          showSavedOverlay={core.showOverlay}
          onSavedOverlayChange={core.setShowOverlay}
          pointSelectMode={onTarget && clicks.role !== null}
          onPointSelect={(px, py) => { if (onTarget) void clicks.handlePoint(px, py); }}
          selectedMarkers={onTarget ? clicks.markers : []}
          externalFrame={target?.frame}
          detectionLoading={core.modelLoading}
        />
      )}
      <ViewStatusList
        views={planar.views}
        stored={planar.storedClicks}
        answers={planar.answers}
        skipped={planar.skipped}
        activeKey={activeKey}
        canClick={planar.canClick}
        onClick={(v: ViewState, record) => clicks.start({ camera: v.camera, frame: v.frame }, record)}
        onSkip={planar.skip}
        onUnskip={planar.unskip}
        onClearClicks={(v: ViewState) => void clicks.removeClicks({ camera: v.camera, frame: v.frame })}
        disabled={clicks.busy || planar.detecting}
      />
      <ClickPanel clicks={clicks} setsWorldFrame={!!target && target.camera === camera && target.frame === datumFrame} />
    </div>
  );
}

/** Model: polynomial or pinhole, and for a pinhole fit of one or two views whether k2 is pinned. */
function ModelSection({ planar }: { planar: PlanarState }) {
  const { core } = planar;
  const modelType = loaded(planar.modelType, "methods.planar.model_type");
  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Model</h3>
      <div className="max-w-md">
        <Label htmlFor="planar-model-type" className="text-sm font-medium">Camera model</Label>
        <Select value={modelType} onValueChange={(v) => planar.setModelType(v as PlanarModelType)}>
          <SelectTrigger id="planar-model-type"><SelectValue /></SelectTrigger>
          <SelectContent>
            {PLANAR_MODEL_TYPES.map((t) => <SelectItem key={t} value={t}>{MODEL_TYPE_LABEL[t]}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {planar.showFixK2 && (
        <div className="flex items-center gap-2">
          <Switch id="planar-fix-k2" checked={loaded(core.fixK2, "fit.fix_k2")} onCheckedChange={core.setFixK2} />
          <Label htmlFor="planar-fix-k2" className="text-sm">Pin k2 (the r⁴ radial distortion term)</Label>
        </div>
      )}
    </div>
  );
}

/** Calibrate: Δt, the typed origin when camera 1's datum has no clicks, and Calibrate. */
function CalibrateSection({ planar, camera }: { planar: PlanarState; camera: number }) {
  const { core } = planar;
  const dtField = useNumberField({ value: numOrNull(core.dt), rule: ANY_NUMBER_OR_AUTO, onCommit: (v) => { core.setDt(numberFieldText(v)); return true; } });
  // A view that needs clicks is clicked or skipped before the fit, so none is left out unseen.
  const unresolved = planar.views.filter((v) => v.status === "needs_clicks"
    && storedRecord(planar.storedClicks, v.camera, v.frame) == null
    && !planar.skipped.has(viewKey(v.camera, v.frame)));
  const blocked = !core.validation?.valid
    ? "Validate the calibration images first"
    : planar.views.length === 0
      ? "Detect the views first"
      : unresolved.length > 0
        ? `Click or skip ${unresolved.map((v) => `view ${v.frame}`).join(", ")} first`
        : !planar.typedOrigin.ok
          ? planar.typedOrigin.error
          : null;

  return (
    <div className="border-t pt-4 space-y-3">
      <h3 className="text-sm font-semibold">Calibrate</h3>
      <div className="grid md:grid-cols-3 gap-4">
        <div>
          <Label htmlFor="planar-dt" className="text-sm font-medium">Δt (seconds)</Label>
          <NumberInput id="planar-dt" field={dtField} />
          <p className="text-xs text-muted-foreground mt-1">Time between the two frames of a pair, stamped into the model.</p>
        </div>
        {!planar.datumClicked && (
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
          {planar.generating ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Calibrating…</> : `Calibrate camera ${camera}`}
        </Button>
        {blocked && <span className="text-xs text-muted-foreground">{blocked}</span>}
      </div>
      <ChangedSinceGenerate fields={core.changedSinceGenerate} />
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

/** The saved model of the tab's camera: its fit residual, its numbers and its proof figures. */
function ModelResults({ planar }: { planar: PlanarState }) {
  const { core } = planar;
  const data = core.modelData;
  const read = useMemo((): { summary: ModelSummary; error: null } | { summary: null; error: string } | null => {
    if (!data || data.exists !== true) return null;
    try {
      return { summary: readModelSummary(data), error: null };
    } catch (e) {
      return { summary: null, error: e instanceof Error ? e.message : String(e) };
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
