"use client";
import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldError, NumberField } from "@/components/shared/NumberField";
import { ANY_NUMBER, ANY_NUMBER_OR_AUTO, numberFieldText, parseNumberField, parseNumberPair, type NumberPairErrors } from "@/lib/numberField";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertTriangle, Loader2, Crosshair, Ruler } from "lucide-react";
import { MarkerPoint, OverlayLine } from "@/components/viewer/zoomableCanvas";
import CalibrationImageViewer from "@/components/viewer/CalibrationImageViewer";
import { clearCalibrationFrameCache, warmCalibrationFrameCache, calibrationViewerRefreshKey } from "@/hooks/useCalibrationImageViewer";
import { CalibrationFigureGallery } from "@/components/setup/CalibrationFigureGallery";
import { ValidationAlert } from "@/components/setup/ValidationAlert";
import { SetActiveButton } from "@/components/setup/SetActiveButton";
import { CameraSubfolderInputs, Im7SubfolderToggle, usesCameraFolders } from "@/components/setup/CameraSubfolderInputs";
import { sanitizePath, withSourceAt } from "@/lib/sourcePath";
import { PathPicker } from "@/components/shared/PathPicker";
import { CalibrationSourceLine } from "@/components/setup/CalibrationSourceLine";
import { ApplyDatasetButtons, ApplyJobsStatus, defaultDatasetIdx } from "@/components/setup/ApplyToDatasets";
import { FirstFrameNumber } from "@/components/setup/FirstFrameNumber";
import { SourceDiagnosis } from "@/components/setup/SourceDiagnosis";
import { isApplyJobActive } from "@/lib/applyJob";
import { DiagnosisEntry, SuggestionApply, parseDiagnosis } from "@/lib/sourceDiagnosis";
import {
  CameraValidationResult, PIV_TYPES, PivType, SidecarSettings, calibrationIdentities, emptyValidation, loaded, loadedChoice,
  loadedFlag, loadedNumberText, loadedRequired, numOrNull, SETTINGS_NOT_SAVED,
} from "@/hooks/calibration/shared";
import {
  RefusedField, putBack, putBackChoice, putBackNumberText, putBackRefusedSave, restoreFields, storedFlag, storedText, storedTextList,
} from "@/hooks/calibration/refusedSave";
import { NO_IDENTITIES } from "@/lib/cameraIdentity";
import { applyCalibrationSuggestion } from "@/lib/calibrationApply";
import { commitCalibrationPath } from "@/hooks/calibration/commitCalibrationPath";
import { useCalibrationFill } from "@/contexts/SourceFillContext";
import { CommitKind } from "@/lib/sourceFill";
import { CalibrationJobFamily, useCalibrationJobs } from "@/contexts/CalibrationJobContext";
import { backendError, fetchJson, postJson, errorMessage, saveErrorText } from "@/lib/api";
import { fetchCalibrationSources } from "@/lib/configBody";
import { retrySource, settingsFilePointer } from "@/lib/settingsFileRefusal";
import { useCalibrationFailure, useNoteSettingsAnswer, useShowSettingsRefusal } from "@/contexts/SettingsRefusalContext";
import { type ScaleFactorGenerated, useCalibrationApi } from "@/hooks/useCalibrationApi";
import { PxPerMmTile } from "@/components/setup/calibration/PxPerMm";
import { FiguresUnwrittenLines } from "@/components/setup/calibration/FiguresUnwrittenLines";
import { useCalibrationDefaults } from "@/hooks/calibration/useCalibrationDefaults";
import { type AxisPair, type ImageDirection, IMAGE_DIRECTIONS } from "@/lib/calibrationBoard";
import { readWorldFrame } from "@/lib/calibrationClicks";
import {
  GCInlineControls,
  GlobalFrameSummary,
  useGlobalCoordinates,
  getGlobalCoordMarkers,
  getGlobalCoordViewerTarget,
  handleGlobalCoordPointSelect,
} from "@/components/setup/GlobalCoordinateSetup";
import { CameraName, CameraSelectItem } from "@/components/shared/CameraName";
import { CameraIdentityProvider } from "@/contexts/CameraIdentityContext";

interface ScaleFactorCalibrationProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  cameraOptions: number[];
  sourcePaths: string[];
  refetchConfig: () => Promise<void>;
}

/** Image-down pixel unit vector of each direction. */
const IMAGE_DIRECTION_PX: Record<ImageDirection, [number, number]> = {
  right: [1, 0],
  left: [-1, 0],
  up: [0, -1],
  down: [0, 1],
};

/**
 * Put one stored axis direction back after a refused save, while the control still shows the
 * sent one (`putBack`). A file holding no value leaves the control as it is.
 */
function putBackAxisWith(
  setAxes: React.Dispatch<React.SetStateAction<AxisPair | null>>, key: keyof AxisPair, field: RefusedField,
): void {
  if (field.stored == null) return;
  const stored = loadedChoice(field.stored, field.path, IMAGE_DIRECTIONS);
  setAxes((shown) => (shown && shown[key] === field.sent ? { ...shown, [key]: stored } : shown));
}

/** The select key of an axis pair. */
const axisPairKey = (a: AxisPair) => `${a.x_dir}|${a.y_dir}`;

/** Every request of this tab names its method; the backend has no board for it. */
const SCALE_FACTOR_METHOD = "scale_factor";

type PickMode = "none" | "origin" | "measure";

const BASE = "/backend/calibration";
/** The origin's world mm text before anything is typed or restored: the world origin on the origin pixel. */
const ORIGIN_MM_START = "0";

/**
 * Whether a scale-factor model reply's origin was picked on a calibration image, and on which
 * 1-based frame (null when it was not). The record says so in `world_frame.image_used`, and its
 * top-level `frame_idx` must agree: the frame its world frame was set on when an image was used,
 * null when none was. A reply that breaks either rule throws naming the field.
 */
function scaleFactorImageFrame(m: Record<string, unknown>): { imageUsed: boolean; frame: number | null } {
  const wf = readWorldFrame(m.world_frame, "the model reply's world_frame");
  if (!wf.image_used) {
    if (m.frame_idx !== null) {
      throw new Error(`the model reply's frame_idx is ${JSON.stringify(m.frame_idx)} for a model made without images, not null`);
    }
    return { imageUsed: false, frame: null };
  }
  if (m.frame_idx !== wf.datum_frame) {
    throw new Error(`the model reply's frame_idx is ${JSON.stringify(m.frame_idx)}, not the frame its world frame was set on (${wf.datum_frame})`);
  }
  return { imageUsed: true, frame: wf.datum_frame };
}

export const ScaleFactorCalibration: React.FC<ScaleFactorCalibrationProps> = ({
  config,
  updateConfig,
  cameraOptions,
  sourcePaths,
  refetchConfig,
}) => {
  const c2 = useCalibrationApi();
  // The right-handed axis pairs the backend accepts (`scale_factor_axis_pairs`).
  const calibrationDefaults = useCalibrationDefaults();

  // --- Source + image selection -------------------------------------------------
  // The source LIST is the config pointer, fetched from the backend on mount (the
  // `config` prop is not kept in sync by the other calibration tabs); everything
  // else hydrates from the per-source settings sidecar (GET /calibration/settings, which seeds a
  // source with no file from the backend's defaults). The form holds no defaults of its own:
  // every setting is blank ('' or null) until that read sets it.
  const [sourcePathIdx, setSourcePathIdx] = useState(0);
  const [camera, setCamera] = useState(cameraOptions[0] || 1);
  // '' = unset in the file (image format and type may be unset until the user picks them).
  const [imageFormat, setImageFormat] = useState<string>('');
  const [imageType, setImageType] = useState<string>('');
  // Sidecar image.zero_based_indexing: the first FILE is numbered 0 (frames stay 1-based).
  const [zeroBasedIndexing, setZeroBasedIndexing] = useState<boolean | null>(null);
  const [calibrationSources, setCalibrationSources] = useState<string[]>([]);
  // The path box writes the selected source's entry. Functional update: a pick writes
  // the text and then the path in one event.
  const setSourcePath = useCallback((path: string) => {
    setCalibrationSources(prev => withSourceAt(prev, sourcePathIdx, path));
  }, [sourcePathIdx]);
  // Opens once the source list has loaded. Gates hydration and every write: an
  // unknown list must never be persisted back over the real one.
  const [configLoaded, setConfigLoaded] = useState(false);
  // A failed source-list load leaves the gate closed for good, so it gets its own
  // alert: `validation` is cleared by other effects and only renders with images on.
  const [sourcesLoadError, setSourcesLoadError] = useState<string | null>(null);
  // Last failed write of the source list, sidecar settings or PIV type; cleared by a success.
  const [saveError, setSaveError] = useState<string | null>(null);
  // Why the selected source's settings did not load; shown whatever the images toggle holds,
  // since the toggle itself comes from those settings. Cleared by a load that succeeds.
  const [settingsLoadError, setSettingsLoadError] = useState<string | null>(null);
  // A refused settings.yaml goes to the panel above the tabs, until its source reads cleanly.
  const noteSettingsAnswer = useNoteSettingsAnswer();
  const calibrationFailure = useCalibrationFailure();
  const [useCameraSubfolders, setUseCameraSubfolders] = useState<boolean | null>(null);
  const [cameraSubfolders, setCameraSubfolders] = useState<string[]>([]);
  // Addressed by camera number (the backend reads subfolders[camera - 1]), never by list position.
  const setSubfolderFor = useCallback((cam: number, value: string) => {
    setCameraSubfolders(prev => {
      const next = [...prev];
      while (next.length < cam) next.push("");
      next[cam - 1] = value;
      return next;
    });
  }, []);
  const [frameIdx, setFrameIdx] = useState(1);
  // Image-less mode: the uniform pixel->mm map needs no image, so a model can be
  // typed in, generated and re-edited with no calibration images on disk (explicit
  // use_image flag; the proof figure is skipped). Persisted per source as the sidecar's
  // methods.scale_factor.use_images; null until the source's settings load.
  const [useImages, setUseImages] = useState<boolean | null>(null);

  // --- Scale-factor params (persist to the sidecar; NO frontend defaults) --------
  const [pxPerMm, setPxPerMm] = useState<string>('');
  const [dt, setDt] = useState<string>('');
  const [originPx, setOriginPx] = useState<[number, number] | null>(null);
  // Whether originPx belongs on the calibration images: false while it is the origin of a
  // restored model made without images (its world_frame.image_used is false), whose pixel was
  // typed against no image. A pick on the image or a typed change makes it true again.
  const [originOnImage, setOriginOnImage] = useState(true);
  // The image directions of world +X and +Y (methods.scale_factor.x_dir / y_dir); null until the
  // source's settings load. The user's pick is saved back to the settings file.
  const [axes, setAxes] = useState<AxisPair | null>(null);
  // World (X, Y) mm assigned to the picked origin pixel — same semantics as the board
  // tabs' world-frame "Origin is at X/Y mm" inputs (baked into the model at generate).
  const [originMmX, setOriginMmX] = useState(ORIGIN_MM_START);
  const [originMmY, setOriginMmY] = useState(ORIGIN_MM_START);
  // The origin (mm) boxes as they read; their errors show once a box is left or Generate is pressed.
  const originMm = useMemo(() => parseNumberPair(originMmX, originMmY, ANY_NUMBER), [originMmX, originMmY]);
  const [originMmErrors, setOriginMmErrors] = useState<NumberPairErrors>({});
  const checkOriginMm = () => setOriginMmErrors(originMm.ok ? {} : originMm.errors);
  // The origin picked or typed for one source and camera is not another's: a switch (or an
  // in-place path edit) starts it over, and the new one's saved model, if any, restores its own.
  const resetOrigin = useCallback(() => {
    setOriginPx(null);
    setOriginOnImage(true);
    setOriginMmX(ORIGIN_MM_START);
    setOriginMmY(ORIGIN_MM_START);
    setOriginMmErrors({});
  }, []);

  // Buffered numeric origin entry (commit on blur), kept in sync with picked origin.
  const [originXInput, setOriginXInput] = useState("");
  const [originYInput, setOriginYInput] = useState("");
  useEffect(() => {
    setOriginXInput(originPx ? originPx[0].toFixed(1) : "");
    setOriginYInput(originPx ? originPx[1].toFixed(1) : "");
  }, [originPx]);
  const commitOrigin = useCallback(() => {
    const x = parseFloat(originXInput);
    const y = parseFloat(originYInput);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // A blur that changed nothing leaves a restored origin where it was.
    const changed = !originPx
      || x.toFixed(1) !== originPx[0].toFixed(1) || y.toFixed(1) !== originPx[1].toFixed(1);
    setOriginPx([x, y]);
    if (changed) setOriginOnImage(true);
  }, [originXInput, originYInput, originPx]);

  // --- Viewer interaction ---------------------------------------------------------
  const [pickMode, setPickMode] = useState<PickMode>("none");
  const [measureP1, setMeasureP1] = useState<[number, number] | null>(null);
  const [measureP2, setMeasureP2] = useState<[number, number] | null>(null);
  const [measureMm, setMeasureMm] = useState<string>("");

  // --- Result + figures ---------------------------------------------------------
  // Figures are rendered by the shared CalibrationFigureGallery (keyed on `result`), so
  // there is no local figure-list state — it fetches the list for the model locator.
  const [result, setResult] = useState<any>(null);
  // The last generate's answer and the proof figures it could not write. Shown only while that
  // answer is the result on screen, so a loaded model or another camera's never carries it.
  const [generated, setGenerated] = useState<ScaleFactorGenerated | null>(null);

  // --- Vector calibration type (rig.piv_type in the settings sidecar) ------------
  const [vectorTypeName, setVectorTypeName] = useState<PivType | null>(null);

  // --- After a refused settings save: put the sent controls back (`putBackRefusedSave`) ---
  // One restorer per field either settings save below sends.
  const restoreSent = useCallback((fields: RefusedField[]) => {
    const putBackAxis = (key: keyof AxisPair, f: RefusedField) => putBackAxisWith(setAxes, key, f);
    restoreFields(fields, {
      "image.image_format": (f) => putBack(setImageFormat, (f.sent as string | null) ?? '', storedText(f)),
      "image.image_type": (f) => putBack(setImageType, (f.sent as string | null) ?? '', storedText(f)),
      "image.zero_based_indexing": (f) => putBack<boolean | null>(setZeroBasedIndexing, f.sent as boolean, storedFlag(f)),
      "image.use_camera_subfolders": (f) => putBack<boolean | null>(setUseCameraSubfolders, f.sent as boolean, storedFlag(f)),
      "image.camera_subfolders": (f) => putBack(setCameraSubfolders, f.sent as string[], storedTextList(f)),
      "rig.dt": (f) => putBackNumberText(setDt, f),
      "rig.piv_type": (f) => putBackChoice(setVectorTypeName, f, PIV_TYPES),
      "methods.scale_factor.px_per_mm": (f) => putBackNumberText(setPxPerMm, f),
      "methods.scale_factor.use_images": (f) => putBack<boolean | null>(setUseImages, f.sent as boolean, storedFlag(f)),
      "methods.scale_factor.x_dir": (f) => putBackAxis("x_dir", f),
      "methods.scale_factor.y_dir": (f) => putBackAxis("y_dir", f),
    });
  }, []);

  const handleVectorTypeChange = useCallback(async (value: PivType) => {
    setVectorTypeName(value);
    const sent = { rig: { piv_type: value } };
    // The form's source as this save starts; a newer load means it shows another source.
    const seq = settingsSeqRef.current;
    try {
      await postJson("/backend/calibration/settings", { source_path_idx: sourcePathIdx, settings: sent });
      setSaveError(null);
    } catch (e) {
      // A refused change wrote nothing: the choice goes back to what the file holds.
      const putBackProblem = await putBackRefusedSave(e, {
        sourcePathIdx, sent, isCurrent: () => settingsSeqRef.current === seq, restore: restoreSent,
      });
      // A file refused on disk goes to the panel; this line points there.
      noteSettingsAnswer(sourcePathIdx, e);
      setSaveError([`PIV type not saved: ${settingsFilePointer(e) ?? saveErrorText(e)}`, putBackProblem].filter(Boolean).join(" "));
    }
  }, [sourcePathIdx, restoreSent, noteSettingsAnswer]);

  // --- Source path validation (folder/pattern diagnosis with one-click fixes) ---
  const [validation, setValidation] = useState<CameraValidationResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [viewerRefreshKey, setViewerRefreshKey] = useState('');

  // --- Multi-camera global coordinates (shared chain, per-source sidecar) -------
  const gc = useGlobalCoordinates(cameraOptions, sourcePathIdx);
  const gcViewerTarget = getGlobalCoordViewerTarget(gc);
  const gcIsSelecting = gc.selectionMode !== "none";

  // The viewer follows the GC target camera/frame while a GC pick is active.
  const viewCamera = gcIsSelecting && gcViewerTarget ? gcViewerTarget.camera : camera;
  const viewFrame = gcIsSelecting && gcViewerTarget ? gcViewerTarget.frame : frameIdx;

  const locator = useCallback(
    () => ({ method: SCALE_FACTOR_METHOD, camera, source_path_idx: sourcePathIdx }),
    [camera, sourcePathIdx]);

  // --- Hydrate from the per-source settings sidecar ------------------------------
  // CalibrationImageViewer fetches frames WITHOUT image_format/image_type params —
  // the backend reads them from the SIDECAR, so edits must land there before the
  // viewer or validation can see them. Hydration is per-source; `settingsEpoch`
  // bumps after each load so the persist effect below re-fires once (echo save
  // persists a fresh seed), and `settingsReadyRef` blocks writes mid-hydration.
  const settingsReadyRef = useRef(false);
  const settingsSeqRef = useRef(0);
  const [settingsEpoch, setSettingsEpoch] = useState(0);
  // Index of the source whose sidecar the form now holds. The viewer renders only for that
  // source: on the render that switches source, the previous source's valid validation is
  // still set, and the viewer's own fetch effect runs before any parent effect could clear it.
  const [hydratedIdx, setHydratedIdx] = useState<number | null>(null);
  // The source directory the displayed form/model belongs to — lets the persist
  // effect detect an in-place path edit (same index, new string) and rehydrate
  // instead of writing the old source's settings into the new directory.
  const loadedSourcePathRef = useRef<string>('');
  // Bumped to force a rehydrate + model reload after an in-place path edit
  // (sourcePathIdx alone doesn't change in that case).
  const [sourceReloadTick, setSourceReloadTick] = useState(0);

  // The source list as the server holds it, null until it has loaded. A silent fill compares
  // a typed path with it and writes over it, never over the unsaved list in the box.
  const savedSourcesRef = useRef<string[] | null>(null);

  // Load the source list (config pointer) on mount.
  useEffect(() => {
    (async () => {
      try {
        const sources = await fetchCalibrationSources();
        setCalibrationSources(sources);
        savedSourcesRef.current = sources;
        // The persist effect can fire before the first hydrate returns; without
        // this it would read the still-empty ref as an in-place path edit.
        loadedSourcePathRef.current = sources[0] ?? '';
        setConfigLoaded(true);
      } catch (e) {
        setSourcesLoadError(errorMessage(e));
      }
    })();
  }, []);

  useEffect(() => {
    if (!configLoaded) return;
    settingsReadyRef.current = false;
    const seq = ++settingsSeqRef.current;
    // No source path yet: there is no sidecar to read. The persist effect below
    // saves the path once typed and bumps `sourceReloadTick` to rehydrate.
    if (!(calibrationSources[sourcePathIdx] ?? '').trim()) return;
    (async () => {
      try {
        const data = await fetchJson(`/backend/calibration/settings?source_path_idx=${sourcePathIdx}`);
        if (seq !== settingsSeqRef.current) return;  // superseded by a newer load
        // Every answer at 2xx carries the settings (a refused file answers 422, thrown above). The
        // catch keeps the guard CLOSED: the form still holds another source's values and an open
        // guard would let the debounced save write them into THIS source's sidecar.
        if (!data.settings) throw new Error(backendError(data.error, "calibration/settings answered no settings"));
        // Read every field first: the file holds each one (the backend's schema refuses one that
        // does not), so a missing or mistyped value fails the load, naming it, before any field
        // changes.
        const settings = data.settings as SidecarSettings;
        const img = loadedRequired(settings.image, 'image');
        const rig = loadedRequired(settings.rig, 'rig');
        const sf = loadedRequired(loadedRequired(settings.methods, 'methods').scale_factor, 'methods.scale_factor');
        const format = loadedRequired(img.image_format, 'image.image_format');
        const type = loadedRequired(img.image_type, 'image.image_type');
        const zeroBased = loadedFlag(img.zero_based_indexing, 'image.zero_based_indexing');
        const useSubfolders = loadedFlag(img.use_camera_subfolders, 'image.use_camera_subfolders');
        const subfolders = loadedRequired(img.camera_subfolders, 'image.camera_subfolders');
        const dtText = loadedNumberText(rig.dt, 'rig.dt');
        const piv = loadedChoice(rig.piv_type, 'rig.piv_type', PIV_TYPES);
        const pxPerMmText = loadedNumberText(sf.px_per_mm, 'methods.scale_factor.px_per_mm');
        const images = loadedFlag(sf.use_images, 'methods.scale_factor.use_images');
        const axisPair: AxisPair = {
          x_dir: loadedChoice(sf.x_dir, 'methods.scale_factor.x_dir', IMAGE_DIRECTIONS),
          y_dir: loadedChoice(sf.y_dir, 'methods.scale_factor.y_dir', IMAGE_DIRECTIONS),
        };
        setImageFormat(format ?? '');
        setImageType(type ?? '');
        setZeroBasedIndexing(zeroBased);
        setUseCameraSubfolders(useSubfolders);
        setCameraSubfolders(subfolders);
        setDt(dtText);
        setVectorTypeName(piv);
        setPxPerMm(pxPerMmText);
        setUseImages(images);
        setAxes(axisPair);
        setSettingsLoadError(null);
        loadedSourcePathRef.current = calibrationSources[sourcePathIdx] ?? '';
        settingsReadyRef.current = true;
        setHydratedIdx(sourcePathIdx);
        setSettingsEpoch(n => n + 1);
        noteSettingsAnswer(sourcePathIdx, null);
      } catch (e) {
        if (seq !== settingsSeqRef.current) return;
        setValidation(null);
        setSettingsLoadError(`Failed to load calibration settings: ${calibrationFailure(sourcePathIdx, e)}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configLoaded, sourcePathIdx, sourceReloadTick]);

  // --- Persist (debounced): source list to config.yaml, the rest to the sidecar ---
  // The source list saves as soon as it has loaded — NOT only after a sidecar
  // hydrate, which needs a saved source path to succeed. The sidecar write keeps
  // its own `settingsReadyRef` guard below.
  // `persist` never rejects (every write is caught into `saveError`). The timer and an applied
  // suggestion both go through `runPersist`, which keeps the running save in `persistInFlightRef`
  // so the apply can wait for it instead of racing its POSTs.
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistInFlightRef = useRef<Promise<void>>(Promise.resolve());
  // Whether the last save wrote the whole form (the source list and the sidecar): false after a
  // failed write, or a sidecar write held during a path edit or before the settings loaded.
  const formSavedRef = useRef(false);
  const persist = useCallback(async () => {
    // Both writes report into one line, so a later success cannot hide an earlier failure.
    const failures: string[] = [];
    try {
      await postJson("/backend/update_config", {
        calibration: { calibration_sources: calibrationSources },
      });
      savedSourcesRef.current = calibrationSources;
    } catch (e) {
      failures.push(`calibration sources not saved: ${saveErrorText(e)}`);
    }
    // Sidecars are per-source: never write the form into a source it wasn't
    // hydrated from — an in-place path edit repoints the index at a NEW
    // directory while the form still shows the old one's values.
    const currentPath = calibrationSources[sourcePathIdx] ?? '';
    const pathEdited = currentPath !== loadedSourcePathRef.current;
    if (!pathEdited && settingsReadyRef.current) {
      // Only once hydrated (`settingsReadyRef`), so every setting below holds the file's value.
      const sent = {
        image: {
          image_format: imageFormat === '' ? null : imageFormat,
          image_type: imageType === '' ? null : imageType,
          zero_based_indexing: zeroBasedIndexing,
          use_camera_subfolders: useCameraSubfolders,
          camera_subfolders: cameraSubfolders,
        },
        rig: { dt: numOrNull(dt) },
        methods: {
          scale_factor: {
            px_per_mm: numOrNull(pxPerMm),
            use_images: useImages,
            // Sent together: the backend refuses a pair that is not right-handed.
            x_dir: axes?.x_dir,
            y_dir: axes?.y_dir,
          },
        },
      };
      // The form's source as this save starts; a newer load means it shows another source.
      const seq = settingsSeqRef.current;
      try {
        const res = await postJson("/backend/calibration/settings", { source_path_idx: sourcePathIdx, settings: sent });
        // The backend prunes camera_subfolders to the camera count and echoes the stored
        // list; adopt it (unless edited meanwhile) so stale entries are not re-sent.
        const stored = res.settings?.image?.camera_subfolders;
        if (!Array.isArray(stored)) {
          throw new Error("settings save response carries no image.camera_subfolders");
        }
        const sentSubfolders = JSON.stringify(cameraSubfolders);
        if (JSON.stringify(stored) !== sentSubfolders) {
          setCameraSubfolders(prev => (JSON.stringify(prev) === sentSubfolders ? stored : prev));
        }
      } catch (e) {
        // A file refused on disk goes to the panel (a still-refused file repeats the same refusal,
        // which leaves it as it is); this line points there instead of repeating its problems.
        noteSettingsAnswer(sourcePathIdx, e);
        failures.push(`calibration settings not saved: ${settingsFilePointer(e) ?? saveErrorText(e)}`);
        // A refused change wrote nothing: the fields it sent go back to what the file holds.
        const putBackProblem = await putBackRefusedSave(e, {
          sourcePathIdx, sent, isCurrent: () => settingsSeqRef.current === seq, restore: restoreSent,
        });
        if (putBackProblem) failures.push(putBackProblem);
      }
    }
    setSaveError(failures.length ? failures.join("; ") : null);
    formSavedRef.current = failures.length === 0 && !pathEdited && settingsReadyRef.current;
    if (pathEdited) {
      // The persisted sources list now points elsewhere: drop the stale
      // model/overlay and rehydrate settings + model from the new directory.
      loadedSourcePathRef.current = currentPath;
      setResult(null);
      resetOrigin();
      restoredFor.current = "";
      setSourceReloadTick(n => n + 1);
    }
  }, [imageFormat, imageType, zeroBasedIndexing, calibrationSources, useCameraSubfolders, cameraSubfolders,
      pxPerMm, useImages, axes, dt, sourcePathIdx, restoreSent, noteSettingsAnswer, resetOrigin]);
  const persistRef = useRef(persist);
  useEffect(() => {
    persistRef.current = persist;
  }, [persist]);
  // True from the end of the apply's flush until the apply settles: no save may post then.
  const applyingRef = useRef(false);
  // Bumped when an apply settles, so the timer effect re-arms one save. After a successful apply
  // the rehydrated form wins, so that save carries typed edits only when the apply wrote nothing.
  const [persistTick, setPersistTick] = useState(0);
  // Saves are chained, so awaiting `persistInFlightRef` awaits every earlier save too.
  const runPersist = useCallback(() => {
    const p = persistInFlightRef.current.then(() => (applyingRef.current ? undefined : persistRef.current()));
    persistInFlightRef.current = p;
    return p;
  }, []);

  // `settingsEpoch` re-fires the save once after each hydration (echo save of a fresh seed).
  useEffect(() => {
    if (!configLoaded) return;
    const t = setTimeout(() => { persistTimerRef.current = null; void runPersist(); }, 500);
    persistTimerRef.current = t;
    return () => clearTimeout(t);
  }, [persist, runPersist, settingsEpoch, configLoaded, persistTick]);

  // --- Validate the camera's source path/pattern (same route the other tabs use) ----
  const validate = useCallback(async () => {
    // Nothing to validate until the source's settings load.
    if (zeroBasedIndexing === null || useCameraSubfolders === null) return;
    setValidating(true);
    try {
      const raw = await postJson(`${BASE}/validate`, {
        camera, source_path_idx: sourcePathIdx,
        image_format: imageFormat, image_type: imageType, frame_total: 1,
      });
      const result: CameraValidationResult = { ...raw, ...parseDiagnosis(raw) };
      setValidation(result);
      // This tab used to clear the frame cache but never warm it, even though its
      // viewer mounts as soon as the source validates -- so every frame it showed
      // was a cold decode. Built here, once, and handed to both the warmup and the
      // viewer so the two share one key namespace.
      const refreshKey = calibrationViewerRefreshKey({
        sourcePath: calibrationSources[sourcePathIdx] ?? '',
        imageFormat, imageType, zeroBasedIndexing,
        useCameraSubfolders, cameraSubfolders,
        valid: Boolean(result?.valid),
      });
      setViewerRefreshKey(refreshKey);
      if (result?.valid) {
        warmCalibrationFrameCache({
          backendUrl: "/backend",
          cameras: cameraOptions,
          primaryCamera: camera,
          sourcePathIdx,
          refreshKey,
        });
      }
    } catch (e) {
      setValidation(emptyValidation(calibrationFailure(sourcePathIdx, e)));
    } finally {
      setValidating(false);
    }
  }, [camera, sourcePathIdx, imageFormat, imageType, zeroBasedIndexing, cameraOptions,
      calibrationSources, useCameraSubfolders, cameraSubfolders, calibrationFailure]);

  // Debounced past the 500 ms config persist above: source dir + subfolders are resolved
  // from config on the backend, so validation must run after the persist lands.
  // With images off, or before a source path is set, there is nothing to validate —
  // clearing the result also drops the alert.
  useEffect(() => {
    if (!configLoaded) return;
    // Images off, or not yet known (the settings have not loaded), validates nothing.
    if (useImages !== true || !(calibrationSources[sourcePathIdx] ?? '').trim()) {
      setValidation(null);
      setValidating(false);
      return;
    }
    const t = setTimeout(validate, 800);
    return () => clearTimeout(t);
  }, [validate, useImages, calibrationSources, sourcePathIdx, useCameraSubfolders, cameraSubfolders,
      configLoaded, settingsEpoch]);

  // Clear a stale validation error the instant an input changes and enter a pending state; the
  // debounced re-validate above then refreshes it. Validation is resolved by the backend from
  // the PERSISTED config (by index, not the request), so without this the error from a PREVIOUS
  // source / format / subfolder lingers on screen through the persist + re-validate window.
  useEffect(() => {
    if (!settingsReadyRef.current || useImages !== true) return;
    setValidating(true);
    clearCalibrationFrameCache();
    setValidation(v => (v ? { ...v, valid: false, error: undefined } : v));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcePathIdx, imageFormat, imageType, zeroBasedIndexing, calibrationSources, useCameraSubfolders,
      cameraSubfolders]);

  // Image-driven interactions cannot survive the viewer unmounting.
  useEffect(() => {
    if (useImages !== true) {
      setPickMode("none");
      setMeasureP1(null);
      setMeasureP2(null);
      gc.setSelectionMode("none");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useImages]);

  // Image dimensions for overlay geometry: validation reports [W, H].
  const dims: { w: number; h: number } | null =
    validation?.valid && Array.isArray(validation.image_size)
      ? { w: Number(validation.image_size[0]), h: Number(validation.image_size[1]) }
      : null;


  // --- Restore saved model on camera/source change (or in-place path edit) ------
  // Declared before the restore, so the reset never lands after a restored origin.
  useEffect(() => { resetOrigin(); }, [sourcePathIdx, camera, resetOrigin]);
  const restoredFor = useRef<string>("");
  useEffect(() => {
    const key = `${sourcePathIdx}:${camera}`;
    if (restoredFor.current === key) return;
    restoredFor.current = key;
    (async () => {
      // The previous camera or source's error does not describe this one.
      c2.setError(null);
      const m = await c2.loadModel(locator());
      // A model that is there but refused (made by an older PIVTOOLs, unreadable) answers its
      // reason: shown, never read as "no model yet".
      if (m && typeof m.error === "string") {
        setResult(null);
        c2.setError(`The saved model cannot be used: ${m.error}`);
        return;
      }
      if (m?.exists && m.model_type === "scale_factor" && Array.isArray(m.origin_px)) {
        // Whether the origin was picked on a calibration image, and on which frame: a model
        // made without images has no frame and its origin is not drawn on one.
        let imageFrame: { imageUsed: boolean; frame: number | null };
        try {
          imageFrame = scaleFactorImageFrame(m);
        } catch (e) {
          setResult(null);
          c2.setError(`The saved model cannot be used: ${errorMessage(e)}`);
          return;
        }
        setResult(m);
        setOriginPx([Number(m.origin_px[0]), Number(m.origin_px[1])]);
        // Restore the frame the origin was picked on, so the overlay lands on the
        // same image rather than always frame 1.
        if (imageFrame.frame != null) setFrameIdx(imageFrame.frame);
        setOriginOnImage(imageFrame.imageUsed);
        // The axes, px/mm and dt are the settings file's (methods.scale_factor.x_dir / y_dir /
        // px_per_mm, rig.dt), never the model's: the backend seeds that file from the newest
        // records when the source has none. The result card shows what the model holds.
        if (Array.isArray(m.origin_mm)) {
          setOriginMmX(String(m.origin_mm[0]));
          setOriginMmY(String(m.origin_mm[1]));
        }
      } else {
        setResult(null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcePathIdx, camera, sourceReloadTick]);

  // --- Applied suggestion: land pending saves, write, then rehydrate -------------
  // Cameras named by this calibration recording's own labels (none without labels).
  const scaleFactorIds = useMemo(
    () => (validation ? calibrationIdentities([validation]) : { identities: NO_IDENTITIES }),
    [validation],
  );

  const diagnosis = useMemo((): DiagnosisEntry[] => {
    if (!validation) return [];
    const { found, suggestions, streams, warnings } = validation;
    return [{ label: `Camera ${camera}`, found, suggestions, streams, warnings }];
  }, [validation, camera]);

  // Flush rather than drop the pending save: cancel the timer, wait for a save already in flight,
  // then run one now. `applyingRef` then blocks every later save until the apply settles, so a
  // timer re-armed by the flush's own state changes or by typing cannot write the old form over
  // the apply. The guard is not closed here, since a failed apply that wrote nothing never
  // reloads to re-open it.
  const flushPersist = useCallback(async () => {
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    await runPersist();
  }, [runPersist]);
  const beforeWrite = useCallback(async () => {
    await flushPersist();
    applyingRef.current = true;
  }, [flushPersist]);

  /**
   * POST once the files hold the form: the generate and the apply read the source from
   * config.yaml and the rest from the settings file, never from the request alone. A pending
   * save lands first (one already landed is not repeated); when the last save did not write the
   * whole form the request is not sent and `SETTINGS_NOT_SAVED` says why.
   */
  const postSettled = useCallback<typeof postJson>(async (input, body, init) => {
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
      await runPersist();
    } else {
      await persistInFlightRef.current;
    }
    if (!formSavedRef.current) throw new Error(SETTINGS_NOT_SAVED);
    return postJson(input, body, init);
  }, [runPersist]);

  // Retry of a refused settings.yaml (the panel above the tabs): land a pending save, then read
  // the source's settings and model again in place (the settings read re-validates).
  const retrySettings = useCallback(() => {
    void retrySource(flushPersist, async () => {
      restoredFor.current = "";
      setSourceReloadTick(n => n + 1);
    });
  }, [flushPersist]);
  useShowSettingsRefusal(sourcePathIdx, retrySettings);

  // `sources` is always the list the server holds (as for the board tabs' reload).
  const reload = useCallback(async (sources: string[]) => {
    savedSourcesRef.current = sources;
    setCalibrationSources(sources);
    loadedSourcePathRef.current = sources[sourcePathIdx] ?? '';
    setResult(null);
    restoredFor.current = "";
    setSourceReloadTick(n => n + 1);
  }, [sourcePathIdx]);

  const applySuggestion = useCallback(async (apply: SuggestionApply) => {
    try {
      await applyCalibrationSuggestion(apply, {
        sourcePathIdx, calibrationSources, refetchConfig, beforeWrite, reload, noteSettingsAnswer,
      });
    } finally {
      applyingRef.current = false;
      setPersistTick(n => n + 1);
    }
  }, [sourcePathIdx, calibrationSources, refetchConfig, beforeWrite, reload, noteSettingsAnswer]);

  // --- Silent fill of a committed source path (`commitCalibrationPath`) -----------
  // Image-less mode picks a folder for the model only, so there is nothing to detect. The
  // lines and the commit chain are held above the tabs, so a fill that ends after a tab
  // switch still shows its line on return.
  const fillLines = useCalibrationFill();

  const commitSourcePath = useCallback(async (kind: CommitKind, raw: string, detectPath: string) => {
    const path = sanitizePath(raw);
    setSourcePath(path);
    // A source the settings say is image-less has nothing to detect. A path committed before its
    // settings load (the first path of a source) is filled, as a source of images.
    if (useImages === false) return;
    // An unloaded list must never be saved over the server's.
    const serverSources = (): string[] => {
      if (savedSourcesRef.current === null) throw new Error('the calibration sources did not load; reload the page');
      return savedSourcesRef.current;
    };
    await commitCalibrationPath(fillLines, kind, path, detectPath, sourcePathIdx, {
      savedPath: (i) => savedSourcesRef.current?.[i],
      serverSources,
      hold: beforeWrite,
      release: () => {
        applyingRef.current = false;
        setPersistTick(n => n + 1);
      },
      saveSources: async (sources) => {
        await postJson("/backend/update_config", { calibration: { calibration_sources: sources } });
        await reload(sources);
      },
      applyTarget: { refetchConfig, beforeWrite, reload, noteSettingsAnswer },
    });
  }, [sourcePathIdx, setSourcePath, useImages, beforeWrite, reload, refetchConfig, fillLines, noteSettingsAnswer]);

  const pickSourcePath = useCallback((path: string, detectPath: string) => {
    void commitSourcePath('pick', path, detectPath);
  }, [commitSourcePath]);
  const leaveSourcePath = useCallback((path: string) => { void commitSourcePath('blur', path, path); }, [commitSourcePath]);
  const applyDetectedCameras = useCallback(async (apply: SuggestionApply) => {
    await applySuggestion(apply);
    fillLines.camerasApplied(sourcePathIdx);
  }, [applySuggestion, fillLines, sourcePathIdx]);

  // --- Click routing ------------------------------------------------------------
  // Receives the camera/frame the viewer attributed the click to (it may be driven to
  // the GC target while a GC pick is active).
  const onImageClick = useCallback((x: number, y: number, cam?: number, frame?: number) => {
    if (gcIsSelecting) {
      handleGlobalCoordPointSelect(gc, x, y, cam ?? viewCamera, frame ?? viewFrame);
      return;
    }
    if (pickMode === "origin") {
      setOriginPx([x, y]);
      setOriginOnImage(true);
      setPickMode("none");
    } else if (pickMode === "measure") {
      if (!measureP1 || (measureP1 && measureP2)) {
        setMeasureP1([x, y]); setMeasureP2(null);
      } else {
        setMeasureP2([x, y]);
      }
    }
  }, [gc, gcIsSelecting, viewCamera, viewFrame, pickMode, measureP1, measureP2]);

  const measureDistPx =
    measureP1 && measureP2
      ? Math.hypot(measureP2[0] - measureP1[0], measureP2[1] - measureP1[1])
      : null;

  // The measured length (mm) as typed: read on every keystroke for the live px/mm preview;
  // text that does not read shows its error and the button stays off.
  const measuredMmRead = parseNumberField(measureMm, ANY_NUMBER_OR_AUTO);
  const measuredMm = measuredMmRead.ok ? measuredMmRead.value : null;
  // The scale the measurement gives, or null while it gives none (no length, or not finite).
  const measuredScale = measureDistPx && measuredMm !== null && measuredMm > 0 && Number.isFinite(measureDistPx / measuredMm)
    ? measureDistPx / measuredMm : null;
  const applyMeasuredScale = useCallback(() => {
    if (measuredScale !== null) {
      setPxPerMm(String(measuredScale));
      setPickMode("none");
    }
  }, [measuredScale]);

  // --- Axis preview markers + lines ---------------------------------------------
  const markerPoints: MarkerPoint[] = [];
  const overlayLines: OverlayLine[] = [];
  if (gcIsSelecting) {
    markerPoints.push(...getGlobalCoordMarkers(gc, viewCamera, viewFrame));
  } else {
    if (originPx && axes && originOnImage) {
      markerPoints.push({ x: originPx[0], y: originPx[1], color: "#facc15", label: "Origin" });
      const L = dims ? 0.12 * Math.max(dims.w, dims.h) : 80;
      // Pixel-space direction of each world axis (mirrors ScaleFactorModel).
      const xd = IMAGE_DIRECTION_PX[axes.x_dir];
      const yd = IMAGE_DIRECTION_PX[axes.y_dir];
      const xt: [number, number] = [originPx[0] + xd[0] * L, originPx[1] + xd[1] * L];
      const yt: [number, number] = [originPx[0] + yd[0] * L, originPx[1] + yd[1] * L];
      overlayLines.push({ x1: originPx[0], y1: originPx[1], x2: xt[0], y2: xt[1], color: "#ef4444" });
      overlayLines.push({ x1: originPx[0], y1: originPx[1], x2: yt[0], y2: yt[1], color: "#38bdf8" });
      markerPoints.push({ x: xt[0], y: xt[1], color: "#ef4444", label: "+X" });
      markerPoints.push({ x: yt[0], y: yt[1], color: "#38bdf8", label: "+Y" });
    }
    if (measureP1) markerPoints.push({ x: measureP1[0], y: measureP1[1], color: "#22c55e", label: "A" });
    if (measureP2) markerPoints.push({ x: measureP2[0], y: measureP2[1], color: "#22c55e", label: "B" });
    if (measureP1 && measureP2) {
      overlayLines.push({
        x1: measureP1[0], y1: measureP1[1], x2: measureP2[0], y2: measureP2[1], color: "#22c55e",
      });
    }
  }

  // --- Generate -----------------------------------------------------------------
  const sourcePathSet = Boolean((calibrationSources[sourcePathIdx] ?? '').trim());
  const generate = useCallback(async () => {
    if (useImages === null || axes === null) {
      c2.setError("The calibration settings have not loaded: set the calibration folder, or retry the settings above.");
      return;
    }
    if (!sourcePathSet) {
      c2.setError(useImages
        ? "Set the calibration images location first."
        : "Set the calibration folder first — the model is saved there.");
      return;
    }
    if (!originPx) {
      c2.setError(useImages
        ? "Pick the origin on the image first."
        : "Enter the origin pixel coordinates first.");
      return;
    }
    if (!originMm.ok) {
      setOriginMmErrors(originMm.errors);
      c2.setError("Correct the origin (mm) marked in red first.");
      return;
    }
    // px/mm and dt have no defaults — an unset field is an error, never a 1.0.
    const px = numOrNull(pxPerMm);
    const dtVal = numOrNull(dt);
    if (px === null || px <= 0) {
      c2.setError("Set the scale (px/mm) first.");
      return;
    }
    if (dtVal === null || dtVal <= 0) {
      c2.setError("Set Δt (seconds) first — it is stamped into the model.");
      return;
    }
    const answer = await c2.generateScaleFactor({
      ...locator(),
      px_per_mm: px,
      dt: dtVal,
      origin_px: originPx,
      origin_mm: originMm.value,
      x_dir: axes.x_dir, y_dir: axes.y_dir,
      frame_idx: frameIdx, image_format: imageFormat, image_type: imageType,
      use_image: useImages,
    }, postSettled);
    if (answer) {
      setResult(answer.model);
      setGenerated(answer);
    }
  }, [sourcePathSet, originPx, originMm, pxPerMm, dt, axes, frameIdx,
      imageFormat, imageType, useImages, locator, postSettled]);

  // --- Apply (model-agnostic mono apply job) ------------------------------------
  // Jobs live in CalibrationJobContext so they keep polling across tab switches; one slot per
  // target dataset selection, so different datasets can run side by side.
  const jobs = useCalibrationJobs();
  const basePaths: string[] = config.paths.base_paths;
  const calibrationSource = calibrationSources[sourcePathIdx] ?? "";
  const applyFamily: CalibrationJobFamily = useMemo(
    () => ({ method: SCALE_FACTOR_METHOD, sourcePathIdx, calibrationSource }), [sourcePathIdx, calibrationSource]);
  const applyJobs = jobs.jobsFor(applyFamily);
  const applyRunning = applyJobs.some(j => isApplyJobActive(j.status));
  const runApply = useCallback(async (datasets: number[]) => {
    // The apply buttons wait for the settings; a press before them is a bug, not a choice.
    if (vectorTypeName === null) throw new Error("the PIV type has not loaded from the calibration settings");
    const dtVal = numOrNull(dt);
    const sorted = [...datasets].sort((a, b) => a - b);
    await jobs.startApply({ ...applyFamily, datasets: sorted }, {
      method: SCALE_FACTOR_METHOD, source_path_idx: sourcePathIdx,
      type_name: vectorTypeName,
      // Empty dt is omitted: apply falls back to the model-stamped dt.
      ...(dtVal !== null ? { dt: dtVal } : {}),
      // Always explicit, so the request states which datasets it applies to.
      active_paths: sorted,
    }, postSettled);
  }, [jobs, applyFamily, dt, vectorTypeName, sourcePathIdx, postSettled]);

  // --- Set as active ------------------------------------------------------------

  const clickActive = pickMode !== "none" || gcIsSelecting;
  /** The loaded settings say this source has no images (false while they have not loaded). */
  const imageLess = useImages === false;
  const handleFrameChange = useCallback((idx: number) => setFrameIdx(idx), []);

  return (
    <CameraIdentityProvider identities={scaleFactorIds.identities}>
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Scale Factor Calibration (Planar)</CardTitle>
          <CardDescription>
            Pick a world origin and axes on the image, then set scale (px/mm) and Δt.
            World mm = (pixel − origin) / px_per_mm; velocity = displacement / px_per_mm / Δt.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Use-images toggle: off = image-less mode, model is edited numerically */}
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Switch id="sf-use-images" checked={useImages === true} disabled={useImages === null}
                onCheckedChange={setUseImages} />
              <Label htmlFor="sf-use-images" className="text-sm">Use calibration images</Label>
            </div>
            <p className="text-xs text-muted-foreground ml-10">
              {useImages === null
                ? "Stored in the calibration source's settings: it loads once the calibration folder is set."
                : useImages
                  ? "Pick the origin and measure scale on calibration images."
                  : "No images required. Type the origin, scale and Δt."}
            </p>
          </div>

          {sourcesLoadError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Calibration sources did not load</AlertTitle>
              <AlertDescription>
                {sourcesLoadError} — nothing on this tab can load or save. Reload the page once the backend is reachable.
              </AlertDescription>
            </Alert>
          )}
          {saveError && <p className="text-xs text-red-600">{saveError}</p>}
          {settingsLoadError && (
            <div role="alert" className="text-sm text-red-700 flex items-center gap-1">
              <AlertTriangle className="h-4 w-4 shrink-0" />{settingsLoadError}
            </div>
          )}

          {/* Section 1: Calibration Source Path (primary input). Shown in both modes:
              the model is saved under this folder, images or not. Until the source's settings
              load, the box takes a source of images (the picker's own mode), so the first path
              of a source can be picked and filled; only a source the settings say is image-less
              narrows it to a folder. */}
          <div className="space-y-2">
            <Label className="text-sm font-medium">
              {imageLess ? "Calibration Folder" : "Calibration Images Location"}
            </Label>
            <PathPicker
              value={calibrationSources[sourcePathIdx] || ""}
              onChange={setSourcePath}
              onPick={pickSourcePath}
              onBlurPath={leaveSourcePath}
              mode={imageLess ? "folder" : "source"}
              placeholder={imageLess ? "/path/to/calibration/folder" : "/path/to/calibration/images"}
              aria-label={imageLess ? "Calibration folder" : "Calibration images location"}
              dialogTitle={imageLess ? "Choose the calibration folder" : "Choose the calibration images"}
            />
            <CalibrationSourceLine
              line={imageLess ? null : fillLines.view(sourcePathIdx, calibrationSources[sourcePathIdx] ?? "")}
              onPickRecording={pickSourcePath}
              onApplyCameras={applyDetectedCameras}
            />
            <p className="text-xs text-muted-foreground">
              {imageLess
                ? "The model is saved in this folder. No images are required."
                : "Full path to directory containing calibration images. Camera subfolders (if enabled) are relative to this path. The model is saved in this folder."}
            </p>
          </div>

          {/* Section 2: Base path + camera */}
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <Label className="text-sm font-medium">Base Path</Label>
              <Select value={String(sourcePathIdx)} onValueChange={v => setSourcePathIdx(Number(v))}>
                <SelectTrigger><SelectValue placeholder="Pick base path" /></SelectTrigger>
                <SelectContent>
                  {sourcePaths.map((p, i) => (
                    <SelectItem key={i} value={String(i)}>{p}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">Picks which calibration source this tab edits, one per PIV source path (Settings → Directories). Models are saved in the calibration source folder.</p>
            </div>
            <div>
              <Label className="text-sm font-medium">Camera</Label>
              <Select value={String(camera)} onValueChange={v => setCamera(Number(v))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {cameraOptions.map(c => (
                    <CameraSelectItem key={c} camera={c} />
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">Scale-factor models are generated per camera.</p>
            </div>
          </div>

          {/* Section 3: Image configuration (shown once the settings say the source has images) */}
          {useImages === true && (<>
          <div className="grid md:grid-cols-2 gap-4">
            <div>
              <Label className="text-sm font-medium">Image Type</Label>
              <Select value={imageType} onValueChange={setImageType}>
                <SelectTrigger><SelectValue placeholder="Choose the image type" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard (TIFF/PNG/JPG)</SelectItem>
                  <SelectItem value="cine">Phantom CINE</SelectItem>
                  <SelectItem value="lavision_set">LaVision recording (.set + .ims folder)</SelectItem>
                  <SelectItem value="lavision_im7">LaVision images (.im7)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-sm font-medium">Image Format</Label>
              <Input value={imageFormat} onChange={e => setImageFormat(e.target.value)}
                     placeholder="calib%05d.tif" />
            </div>
          </div>

          <FirstFrameNumber imageType={imageType}
            zeroBased={loaded(zeroBasedIndexing, "image.zero_based_indexing")} onChange={setZeroBasedIndexing} />

          <Im7SubfolderToggle
            id="sf-use-camera-subfolders"
            imageType={imageType}
            cameraCount={config?.paths?.camera_count}
            checked={loaded(useCameraSubfolders, "image.use_camera_subfolders")}
            onCheckedChange={setUseCameraSubfolders}
          />

          {/* Camera subfolder names — only when using camera subfolders */}
          {usesCameraFolders(imageType, config?.paths?.camera_count, loaded(useCameraSubfolders, "image.use_camera_subfolders"))
            && cameraOptions.length > 1 && (
            <CameraSubfolderInputs
              cameras={cameraOptions}
              cameraSubfolders={cameraSubfolders}
              setSubfolderFor={setSubfolderFor}
              sourcePath={calibrationSources[sourcePathIdx] || ""}
            />
          )}

          {/* Source validation + diagnosis with one-click fixes */}
          {validation && (
            <ValidationAlert
              validation={{
                valid: validation.valid,
                checked: !validating,
                error: validation.error || null,
              }}
              pendingLabel="Validating…"
              customSuccessMessage={
                validation.valid
                  ? `Found ${validation.found_count} calibration images`
                  : undefined
              }
            />
          )}

          <SourceDiagnosis entries={diagnosis} onApply={applySuggestion} busy={validating} />
          {scaleFactorIds.error && <p className="text-xs text-red-600">{scaleFactorIds.error}</p>}

          {/* Image viewer with origin/measure picking (shared component — same as other tabs).
              Gated on a valid source (Dotboard pattern) whose settings have loaded, so a 404 never
              reaches the canvas overlay. */}
          {validation?.valid && hydratedIdx === sourcePathIdx && (
          <CalibrationImageViewer
            backendUrl="/backend"
            sourcePathIdx={sourcePathIdx}
            camera={viewCamera}
            numImages={typeof validation?.found_count === "number" ? validation.found_count : 1}
            refreshKey={viewerRefreshKey}
            onFrameChange={handleFrameChange}
            externalFrame={viewFrame}
            externalCamera={gcIsSelecting && gcViewerTarget ? gcViewerTarget.camera : undefined}
            pointSelectMode={clickActive}
            onPointSelect={onImageClick}
            selectedMarkers={markerPoints}
            externalOverlayLines={overlayLines.length ? overlayLines : undefined}
            settingsBarExtras={
              <div className="flex items-center gap-2 flex-wrap">
                <Button variant={pickMode === "origin" ? "default" : "outline"} size="sm"
                        onClick={() => { setPickMode(pickMode === "origin" ? "none" : "origin"); gc.setSelectionMode("none"); }}>
                  <Crosshair className="h-4 w-4 mr-1" />
                  {pickMode === "origin" ? "Click the origin…" : "Pick Origin"}
                </Button>
                <Button variant={pickMode === "measure" ? "default" : "outline"} size="sm"
                        onClick={() => {
                          const next = pickMode === "measure" ? "none" : "measure";
                          setPickMode(next);
                          if (next === "measure") { setMeasureP1(null); setMeasureP2(null); }
                        }}>
                  <Ruler className="h-4 w-4 mr-1" />
                  {pickMode === "measure" ? "Click two points…" : "Measure Scale"}
                </Button>
                {originPx && (
                  <span className="text-xs text-muted-foreground">
                    origin = ({originPx[0].toFixed(1)}, {originPx[1].toFixed(1)}) px
                    {originMm.ok && (originMm.value[0] !== 0 || originMm.value[1] !== 0)
                      ? ` = (${originMm.value[0]}, ${originMm.value[1]}) mm`
                      : ""}
                  </span>
                )}
                {cameraOptions.length > 1 && (
                  <GCInlineControls gc={gc} currentCamera={viewCamera}
                                    cameraOptions={cameraOptions} onCameraChange={setCamera}
                                    method={SCALE_FACTOR_METHOD} sourcePathIdx={sourcePathIdx} />
                )}
              </div>
            }
          />
          )}

          {measureDistPx && pickMode === "measure" && (
            <div className="flex items-center gap-2 text-sm bg-muted/40 p-2 rounded">
              <span>{measureDistPx.toFixed(1)} px =</span>
              <Input className={cn("w-24", !measuredMmRead.ok && "border-red-500")} placeholder="mm" value={measureMm}
                     aria-invalid={!measuredMmRead.ok}
                     onChange={e => setMeasureMm(e.target.value)} />
              <span>mm</span>
              <Button size="sm" variant="outline" onClick={applyMeasuredScale}
                      disabled={measuredScale === null}>
                Use as px/mm ({measuredScale !== null ? measuredScale.toFixed(3) : "—"})
              </Button>
              {!measuredMmRead.ok && <FieldError error={measuredMmRead.error} />}
            </div>
          )}
          </>)}

          {/* Origin + scale + axes */}
          <div className="border-t pt-4 grid md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <Label className="text-sm font-medium">Origin X (px)</Label>
              <Input type="text" inputMode="numeric" value={originXInput}
                     placeholder="click or type"
                     onChange={e => setOriginXInput(e.target.value)}
                     onBlur={commitOrigin} />
              <p className="text-xs text-muted-foreground mt-1">Pixel column of world origin</p>
            </div>
            <div>
              <Label className="text-sm font-medium">Origin Y (px)</Label>
              <Input type="text" inputMode="numeric" value={originYInput}
                     placeholder="click or type"
                     onChange={e => setOriginYInput(e.target.value)}
                     onBlur={commitOrigin} />
              <p className="text-xs text-muted-foreground mt-1">Pixel row of world origin</p>
            </div>
            <div>
              <Label className="text-sm font-medium">Origin X (mm)</Label>
              <Input type="text" inputMode="decimal" value={originMmX}
                     aria-invalid={originMmErrors.x !== undefined}
                     className={cn(originMmErrors.x && "border-red-500")}
                     onChange={e => { setOriginMmX(e.target.value); setOriginMmErrors((prev) => ({ ...prev, x: undefined })); }}
                     onBlur={checkOriginMm} />
              <FieldError error={originMmErrors.x} />
              <p className="text-xs text-muted-foreground mt-1">World X of the origin pixel</p>
            </div>
            <div>
              <Label className="text-sm font-medium">Origin Y (mm)</Label>
              <Input type="text" inputMode="decimal" value={originMmY}
                     aria-invalid={originMmErrors.y !== undefined}
                     className={cn(originMmErrors.y && "border-red-500")}
                     onChange={e => { setOriginMmY(e.target.value); setOriginMmErrors((prev) => ({ ...prev, y: undefined })); }}
                     onBlur={checkOriginMm} />
              <FieldError error={originMmErrors.y} />
              <p className="text-xs text-muted-foreground mt-1">World Y of the origin pixel</p>
            </div>
            <div>
              <Label className="text-sm font-medium">Scale (px/mm)</Label>
              <NumberField value={numOrNull(pxPerMm)} rule={ANY_NUMBER_OR_AUTO}
                           onCommit={(v) => { setPxPerMm(numberFieldText(v)); return true; }} />
              <p className="text-xs text-muted-foreground mt-1">Pixels per millimetre</p>
            </div>
            <div>
              <Label className="text-sm font-medium">Δt (seconds)</Label>
              <NumberField value={numOrNull(dt)} rule={ANY_NUMBER_OR_AUTO}
                           onCommit={(v) => { setDt(numberFieldText(v)); return true; }} />
              <p className="text-xs text-muted-foreground mt-1">Time between frames</p>
            </div>
            <div className="col-span-2">
              <Label htmlFor="sf-axes" className="text-sm font-medium">Axes</Label>
              {calibrationDefaults.error ? (
                <div role="alert" className="text-sm text-red-700 flex items-center gap-2 flex-wrap">
                  {calibrationDefaults.error}
                  <Button size="sm" variant="outline" onClick={calibrationDefaults.retry}>Retry</Button>
                </div>
              ) : (
                <Select
                  value={axes ? axisPairKey(axes) : undefined}
                  disabled={axes === null || calibrationDefaults.defaults === null}
                  onValueChange={(v) => {
                    const pair = calibrationDefaults.defaults?.scale_factor_axis_pairs.find((a) => axisPairKey(a) === v);
                    if (pair) setAxes(pair);
                    else c2.setError(`The axes were not changed: ${v} is not a pair the backend lists.`);
                  }}
                >
                  <SelectTrigger id="sf-axes"><SelectValue placeholder="loading" /></SelectTrigger>
                  <SelectContent>
                    {(calibrationDefaults.defaults?.scale_factor_axis_pairs ?? []).map((a) => (
                      <SelectItem key={axisPairKey(a)} value={axisPairKey(a)}>+X {a.x_dir}, +Y {a.y_dir}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                The image directions of world +X and +Y, saved in the calibration settings. Only the right-handed pairs are offered, so +Z = +X × +Y points toward the camera.
              </p>
            </div>
          </div>

          {c2.error && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>Error</AlertTitle>
              <AlertDescription>{c2.error}</AlertDescription>
            </Alert>
          )}

          {/* Actions */}
          <div className="border-t pt-4 flex gap-2 items-center flex-wrap">
            <Button onClick={generate} disabled={c2.busy || !originPx || !sourcePathSet || useImages === null}
                    className="bg-blue-600 hover:bg-blue-700 text-white"
                    title={!sourcePathSet
                      ? (imageLess ? "Set the calibration folder first" : "Set the calibration images location first")
                      : useImages === null
                        ? "Wait for the calibration settings to load"
                        : !originPx
                          ? (useImages ? "Pick the origin first" : "Enter the origin pixel coordinates first")
                          : undefined}>
              {c2.busy ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" />Generating…</> : "Generate Model"}
            </Button>

            {/* Calibrate Vectors: PIV type + target datasets (same control as the other tabs). The
                type is the settings file's, so both wait for it to load. */}
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-medium">Calibrate vectors:</span>
              {vectorTypeName !== null && (
                <Select value={vectorTypeName} onValueChange={handleVectorTypeChange}
                        disabled={applyRunning}>
                  <SelectTrigger className="w-[130px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="instantaneous">Instantaneous</SelectItem>
                    <SelectItem value="ensemble">Ensemble</SelectItem>
                  </SelectContent>
                </Select>
              )}
              <ApplyDatasetButtons
                basePaths={basePaths}
                defaultIdx={defaultDatasetIdx(config)}
                jobs={applyJobs}
                onApply={runApply}
                disabled={!result || vectorTypeName === null}
                title={!result
                  ? "Generate the model first"
                  : vectorTypeName === null ? "Wait for the calibration settings to load" : "Calibrate vectors"}
                buttonClassName="bg-green-600 hover:bg-green-700 text-white"
                cameraCount={cameraOptions.length}
              />
            </div>

            <SetActiveButton method="scale_factor" config={config} updateConfig={updateConfig} />
          </div>

          {/* Apply progress / results (shared with every other calibration tab) */}
          <ApplyJobsStatus jobs={applyJobs} basePaths={basePaths} title="Vector calibration"
            onCancel={job => void jobs.cancelApply(job)} />

          <GlobalFrameSummary
            gc={gc} cameraOptions={cameraOptions} method={SCALE_FACTOR_METHOD} sourcePathIdx={sourcePathIdx} />
        </CardContent>
      </Card>

      {/* Results */}
      {result && result.model_type === "scale_factor" && (
        <Card>
          <CardHeader>
            <CardTitle>Scale-Factor Model — Camera {result.camera ?? camera}</CardTitle>
            <CardDescription className="font-mono text-xs break-all">{result.model_path}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex">
              <PxPerMmTile label={<CameraName camera={result.camera ?? camera} />} value={`${result.px_per_mm?.toFixed(4)} px/mm`} note={null} />
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-sm">
              <div><span className="text-muted-foreground">Origin (px):</span>
                <span className="ml-2 font-medium">({result.origin_px?.[0]?.toFixed(1)}, {result.origin_px?.[1]?.toFixed(1)})</span></div>
              <div><span className="text-muted-foreground">Origin (mm):</span>
                <span className="ml-2 font-medium">({result.origin_mm?.[0] ?? 0}, {result.origin_mm?.[1] ?? 0})</span></div>
              <div><span className="text-muted-foreground">Δt:</span>
                {result.dt == null
                  ? <span className="ml-2 font-medium text-amber-600">dt missing — regenerate</span>
                  : <span className="ml-2 font-medium">{result.dt} s</span>}</div>
              <div><span className="text-muted-foreground">Axes:</span>
                <span className="ml-2 font-medium">+X {result.x_dir}, +Y {result.y_dir}</span></div>
            </div>
            {generated !== null && generated.model === result && <FiguresUnwrittenLines unwritten={generated.figuresUnwritten} />}
            <CalibrationFigureGallery query={locator()} trigger={result} />
          </CardContent>
        </Card>
      )}
    </div>
    </CameraIdentityProvider>
  );
};
