import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backendError, errorMessage, fetchJson, postJson, saveErrorText } from '@/lib/api';
import { fetchCalibrationSources } from '@/lib/configBody';
import { retrySource, settingsFilePointer } from '@/lib/settingsFileRefusal';
import { useCalibrationFailure, useNoteSettingsAnswer, useShowSettingsRefusal } from '@/contexts/SettingsRefusalContext';
import { isApplyJobActive } from '@/lib/applyJob';
import { DiagnosisEntry, SuggestionApply, parseDiagnosis } from '@/lib/sourceDiagnosis';
import { CommitKind } from '@/lib/sourceFill';
import { sanitizePath, withSourceAt } from '@/lib/sourcePath';
import { NO_IDENTITIES } from '@/lib/cameraIdentity';
import { CalibrationFamilyJob, CalibrationJobFamily, useCalibrationJobs } from '@/contexts/CalibrationJobContext';
import {
  calibrationViewerRefreshKey,
  clearCalibrationFrameCache,
  warmCalibrationFrameCache,
} from '@/hooks/useCalibrationImageViewer';
import { useCalibrationFill } from '@/contexts/SourceFillContext';
import { applyCalibrationSuggestion } from '@/lib/calibrationApply';
import { commitCalibrationPath } from './commitCalibrationPath';
import { useDebouncedTask } from './useDebouncedTask';
import { clearSaveError, toastSaveError } from '@/lib/saveErrorToast';
import { useRequestSeq } from './useRequestSeq';
import { createSupersedingSeq } from '@/lib/supersedingSeq';
import { type FiguresUnwritten, readFiguresUnwritten } from '@/lib/figuresUnwritten';
import { type ViewOverlay, readViewOverlay } from '@/lib/boardOverlay';
import { parseJobStart } from '@/lib/applyJob';
import { JOB_STARTING, type JobStatus, pollJob, readDetectViewsStart } from '@/lib/detectJob';
import { depthsFor, readDepths } from '@/lib/boardDepths';
import { type BoardBlock, boardBackend, boardGeometryDiff, readBoardBlock } from '@/lib/calibrationBoard';
import {
  type Pixel, type StoredClicks, type ViewState, type WorldFramePayload, readClicksIgnored,
  readPixelOrNull, readReasonText, readViewStatus, readWorldFrame,
} from '@/lib/calibrationClicks';
import {
  type JointInputs, type JointModel, type JointResolve, isJointRig, jointOverlay, readJointModel, readJointResolve,
} from '@/lib/jointCalibration';
import {
  RefusedField, putBack, putBackChoice, putBackNumber, putBackNumberText, putBackRefusedSave, putBackThroughLoader,
  restoreFields, storedFlag, storedText, storedTextList,
} from './refusedSave';
import {
  CalibrationValidation,
  CameraValidationResult,
  DetectionsByCamera,
  ModelData,
  SidecarSettings,
  DISTORTION_MODELS,
  DistortionModel,
  INTERPOLATORS,
  Interpolator,
  PIV_TYPES,
  PivType,
  ViewCount,
  autoViewCountText,
  calibrationIdentities,
  emptyValidation,
  loadedChoice,
  loadedFlag,
  loadedNumberText,
  loadedRequired,
  loadedWhole,
  positiveIntOrNull,
  SETTINGS_NOT_SAVED,
  viewCountMismatch,
} from './shared';

/** Debounce for persisting form edits (sidecar and config pointer). */
const SAVE_DEBOUNCE_MS = 500;
/** Debounce for the stored-detections probe: it loadmats every stored point set. */
const RESTORE_DEBOUNCE_MS = 400;

export type CameraMode = 'mono' | 'pair';

/** The calibration method a tab's requests name: the Planar tab is mono, the Stereo tab a pair. */
export type CalibrationMethod = 'planar' | 'stereo';

/** The settings the unmount flush names in its failure toast (the tab's error line is gone by then). */
const SETTINGS_SETTING = 'Calibration settings';
const SOURCES_SETTING = 'Calibration sources';
/** The settings section a tab's own fields live under (`MethodAdapter.methods`). */
const METHODS_SECTION = 'methods';
/** The board block, which a save replaces whole. */
const BOARD_SECTION = 'board';

/**
 * What a tab contributes to the shared core: its own fields under `methods`. Callbacks are read
 * through a ref, so they may be fresh closures every render; `methods` is compared by value.
 */
export interface MethodAdapter {
  /**
   * Hydrate the tab's own state from a sidecar settings dict. Throws, before setting anything,
   * when a stored value is not what the schema holds (the load then fails and shows why).
   */
  readSettings: (s: SidecarSettings) => void;
  /** The `methods` blocks this tab persists (backend deep-merges them into the sidecar). */
  methods: Record<string, unknown>;
  /** Human names of form fields that differ from a model's stamped `geometry`. */
  geometryDiff: (geometry: Record<string, unknown>) => string[];
}

export interface CalibrationCoreOptions {
  adapter: MethodAdapter;
  mode: CameraMode;
  cameraOptions: number[];
  /** Re-read config.yaml into the page, so `cameraOptions` follows a camera-count write. */
  refetchConfig: () => Promise<void>;
}

/** One view's detection payload (`status`, `reason`, `n_points`) as a status-list row. */
function readViewState(payload: Record<string, unknown>, camera: number, frame: number, where: string): ViewState {
  const nPoints = payload.n_points;
  if (typeof nPoints !== 'number') throw new Error(`${where}: camera ${camera}, view ${frame} has no point count`);
  return {
    camera, frame,
    status: readViewStatus(payload.status, `${where}: camera ${camera}, view ${frame}`),
    reason: typeof payload.reason === 'string' ? payload.reason : '',
    nPoints,
  };
}

/**
 * One camera's views of a detect or restore reply (`by_camera[cam]`): each view's overlay (its dots,
 * the fiducials that labelled it, what labelled it; a view that is not ok has no dots, and still
 * says its state: refused or needs clicks), statuses, and `n_fit_views`, the views a generate from
 * these detections fits (the few-view k2 rule's count).
 */
function readCameraViews(byCamera: unknown, camera: number, where: string): {
  overlay: Record<number, ViewOverlay>;
  views: ViewState[];
  nFitViews: number;
} {
  const entry = (byCamera as Record<string, { frames?: Record<string, Record<string, unknown>>; n_fit_views?: unknown }> | null)
    ?.[String(camera)];
  const frames = entry?.frames;
  if (!frames) throw new Error(`${where}: the reply has no views for camera ${camera}`);
  const nFitViews = entry.n_fit_views;
  if (typeof nFitViews !== 'number' || !Number.isInteger(nFitViews)) {
    throw new Error(`${where}: camera ${camera}'s n_fit_views is ${JSON.stringify(nFitViews)}, not a count`);
  }
  const overlay: Record<number, ViewOverlay> = {};
  const views: ViewState[] = [];
  for (const [f, payload] of Object.entries(frames)) {
    const frame = Number(f);
    views.push(readViewState(payload, camera, frame, where));
    overlay[frame] = readViewOverlay(payload, `${where}: camera ${camera}, view ${frame}`);
  }
  views.sort((a, b) => a.frame - b.frame);
  return { overlay, views, nFitViews };
}

/**
 * The line a multi-camera resolve answers when its detections were not saved, null when they
 * were: what cannot use them, then the backend's clause, which says they were not saved and why.
 */
function jointNotSaved(resolve: JointResolve): string | null {
  return resolve.persistSkipped === null
    ? null
    : `Detected, but ties, placements, skips and Calibrate cannot use these detections: ${resolve.persistSkipped}`;
}

/** A reply's `detection_stamp`: the stamp of the stored detection set, or null when none is stored. */
function readDetectionStamp(value: unknown, where: string): string | null {
  if (value === null || typeof value === 'string') return value;
  throw new Error(`${where}: detection_stamp is ${JSON.stringify(value)}, not a stamp or null`);
}

/**
 * The board and method settings of a settings payload. The routes read these from the settings
 * file: which board detects, which model type a generate builds and the tab loads.
 */
function routeSettings(payload: string): string {
  const { board, methods } = JSON.parse(payload);
  return JSON.stringify([board, methods]);
}

/** A reply's resolved view count (`frame_total`, `frame_total_source`). */
function readFrameTotal(data: Record<string, unknown>, where: string): ViewCount {
  if (typeof data.frame_total !== 'number' || !Number.isInteger(data.frame_total)) {
    throw new Error(`${where}: frame_total is ${JSON.stringify(data.frame_total)}, not a view count`);
  }
  if (typeof data.frame_total_source !== 'string') {
    throw new Error(`${where}: frame_total_source is ${JSON.stringify(data.frame_total_source)}, not a source`);
  }
  return { n: data.frame_total, source: data.frame_total_source };
}

/**
 * The shared skeleton of the Planar (mono) and Stereo (pair) tabs. A mono tab is the one-camera
 * case of a pair tab, so state that is per camera (validation, detections) is keyed by camera
 * number. Every request names the tab's method (`planar` or `stereo`); the board is the
 * settings file's `board` block, which the core holds and saves whole.
 *
 * A mono tab on a rig of two or more cameras holds every rig camera, whatever the board
 * (`multiCamera`, the joint solve): validation, the overlay, the status list and the stored
 * clicks cover them all. Its detection (`joint/detect`) and restore (`joint/resolve_grid`) resolve
 * the whole rig (kept as `jointResolve`), its saved model is the joint one (`joint/model`, kept as
 * `jointModel`), and its only stored click record is the frame camera's datum clicks. The frame
 * camera is the rig's lowest-numbered camera (`cameras[0]`), not always camera 1; the settings'
 * `rig.camera` is kept as it is.
 *
 * The form holds no defaults: every field is blank (null) until the source's settings file
 * loads (`formReady`), and the file holds every field (the backend's schema refuses one that
 * does not), so hydration sets each one or fails naming it.
 *
 * Owns, for the selected calibration source:
 *   - hydration of the form from the per-source settings sidecar, and the debounced save
 *     back. The save writes only the sidecar and, when edited, `calibration_sources`; it never
 *     writes `calibration.active` (only the tab's "Set as Active" button does). Hydration
 *     itself never triggers a save, and a pending save is flushed — not dropped — on source
 *     switch and unmount;
 *   - validation of each camera, the viewer cache key and the frame-cache warmup;
 *   - the saved model (raw backend payload, mapped by the tab) and the stored detections;
 *   - the apply jobs (one per target dataset selection), through `CalibrationJobContext` so
 *     they survive tab switches.
 *
 * Every async read is guarded: a response that a newer request or a source/camera change has
 * superseded is dropped instead of painting another selection's data.
 *
 * n_views is optional: a blank field is persisted as null and sent as `frame_total: null`, so
 * the backend resolves it (settings, then frame-count auto-detect). `frameCount` is the count
 * the UI can show (entered value, else what validation found).
 */
export function useCalibrationCore({
  adapter, mode, cameraOptions, refetchConfig,
}: CalibrationCoreOptions) {
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;
  const method: CalibrationMethod = mode === 'mono' ? 'planar' : 'stereo';

  // ---------- Selection (null until the settings file loads) ----------
  const [sourcePathIdx, setSourcePathIdx] = useState(0);
  const [camera, setCamera] = useState<number | null>(null);
  const [cam1, setCam1] = useState<number | null>(null);
  const [cam2, setCam2] = useState<number | null>(null);
  const [activeCam, setActiveCam] = useState<number | null>(null);

  // ---------- Form (blank until hydrated from the sidecar) ----------
  // '' = unset in the file (image format and type may be unset until the user picks them).
  const [imageFormat, setImageFormat] = useState('');
  const [imageType, setImageType] = useState('');
  // '' = unset: the backend resolves the count (settings, then auto-detect).
  const [numImages, setNumImages] = useState('');
  // Sidecar image.zero_based_indexing: the first FILE is numbered 0 (frames stay 1-based).
  const [zeroBasedIndexing, setZeroBasedIndexing] = useState<boolean | null>(null);
  const [calibrationSources, setCalibrationSources] = useState<string[]>([]);
  const [useCameraSubfolders, setUseCameraSubfolders] = useState<boolean | null>(null);
  const [cameraSubfolders, setCameraSubfolders] = useState<string[]>([]);
  // image.depths_mm: the depth typed for each image of a moved board, null when it was not moved.
  const [depthsMm, setDepthsMm] = useState<number[] | null>(null);
  const [datumFrame, setDatumFrame] = useState<number | null>(null);
  const [interpolator, setInterpolator] = useState<Interpolator | null>(null);
  const [pivType, setPivType] = useState<PivType | null>(null);
  // The source's board block (null: none chosen yet), shared by the Planar and Stereo tabs.
  const [board, setBoard] = useState<BoardBlock | null>(null);
  // fit.fix_k2: pin the r^4 radial term of a pinhole fit of fewer than FEW_VIEW_LIMIT views.
  const [fixK2, setFixK2] = useState<boolean | null>(null);
  // fit.distortion_model: the lens terms a pinhole fits.
  const [distortionModel, setDistortionModel] = useState<DistortionModel | null>(null);
  // Model records a seeded (not yet saved) settings form could not read, one line each.
  const [skippedRecords, setSkippedRecords] = useState<string[]>([]);

  // ---------- The cameras the tab acts on ----------
  // A Planar tab on a multi-camera rig holds every rig camera (the joint solve, any board);
  // otherwise the mono camera, or the stereo pair.
  const cameraOptionsKey = cameraOptions.join(',');
  const multiCamera = mode === 'mono' && isJointRig(board, cameraOptions.length);
  const cameras = useMemo((): number[] => {
    if (multiCamera) return cameraOptionsKey.split(',').map(Number);
    if (mode === 'mono') return camera == null ? [] : [camera];
    return cam1 == null || cam2 == null ? [] : [cam1, cam2];
  }, [multiCamera, cameraOptionsKey, mode, camera, cam1, cam2]);
  const camerasKey = cameras.join(',');

  // ---------- Status ----------
  const [configLoaded, setConfigLoaded] = useState(false);
  // True while the form holds the selected source's settings: false before the first load and
  // after a load that failed, so the form (another source's values) is not shown or validated.
  const [formReady, setFormReady] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  // A refused settings.yaml goes to the panel above the tabs, until its source reads cleanly.
  const noteSettingsAnswer = useNoteSettingsAnswer();
  const calibrationFailure = useCalibrationFailure();
  const [validation, setValidation] = useState<CalibrationValidation | null>(null);
  const [validating, setValidating] = useState(false);
  const [viewerRefreshKey, setViewerRefreshKey] = useState('');
  const [modelData, setModelData] = useState<ModelData | null>(null);
  // The proof figures the last generate of this selection could not write (empty when it wrote
  // them all); null before a generate. Held apart from modelData, which the saved record replaces.
  const [figuresUnwritten, setFiguresUnwritten] = useState<FiguresUnwritten | null>(null);
  // The saved model's world frame (null without a model).
  const [loadedWorldFrame, setLoadedWorldFrame] = useState<WorldFramePayload | null>(null);
  // The click records stored in the model folder, by camera and view (kept after a model delete).
  const [storedClicks, setStoredClicks] = useState<StoredClicks>({});
  // The world X, Y (mm) typed for the origin of a datum without clicks (inputs.mat), or null.
  const [storedOriginMm, setStoredOriginMm] = useState<Pixel | null>(null);
  // Multi-camera: the stored joint inputs (the frame camera's datum clicks, the typed origin, pairings,
  // skips; null until read), and the saved joint model as the results card reads it (null without one).
  const [jointInputs, setJointInputs] = useState<JointInputs | null>(null);
  const [jointModel, setJointModel] = useState<JointModel | null>(null);
  // Multi-camera: why the stored joint inputs file could not be read (the model still shows), or null.
  const [jointInputsError, setJointInputsError] = useState<string | null>(null);
  // Multi-camera: the last resolve of the rig (every image, how it is labelled, its tie candidates); null until one is read.
  const [jointResolve, setJointResolve] = useState<JointResolve | null>(null);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [detections, setDetections] = useState<DetectionsByCamera>({});
  // Each detected view's status (ok, needs clicks, refused) with its reason, by camera then view.
  const [views, setViews] = useState<ViewState[]>([]);
  const [detectionsStale, setDetectionsStale] = useState<string | null>(null);
  // The stamp of the detection set the stored clicks belong to (detect_views, restore_detections,
  // generate_model and clicks/save answer it); null while none is stored. A click save echoes it.
  const [detectionStamp, setDetectionStamp] = useState<string | null>(null);
  // Per camera, the views a generate from the stored detections fits (`n_fit_views`); null until
  // a detect or restore reports them.
  const [fitViewCounts, setFitViewCounts] = useState<Record<number, number> | null>(null);
  // Why the stored detections are not the ones the clicks were made on, so a detect is the remedy
  // (a click save answered `stale`); null otherwise.
  const [redetect, setRedetect] = useState<string | null>(null);
  // Why the last detection did not use the stored clicks (`clicks_ignored`), or null.
  const [clicksIgnored, setClicksIgnored] = useState<string | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  // The running Detect's last status (views detected of how many); null when none runs.
  const [detectJob, setDetectJob] = useState<JobStatus | null>(null);
  // The view count the backend last resolved (detect_views / restore_detections / generate)
  // for the current inputs; null until one reports or after an input change.
  const [backendViewCount, setBackendViewCount] = useState<ViewCount | null>(null);
  const [showOverlay, setShowOverlay] = useState(true);
  // Bumped whenever the source, its path or the cameras change: model + detections reload.
  const [sourceEpoch, setSourceEpoch] = useState(0);
  // Bumped after each hydration so the hydrated form becomes the save baseline.
  const [hydrationTick, setHydrationTick] = useState(0);
  // Bumped after an applied suggestion rehydrated; validation runs in the render that follows.
  const [revalidateTick, setRevalidateTick] = useState(0);
  // Bumped when an apply settles, so both save effects re-run once. After a successful apply the
  // rehydrated form is the baseline and nothing saves; after an apply that wrote nothing, edits
  // made meanwhile are saved.
  const [applySettled, setApplySettled] = useState(0);

  // ---------- Refs ----------
  const configLoadedRef = useRef(false);
  // The form may be saved only into the source it was hydrated from.
  const settingsReadyRef = useRef(false);
  // The source directory the form/model belong to; differs from the list during a path edit.
  // Mirrored in state (`loadedSourcePath`) for a section that must reload with the directory: it
  // moves only once the backend resolves the index to that directory, never per keystroke.
  const loadedSourcePathRef = useRef('');
  const [loadedSourcePath, setLoadedSourcePath] = useState('');
  const noteLoadedSource = useCallback((path: string) => {
    loadedSourcePathRef.current = path;
    setLoadedSourcePath(path);
  }, []);
  // Last persisted (or hydrated) settings payload; a save fires only when the form differs.
  const savedPayloadRef = useRef<string | null>(null);
  // Bumped per hydration; a save that completes after a newer hydration must not move the baseline.
  const hydrationGenRef = useRef(0);
  // calibration_sources is written only once it was read successfully (never [] on failure).
  const sourcesLoadedRef = useRef(false);
  const savedSourcesRef = useRef<string | null>(null);
  // The settings an applied suggestion rehydrated from, for the re-validation it schedules.
  const revalidateSettingsRef = useRef<SidecarSettings | null>(null);
  // True from before an apply's flush until the apply settles: neither save effect may schedule
  // then, so a form change made meanwhile (typing, or the camera reset that follows a
  // camera-count write) cannot post the old form over what the apply wrote.
  const applyingRef = useRef(false);

  const settingsSeq = useRequestSeq();
  const validateSeq = useRequestSeq();
  const modelSeq = useRequestSeq();
  // Every supersede (a restore, a source change, a new Detect) clears the busy Detect button and
  // its progress line: the Detect it supersedes stops polling and would otherwise leave them frozen.
  const detectionsSeq = useMemo(() => createSupersedingSeq(() => {
    setDetecting(false);
    setDetectJob(null);
  }), []);
  // Unmounting supersedes every detection reply in flight: a running Detect's poll stops at its next tick.
  useEffect(() => () => detectionsSeq.invalidate(), [detectionsSeq]);
  // A generate is issued under one selection; its response must not paint another.
  const generateSeq = useRequestSeq();
  const settingsSave = useDebouncedTask(SAVE_DEBOUNCE_MS);
  const sourcesSave = useDebouncedTask(SAVE_DEBOUNCE_MS);

  const nViews = positiveIntOrNull(numImages);
  const frameCount: number | null = nViews
    ?? (validation && validation.matching_count > 0 ? validation.matching_count : null);
  // The flat detection routes serve a dot or ChArUco board, and the joint routes any board of a
  // multi-camera rig; a single camera or a stereo pair on a stepped board has the stepped routes.
  const steppedBoard = board != null && boardBackend(board) === 'stepped';
  const withDetections = board != null && (multiCamera || !steppedBoard);

  // ---------- Settings payload (what the sidecar save writes) ----------
  // Only read once the form is hydrated (the save waits for it), so no field is null then.
  const settingsPayload = useMemo(() => JSON.stringify({
    image: {
      image_format: imageFormat === '' ? null : imageFormat,
      image_type: imageType === '' ? null : imageType,
      n_views: nViews,
      depths_mm: depthsMm,
      zero_based_indexing: zeroBasedIndexing,
      use_camera_subfolders: useCameraSubfolders,
      camera_subfolders: cameraSubfolders,
    },
    rig: mode === 'mono'
      ? { camera, datum_frame: datumFrame, piv_type: pivType }
      : { camera_pair: [cam1, cam2], datum_frame: datumFrame, interpolator, piv_type: pivType },
    fit: { fix_k2: fixK2, distortion_model: distortionModel },
    board,
    methods: adapter.methods,
  }), [imageFormat, imageType, nViews, depthsMm, zeroBasedIndexing, useCameraSubfolders, cameraSubfolders, mode, camera,
      cam1, cam2, datumFrame, interpolator, pivType, fixK2, distortionModel, board, adapter.methods]);
  // The form as the last render holds it, for `settled`, which compares it after an await.
  const settingsPayloadRef = useRef(settingsPayload);
  settingsPayloadRef.current = settingsPayload;
  const routeKey = useMemo(() => routeSettings(settingsPayload), [settingsPayload]);

  // ---------- Requests that read the settings file ----------
  /**
   * Wait until the source's settings file holds the form. The calibration routes read the board,
   * the model type, fix_k2, the stereo configuration and the rig from that file, never from the
   * request, so a request sent while an edit's debounced save is pending would act on the old
   * values. Lands the pending save, then throws `SETTINGS_NOT_SAVED` when the file still does
   * not hold the form (the save failed, or is held during a path edit or an applied fix).
   */
  const settled = useCallback(async (): Promise<void> => {
    await settingsSave.flush();
    if (settingsPayloadRef.current !== savedPayloadRef.current) throw new Error(SETTINGS_NOT_SAVED);
  }, [settingsSave]);

  /**
   * POST to a calibration route once the settings file holds the form (`settled`). Every request
   * a calibration tab sends, other than the settings save and validation themselves, goes through it;
   * the saved-model read (`loadModel`), a GET, waits on `settled` itself.
   */
  const postSettled = useCallback<typeof postJson>(async (input, body, init) => {
    await settled();
    return postJson(input, body, init);
  }, [settled]);

  // ---------- Hydration ----------
  const applySettings = useCallback((s: SidecarSettings) => {
    // Read every field first: a stored value the form cannot hold fails the load before any
    // field changes. The tab's own fields hydrate first for the same reason.
    const img = loadedRequired(s.image, 'image');
    const rig = loadedRequired(s.rig, 'rig');
    const fit = loadedRequired(s.fit, 'fit');
    const nViewsText = loadedNumberText(img.n_views, 'image.n_views');
    const depths = readDepths(loadedRequired(img.depths_mm, 'image.depths_mm'));
    const format = loadedRequired(img.image_format, 'image.image_format');
    const type = loadedRequired(img.image_type, 'image.image_type');
    const zeroBased = loadedFlag(img.zero_based_indexing, 'image.zero_based_indexing');
    const useSubfolders = loadedFlag(img.use_camera_subfolders, 'image.use_camera_subfolders');
    const subfolders = loadedRequired(img.camera_subfolders, 'image.camera_subfolders');
    const datum = loadedWhole(rig.datum_frame, 'rig.datum_frame');
    const piv = loadedChoice(rig.piv_type, 'rig.piv_type', PIV_TYPES);
    const loadedBoard = readBoardBlock(loadedRequired(s.board, 'board'));
    const k2 = loadedFlag(fit.fix_k2, 'fit.fix_k2');
    const lens = loadedChoice(fit.distortion_model, 'fit.distortion_model', DISTORTION_MODELS);
    const mono = mode === 'mono' ? loadedWhole(rig.camera, 'rig.camera') : null;
    const pair = loadedRequired(rig.camera_pair, 'rig.camera_pair');
    const interp = mode === 'pair' ? loadedChoice(rig.interpolator, 'rig.interpolator', INTERPOLATORS) : null;
    if (mode === 'pair' && (!Array.isArray(pair) || pair.length !== 2)) {
      throw new Error(`settings.yaml rig.camera_pair is ${JSON.stringify(pair)}, not two camera numbers`);
    }
    adapterRef.current.readSettings(s);
    setImageFormat(format ?? '');
    setImageType(type ?? '');
    setNumImages(nViewsText);
    setZeroBasedIndexing(zeroBased);
    setUseCameraSubfolders(useSubfolders);
    setCameraSubfolders(subfolders);
    setDepthsMm(depths);
    setDatumFrame(datum);
    setPivType(piv);
    setBoard(loadedBoard);
    setFixK2(k2);
    setDistortionModel(lens);
    if (mode === 'mono') {
      setCamera(mono);
    } else {
      const first = loadedWhole(pair[0], 'rig.camera_pair[0]');
      setCam1(first);
      setCam2(loadedWhole(pair[1], 'rig.camera_pair[1]'));
      setActiveCam(first);
      setInterpolator(interp);
    }
  }, [mode]);

  /**
   * Fetch and apply one source's sidecar (the server seeds it when absent; GET never writes).
   * Returns the settings so the caller can validate against them before state commits.
   * On failure the save guard stays CLOSED: the form still holds another source's values.
   */
  const loadSettings = useCallback(async (idx: number): Promise<SidecarSettings | null> => {
    settingsReadyRef.current = false;
    const token = settingsSeq.next();
    try {
      const data = await fetchJson(`/backend/calibration/settings?source_path_idx=${idx}`);
      if (!settingsSeq.isCurrent(token)) return null;
      // Every answer at 2xx carries the settings (a refused file answers 422, thrown above).
      if (!data.settings) throw new Error(backendError(data.error, 'calibration/settings answered no settings'));
      // A seeded form (no settings.yaml yet) names the model records it could not read.
      const skipped: unknown = data.exists ? [] : data.skipped_records;
      if (!Array.isArray(skipped) || !skipped.every((r) => typeof r === 'string')) {
        throw new Error(`the settings reply's skipped_records is ${JSON.stringify(skipped)}, not a list of lines`);
      }
      applySettings(data.settings);
      setSkippedRecords(skipped);
      hydrationGenRef.current += 1;
      setHydrationTick(t => t + 1);
      setSettingsError(null);
      noteSettingsAnswer(idx, null);
      settingsReadyRef.current = true;
      setFormReady(true);
      return data.settings as SidecarSettings;
    } catch (e) {
      if (!settingsSeq.isCurrent(token)) return null;
      setFormReady(false);
      setValidation(null);
      setSettingsError(`Failed to load calibration settings: ${calibrationFailure(idx, e)}`);
      return null;
    }
  }, [applySettings, settingsSeq, noteSettingsAnswer, calibrationFailure]);

  // ---------- Validation ----------
  const validateImages = useCallback(async (fromSettings?: SidecarSettings | null) => {
    const token = validateSeq.next();
    setValidating(true);
    // Mount and path-edit call sites run before hydration commits, so the just-fetched
    // settings carry the effective source identity past this closure's stale state.
    const img = fromSettings?.image;
    const effFormat = fromSettings ? (img?.image_format ?? '') : imageFormat;
    const effType = fromSettings ? (img?.image_type ?? '') : imageType;
    const effZeroBased = img?.zero_based_indexing ?? zeroBasedIndexing;
    const effUseSubfolders = img?.use_camera_subfolders ?? useCameraSubfolders;
    const effSubfolders = img?.camera_subfolders ?? cameraSubfolders;
    const effNViews = fromSettings ? (img?.n_views ?? null) : nViews;
    const rig = fromSettings?.rig;
    // The just-fetched board says whether a mono tab holds the whole rig (the joint solve).
    const effMulti = fromSettings ? mode === 'mono' && isJointRig(readBoardBlock(fromSettings.board), cameraOptions.length) : multiCamera;
    let cams = cameras;
    if (rig && mode === 'pair' && Array.isArray(rig.camera_pair)) cams = [rig.camera_pair[0], rig.camera_pair[1]];
    if (rig && mode === 'mono' && rig.camera != null) cams = effMulti ? cameraOptions : [rig.camera];
    // Nothing to validate until the settings have loaded (a failed load leaves the form blank).
    if (cams.length === 0 || effZeroBased == null || effUseSubfolders == null) {
      if (validateSeq.isCurrent(token)) setValidating(false);
      return;
    }
    try {
      const results = await Promise.all(cams.map(async cam => {
        try {
          const raw = await postJson('/backend/calibration/validate', {
            camera: cam, source_path_idx: sourcePathIdx,
            image_format: effFormat, image_type: effType, frame_total: effNViews,
          });
          const r: CameraValidationResult = { ...raw, ...parseDiagnosis(raw) };
          return r;
        } catch (e) {
          return emptyValidation(calibrationFailure(sourcePathIdx, e));
        }
      }));
      if (!validateSeq.isCurrent(token)) return;
      const byCam: Record<number, CameraValidationResult> = {};
      cams.forEach((cam, i) => { byCam[cam] = results[i]; });
      // Views are paired by index (a stereo pair's, and a joint rig's board positions), so with
      // n_views left blank unequal per-camera counts are an error (same rule as the backend's
      // pair count), never the smallest of them.
      const counts = results.map(r => r.found_count);
      const countMismatch = cams.length > 1 && effNViews == null && results.every(r => r.valid)
        ? viewCountMismatch(cams, counts) : null;
      const ids = calibrationIdentities(results);
      const result: CalibrationValidation = {
        valid: results.every(r => r.valid) && countMismatch === null && ids.error === undefined,
        cameras: byCam,
        matching_count: countMismatch !== null ? 0 : Math.min(...counts),
        error: countMismatch ?? results.find(r => r.error)?.error ?? ids.error,
        cameraIdentities: ids.identities,
      };
      setValidation(result);
      // One construction site for the viewer's cache namespace, shared by the warmup.
      const refreshKey = calibrationViewerRefreshKey({
        sourcePath: calibrationSources[sourcePathIdx] ?? '',
        imageFormat: effFormat,
        imageType: effType,
        zeroBasedIndexing: effZeroBased,
        useCameraSubfolders: effUseSubfolders,
        cameraSubfolders: effSubfolders,
        valid: result.valid,
      });
      setViewerRefreshKey(refreshKey);
      if (result.valid) {
        warmCalibrationFrameCache({
          backendUrl: '/backend',
          // Mono tabs can show any camera; a pair tab shows its two.
          cameras: mode === 'mono' ? cameraOptions : cams,
          primaryCamera: cams[0],
          sourcePathIdx,
          refreshKey,
        });
      }
    } finally {
      if (validateSeq.isCurrent(token)) setValidating(false);
    }
  }, [validateSeq, imageFormat, imageType, zeroBasedIndexing, useCameraSubfolders, cameraSubfolders, nViews,
      mode, multiCamera, cameras, sourcePathIdx, calibrationSources, cameraOptions, calibrationFailure]);
  const validateRef = useRef(validateImages);
  validateRef.current = validateImages;
  /**
   * Validate against settings just loaded. A load that failed (or was superseded) gives null and
   * validates nothing: the form then holds another source's values, which must not be validated
   * as this source's.
   */
  const validateLoaded = useCallback((s: SidecarSettings | null) => {
    if (s) void validateRef.current(s);
  }, []);

  // ---------- Mount: source list, first source's settings, validation ----------
  useEffect(() => {
    const load = async () => {
      let sources: string[] = [];
      try {
        sources = await fetchCalibrationSources();
        setCalibrationSources(sources);
        savedSourcesRef.current = JSON.stringify(sources);
        sourcesLoadedRef.current = true;
        setSourcesError(null);
      } catch (e) {
        setSourcesError(`Failed to load calibration sources: ${errorMessage(e)}. Edits to the source list are not saved until the page is reloaded.`);
      }
      // Named before the load, as a switch and a rehydrate do, so a section keyed on the loaded
      // directory sees it the moment the form shows.
      noteLoadedSource(sources[0] ?? '');
      const s = await loadSettings(0);
      configLoadedRef.current = true;
      setConfigLoaded(true);
      validateLoaded(s);
    };
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- Source switch: flush the old source's pending save, hydrate the new one ----------
  useEffect(() => {
    if (!configLoadedRef.current) return;
    settingsSave.flush();
    noteLoadedSource(calibrationSources[sourcePathIdx] ?? '');
    void (async () => {
      validateLoaded(await loadSettings(sourcePathIdx));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcePathIdx]);

  // ---------- Model / detections context changes ----------
  useEffect(() => {
    if (!configLoadedRef.current) return;
    setSourceEpoch(e => e + 1);
  }, [sourcePathIdx, camerasKey]);

  // A generate belongs to the selection, board and method settings it was pressed with, so it is
  // dropped when one of them is edited, not when the edit's debounced save lands: one pressed in
  // between lands that save itself (`postSettled`) and builds from the edited settings.
  useEffect(() => { generateSeq.invalidate(); }, [generateSeq, sourcePathIdx, camerasKey, routeKey]);

  // ---------- Save baseline: the hydrated form is what the sidecar already holds ----------
  // Declared before the save effect so both see the same render's payload.
  useEffect(() => {
    if (hydrationTick > 0) savedPayloadRef.current = settingsPayload;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrationTick]);

  // ---------- After a refused save: put the sent controls back (`putBackRefusedSave`) ----------
  // One restorer per field the save sends; the tab's own fields go back through its loader, and
  // the board block, which a save replaces whole, goes back whole.
  const restoreSent = useCallback((fields: RefusedField[], stored: Record<string, unknown>, sent: Record<string, unknown>) => {
    const inSection = (section: string) => (f: RefusedField) => f.path === section || f.path.startsWith(`${section}.`);
    const isMethodsField = inSection(METHODS_SECTION);
    const isBoardField = inSection(BOARD_SECTION);
    restoreFields(fields.filter((f) => !isMethodsField(f) && !isBoardField(f)), {
      'image.image_format': (f) => putBack(setImageFormat, (f.sent as string | null) ?? '', storedText(f)),
      'image.image_type': (f) => putBack(setImageType, (f.sent as string | null) ?? '', storedText(f)),
      'image.n_views': (f) => putBackNumberText(setNumImages, f),
      'image.depths_mm': (f) => putBack(setDepthsMm, f.sent as number[] | null, readDepths(f.stored ?? null)),
      'image.zero_based_indexing': (f) => putBack<boolean | null>(setZeroBasedIndexing, f.sent as boolean, storedFlag(f)),
      'image.use_camera_subfolders': (f) => putBack<boolean | null>(setUseCameraSubfolders, f.sent as boolean, storedFlag(f)),
      'image.camera_subfolders': (f) => putBack(setCameraSubfolders, f.sent as string[], storedTextList(f)),
      'rig.camera': (f) => putBackNumber(setCamera, f),
      'rig.camera_pair': (f) => {
        const held = f.stored;
        if (held == null) return;
        if (!Array.isArray(held) || held.length !== 2 || !held.every((c) => typeof c === 'number')) {
          throw new Error(`settings.yaml rig.camera_pair is ${JSON.stringify(held)}, not two camera numbers`);
        }
        const sent = f.sent as [number, number];
        putBack<number | null>(setCam1, sent[0], held[0]);
        putBack<number | null>(setCam2, sent[1], held[1]);
        // The shown camera follows its slot of the pair.
        setActiveCam((shown) => (shown === sent[0] ? held[0] : shown === sent[1] ? held[1] : shown));
      },
      'rig.datum_frame': (f) => putBackNumber(setDatumFrame, f),
      'rig.interpolator': (f) => putBackChoice(setInterpolator, f, INTERPOLATORS),
      'rig.piv_type': (f) => putBackChoice(setPivType, f, PIV_TYPES),
      'fit.fix_k2': (f) => putBack<boolean | null>(setFixK2, f.sent as boolean, storedFlag(f)),
      'fit.distortion_model': (f) => putBackChoice(setDistortionModel, f, DISTORTION_MODELS),
    });
    if (fields.some(isBoardField)) {
      putBack(setBoard, readBoardBlock(sent[BOARD_SECTION]), readBoardBlock(stored[BOARD_SECTION]));
    }
    putBackThroughLoader(fields.filter(isMethodsField), METHODS_SECTION, adapterRef.current.methods,
      (methods) => adapterRef.current.readSettings({ methods: methods as SidecarSettings['methods'] }));
  }, []);

  // ---------- Debounced sidecar save (user edits only) ----------
  useEffect(() => {
    if (applyingRef.current) return;
    if (!configLoaded || !settingsReadyRef.current) return;
    if (settingsPayload === savedPayloadRef.current) return;
    // Mid path-edit the form belongs to the old directory; the reload rehydrates instead.
    if ((calibrationSources[sourcePathIdx] ?? '') !== loadedSourcePathRef.current) return;
    const idx = sourcePathIdx;
    const payload = settingsPayload;
    const gen = hydrationGenRef.current;
    // A saved change of these reloads the model and the detections.
    const routeBefore = savedPayloadRef.current === null ? null : routeSettings(savedPayloadRef.current);
    settingsSave.schedule(async (followUp) => {
      const sent = JSON.parse(payload);
      try {
        const res = await postJson('/backend/calibration/settings', { source_path_idx: idx, settings: sent });
        // The backend prunes camera_subfolders to the camera count and echoes the stored
        // list; adopt it so the next save does not re-send the stale entries.
        const stored = res.settings?.image?.camera_subfolders;
        if (!Array.isArray(stored)) {
          throw new Error('settings save response carries no image.camera_subfolders');
        }
        const sentSubfolders = JSON.stringify(sent.image.camera_subfolders);
        const adopted = JSON.stringify(stored) === sentSubfolders
          ? payload
          : JSON.stringify({ ...sent, image: { ...sent.image, camera_subfolders: stored } });
        if (gen === hydrationGenRef.current) {
          savedPayloadRef.current = adopted;
          // Only over the list that was sent: an edit made while the save was in flight wins.
          if (adopted !== payload) setCameraSubfolders(prev => (JSON.stringify(prev) === sentSubfolders ? stored : prev));
        }
        clearSaveError(SETTINGS_SETTING);
        if (gen === hydrationGenRef.current && routeSettings(payload) !== routeBefore) setSourceEpoch(e => e + 1);
        if (followUp) setSettingsError(null);
      } catch (e) {
        // Flushed on unmount the tab is gone, so its error line cannot show: a toast does.
        if (!followUp) {
          toastSaveError(SETTINGS_SETTING, saveErrorText(e));
          return;
        }
        // A refused change wrote nothing: the controls it sent go back to what the file holds.
        const putBackProblem = await putBackRefusedSave(e, {
          sourcePathIdx: idx, sent, isCurrent: () => gen === hydrationGenRef.current,
          restore: (fields, stored) => restoreSent(fields, stored, sent),
        });
        // A file refused on disk goes to the panel (a still-refused file repeats the same refusal,
        // which leaves it as it is); this line points there instead of repeating its problems.
        noteSettingsAnswer(idx, e);
        setSettingsError([
          `Failed to save calibration settings: ${settingsFilePointer(e) ?? saveErrorText(e)}`, putBackProblem,
        ].filter(Boolean).join(' '));
        return;
      }
      // Validation reads subfolders and 0/1 indexing from the persisted sidecar, so
      // re-validate after a save.
      if (followUp) void validateRef.current();
    });
  }, [settingsPayload, configLoaded, calibrationSources, sourcePathIdx, settingsSave, applySettled, restoreSent,
      noteSettingsAnswer]);

  // ---------- Config-pointer save (calibration_sources only) ----------
  /** Rehydrate settings, model and detections from the directory `path` at index `idx`. */
  const rehydrateSource = useCallback(async (idx: number, path: string): Promise<SidecarSettings | null> => {
    noteLoadedSource(path);
    generateSeq.invalidate();
    const s = await loadSettings(idx);
    setSourceEpoch(e => e + 1);
    return s;
  }, [loadSettings, noteLoadedSource, generateSeq]);

  // ---------- Retry of a refused settings.yaml (the panel above the tabs) ----------
  // Lands a pending save, then reads the selected source again in place, as a source switch does.
  const retrySettings = useCallback(() => {
    const idx = sourcePathIdx;
    void retrySource(settingsSave.flush, async () => {
      validateLoaded(await rehydrateSource(idx, calibrationSources[idx] ?? ''));
    });
  }, [sourcePathIdx, calibrationSources, settingsSave, rehydrateSource, validateLoaded]);
  useShowSettingsRefusal(sourcePathIdx, retrySettings);

  /**
   * Persist `calibration_sources`. When the path at `idx` changed in place, the backend now
   * resolves that index to the new directory, so rehydrate from it and return its settings.
   * `followUp = false` (the unmount flush) only persists: there is no UI left to rehydrate.
   */
  const saveSources = useCallback(async (
    sources: string[], idx: number, followUp: boolean,
  ): Promise<SidecarSettings | null> => {
    await postJson('/backend/update_config', { calibration: { calibration_sources: sources } });
    savedSourcesRef.current = JSON.stringify(sources);
    const currentPath = sources[idx] ?? '';
    if (!followUp || currentPath === loadedSourcePathRef.current) return null;
    return rehydrateSource(idx, currentPath);
  }, [rehydrateSource]);

  useEffect(() => {
    if (applyingRef.current) return;
    if (!sourcesLoadedRef.current) return;
    const sourcesJson = JSON.stringify(calibrationSources);
    if (sourcesJson === savedSourcesRef.current) return;
    const idx = sourcePathIdx;
    sourcesSave.schedule(async (followUp) => {
      const loadedBefore = loadedSourcePathRef.current;
      let s: SidecarSettings | null;
      try {
        s = await saveSources(JSON.parse(sourcesJson), idx, followUp);
      } catch (e) {
        // Flushed on unmount the tab is gone, so its error line cannot show: a toast does.
        if (followUp) setSourcesError(`Failed to save calibration sources: ${saveErrorText(e)}`);
        else toastSaveError(SOURCES_SETTING, saveErrorText(e));
        return;
      }
      clearSaveError(SOURCES_SETTING);
      if (!followUp) return;
      setSourcesError(null);
      if (loadedSourcePathRef.current !== loadedBefore) validateLoaded(s);
    });
  }, [calibrationSources, sourcePathIdx, sourcesSave, saveSources, applySettled, validateLoaded]);

  // ---------- Applied suggestion: rehydrate from the server, then re-validate ----------
  const reloadSource = useCallback(async (sources: string[]) => {
    const idx = sourcePathIdx;
    savedSourcesRef.current = JSON.stringify(sources);
    setCalibrationSources(sources);
    revalidateSettingsRef.current = await rehydrateSource(idx, sources[idx] ?? '');
    setRevalidateTick(t => t + 1);
  }, [sourcePathIdx, rehydrateSource]);

  // After the render that carries the refetched cameraOptions; validating straight after
  // refetchConfig would use the old `cameras` closure.
  useEffect(() => {
    if (revalidateTick === 0) return;
    validateLoaded(revalidateSettingsRef.current);
  }, [revalidateTick, validateLoaded]);

  // `applyingRef` closes before the flush: the flush runs the pending saves directly (not through
  // the effects), so they still land, while any change the flush or the apply causes cannot
  // schedule another save until the apply settles.
  const applySuggestion = useCallback(async (apply: SuggestionApply) => {
    // An unloaded list is [] here: a source_path write would wipe the server's other sources.
    if (!sourcesLoadedRef.current) {
      throw new Error('Calibration sources did not load; reload the page before applying a fix');
    }
    applyingRef.current = true;
    try {
      await applyCalibrationSuggestion(apply, {
        sourcePathIdx,
        calibrationSources,
        refetchConfig,
        beforeWrite: () => Promise.all([settingsSave.flush(), sourcesSave.flush()]).then(() => {}),
        reload: reloadSource,
        noteSettingsAnswer,
      });
    } finally {
      applyingRef.current = false;
      setApplySettled(n => n + 1);
    }
  }, [sourcePathIdx, calibrationSources, refetchConfig, settingsSave, sourcesSave, reloadSource, noteSettingsAnswer]);

  // ---------- Pending-validation state the instant a validation input changes ----------
  // The backend resolves validation from the PERSISTED sidecar, so without this a previous
  // source's error would linger until the debounced save and re-validate land.
  useEffect(() => {
    if (!configLoadedRef.current) return;
    setValidating(true);
    // Frame URLs carry none of these inputs, so cached frames would be stale.
    clearCalibrationFrameCache();
    setValidation(v => (v ? {
      ...v,
      valid: false,
      error: undefined,
      cameras: Object.fromEntries(Object.entries(v.cameras).map(([k, r]) => [k, { ...r, valid: false, error: undefined }])),
    } : v));
    setDetectError(null);
    setBackendViewCount(null);
  }, [sourcePathIdx, imageFormat, imageType, numImages, zeroBasedIndexing, calibrationSources, useCameraSubfolders,
      cameraSubfolders]);

  // ---------- Saved model ----------
  // No model to ask for until the settings name the cameras and a board is chosen (the route
  // reads the board from the settings file and refuses a source with none).
  const modelUrl = cameras.length === 0 || board == null
    ? null
    : multiCamera
      ? `/backend/calibration/joint/model?method=${method}&cameras=${cameras.join(',')}&source_path_idx=${sourcePathIdx}`
      : mode === 'mono'
        ? `/backend/calibration/model?method=${method}&camera=${cameras[0]}&source_path_idx=${sourcePathIdx}`
        : `/backend/calibration/model?method=${method}&camera_pair=${cameras.join(',')}&source_path_idx=${sourcePathIdx}`;
  // Another camera or pair's model is not the one whose figures the notice names.
  useEffect(() => { setFiguresUnwritten(null); }, [modelUrl]);
  const loadModel = useCallback(async (): Promise<ModelData | null> => {
    const idx = sourcePathIdx;
    const token = modelSeq.next();
    setModelLoadError(null);
    const clear = () => {
      setModelData(null);
      setLoadedWorldFrame(null);
      setStoredClicks({});
      setStoredOriginMm(null);
      setJointInputs(null);
      setJointModel(null);
      setJointInputsError(null);
    };
    if (modelUrl == null) {
      clear();
      setModelLoading(false);
      return null;
    }
    setModelLoading(true);
    try {
      // The route reads the board and the model type from the settings file, so the read waits for
      // a pending save to land (`settled`): a read sent before it would answer for the old board.
      await settled();
      if (!modelSeq.isCurrent(token)) return null;
      const data = await fetchJson(modelUrl);
      if (!modelSeq.isCurrent(token)) return null;
      if (multiCamera) {
        // The joint inputs may hold the frame camera's datum clicks and the typed origin with no model
        // saved yet, so both come with every answer. A refused saved model is shown with its reason;
        // with none saved, the reply's sentence says why these settings have none and shows as it is.
        const joint = readJointModel(data);
        clear();
        setJointInputs(joint.inputs);
        setStoredOriginMm(joint.inputs.originMm);
        setJointInputsError(joint.inputsError
          ? `The saved multi-camera inputs (inputs.mat in the joint model folder: datum clicks, ties, placements, skips) cannot be read: ${joint.inputsError}`
          : null);
        if (joint.refused) {
          setModelLoadError(joint.exists ? `The saved joint model cannot be used: ${joint.refused}` : joint.refused);
          return null;
        }
        setJointModel(joint.model);
        setModelData(joint.model ? data : null);
        return joint.model ? data : null;
      }
      // A model that is there but refused (made by an older PIVTOOLs, unreadable) answers its
      // reason: shown, never read as "no model yet".
      if (typeof data.error === 'string') {
        setModelData(null);
        setLoadedWorldFrame(null);
        setStoredClicks({});
        setStoredOriginMm(null);
        setModelLoadError(`The saved model cannot be used: ${data.error}`);
        return null;
      }
      // No model yet is the normal first-use state. The model folder may still hold the
      // clicks (inputs.mat), so a deleted model can be re-solved without clicking again.
      if (typeof data.exists !== 'boolean') {
        throw new Error(`the model reply's exists is ${JSON.stringify(data.exists)}, not true or false`);
      }
      if (!data.clicks || typeof data.clicks !== 'object') {
        throw new Error('the model reply carries no clicks');
      }
      if (!('origin_mm' in data)) throw new Error('the model reply carries no origin_mm');
      const originMm = readPixelOrNull(data.origin_mm, "the model reply's origin_mm");
      const worldFrame = data.exists ? readWorldFrame(data.world_frame, "the model reply's world_frame") : null;
      // Every board model records the geometry it was fitted with (an older one is refused with
      // its reason above); the "changed since generate" line compares the form against it.
      if (data.exists && (!data.geometry || typeof data.geometry !== 'object' || Array.isArray(data.geometry))) {
        throw new Error(`the model reply's geometry is ${JSON.stringify(data.geometry)}, not the board geometry the model was fitted with`);
      }
      setStoredClicks(data.clicks as StoredClicks);
      setStoredOriginMm(originMm);
      setModelData(data.exists ? data : null);
      setLoadedWorldFrame(worldFrame);
      return data.exists ? data : null;
    } catch (e) {
      if (!modelSeq.isCurrent(token)) return null;
      setModelData(null);
      setLoadedWorldFrame(null);
      setJointModel(null);
      setJointInputsError(null);
      setModelLoadError(`Failed to load model: ${calibrationFailure(idx, e)}`);
      return null;
    } finally {
      if (modelSeq.isCurrent(token)) setModelLoading(false);
    }
  }, [modelSeq, modelUrl, multiCamera, sourcePathIdx, calibrationFailure, settled]);

  // Read at response time, so a generate that resolves after a selection change reloads the
  // model of the CURRENT selection, never the URL captured when the generate started.
  const loadModelRef = useRef(loadModel);
  loadModelRef.current = loadModel;

  /** Token for one generate; take it before the request is sent. The last one's figure notice goes. */
  const beginGenerate = useCallback(() => {
    setFiguresUnwritten(null);
    return generateSeq.next();
  }, [generateSeq]);

  /**
   * Show a freshly generated model at once, then reload the saved record: generate responses
   * carry no stamped `geometry`/world frame, and the record is what Apply will use. The answer's
   * `figures_unwritten` is required and kept for the notice; `route` names the answer when it is
   * missing or malformed, which throws.
   * Returns false (and changes nothing) when the selection changed or a newer generate
   * started since `token` was taken: the response belongs to another selection.
   */
  const setGeneratedModel = useCallback((token: number, data: ModelData, route: string): boolean => {
    if (!generateSeq.isCurrent(token)) return false;
    const unwritten = readFiguresUnwritten(data.figures_unwritten, route);
    setModelLoadError(null);
    setModelData(data);
    setFiguresUnwritten(unwritten);
    void loadModelRef.current();
    return true;
  }, [generateSeq]);

  /** Whether a generate token is still the current one (for the tab's own status updates). */
  const isGenerateCurrent = useCallback((token: number) => generateSeq.isCurrent(token), [generateSeq]);

  useEffect(() => {
    if (!configLoaded) return;
    setModelData(null);
    setFiguresUnwritten(null);
    setDetections({});
    setViews([]);
    setJointResolve(null);
    setDetectionsStale(null);
    setDetectionStamp(null);
    setFitViewCounts(null);
    setRedetect(null);
    setClicksIgnored(null);
    setBackendViewCount(null);
    detectionsSeq.invalidate();
    void loadModel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configLoaded, sourceEpoch]);

  // ---------- Stored detections ----------
  /**
   * The cameras a flat route acts on, as its body names them: the camera (mono) or the pair. The
   * method says which (the backend derives stereo from it and refuses a stereo flag beside it).
   */
  const cameraBody = useMemo(
    (): { camera: number } | { camera_pair: number[] } => (mode === 'mono' ? { camera: cameras[0] } : { camera_pair: cameras }),
    [mode, cameras]);

  /**
   * The body of a restore: what names the stored detections. A restore reads no image, so it takes
   * no image type (the backend refuses one it would not read).
   */
  const storedDetectionsBody = useCallback(() => ({
    method, ...cameraBody,
    source_path_idx: sourcePathIdx, image_format: imageFormat, frame_total: nViews,
  }), [method, cameraBody, sourcePathIdx, imageFormat, nViews]);

  /** The body of a detection: the stored detections' names, and the image type to read the views with. */
  const detectionBody = useCallback(() => ({
    ...storedDetectionsBody(), image_type: imageType,
  }), [storedDetectionsBody, imageType]);

  /**
   * Put one detect or restore reply into the overlay, the status list, the fitted-view counts and
   * the detection stamp. Everything is read before anything is set, so a broken reply sets nothing.
   */
  const takeViews = useCallback((data: Record<string, unknown>, where: string) => {
    const overlay: DetectionsByCamera = {};
    const statuses: ViewState[] = [];
    const counts: Record<number, number> = {};
    for (const cam of cameras) {
      const read = readCameraViews(data.by_camera, cam, where);
      overlay[cam] = read.overlay;
      statuses.push(...read.views);
      counts[cam] = read.nFitViews;
    }
    const stamp = readDetectionStamp(data.detection_stamp, where);
    setDetections(overlay);
    setViews(statuses);
    setFitViewCounts(counts);
    setDetectionStamp(stamp);
    setRedetect(null);
  }, [cameras]);

  /**
   * Put one resolve of the whole rig into the overlay (each image's points, with their global
   * indices once labelled), the status list and the resolve itself (how each image is labelled,
   * which wait for a tie). A joint detection has no detection stamp and no per-camera fitted-view count.
   * Everything is read before anything is set; a camera the reply leaves out throws.
   */
  const takeJointResolve = useCallback((resolve: JointResolve) => {
    const overlay: DetectionsByCamera = {};
    for (const cam of cameras) {
      if (!resolve.images.some((im) => im.camera === cam)) {
        throw new Error(`resolve_grid: the reply has no images for camera ${cam}`);
      }
      overlay[cam] = jointOverlay(resolve.images, cam);
    }
    const statuses: ViewState[] = resolve.images
      .map((im) => ({ camera: im.camera, frame: im.frame, status: im.status, reason: im.reason ?? '', nPoints: im.n }))
      .sort((a, b) => a.camera - b.camera || a.frame - b.frame);
    setDetections(overlay);
    setViews(statuses);
    setFitViewCounts(null);
    setDetectionStamp(null);
    setRedetect(null);
    setJointResolve(resolve);
  }, [cameras]);

  /** Drop the shown detections and what belongs to them (stamp, counts, the rig's resolve). */
  const clearDetections = useCallback(() => {
    setDetections({});
    setViews([]);
    setFitViewCounts(null);
    setDetectionStamp(null);
    setJointResolve(null);
  }, []);

  /**
   * The body of a resolve of the whole rig: every camera, the view count the form or the
   * validation knows (the backend reads the settings' count when it is null), and the images.
   */
  const jointResolveBody = useCallback(() => ({
    method, source_path_idx: sourcePathIdx, cameras, n_views: frameCount, image_format: imageFormat, image_type: imageType,
  }), [method, sourcePathIdx, cameras, frameCount, imageFormat, imageType]);

  /**
   * Read the detections already stored in inputs.mat. The backend returns them only while
   * their det_key matches the current board, format and view count; stale points are never
   * drawn because Generate would refuse to reuse them.
   */
  const restoreDetections = useCallback(async () => {
    if (cameras.length === 0 || board == null) return;
    const token = detectionsSeq.next();
    if (multiCamera) {
      // The stored joint detections are keyed by the view count. With the count blank and no
      // valid validation to count the images there is none to read them under (the validation
      // line says why), so nothing is shown until one is known.
      if (frameCount == null) {
        clearDetections();
        setDetectionsStale(null);
        return;
      }
      // The resolve reads the stored joint detections and detects nothing.
      try {
        const answer = readJointResolve(
          await postSettled('/backend/calibration/joint/resolve_grid', jointResolveBody()), steppedBoard);
        if (!detectionsSeq.isCurrent(token)) return;
        if (answer.kind === 'resolved') {
          setDetectionsStale(null);
          takeJointResolve(answer.resolve);
          const notSaved = jointNotSaved(answer.resolve);
          if (notSaved) setDetectError(notSaved);
          return;
        }
        clearDetections();
        // Saved under other settings: the backend's sentence says what changed, shown as the
        // single-camera restore shows its own.
        setDetectionsStale(answer.kind === 'stale' ? answer.staleReason : null);
        if (answer.kind === 'failed') setDetectError(`Could not read saved detections: ${answer.error}`);
      } catch (e) {
        if (!detectionsSeq.isCurrent(token)) return;
        clearDetections();
        setDetectionsStale(null);
        setDetectError(`Could not read saved detections: ${calibrationFailure(sourcePathIdx, e)}`);
      }
      return;
    }
    const body = storedDetectionsBody();
    try {
      const data = await postSettled('/backend/calibration/restore_detections', body);
      if (!detectionsSeq.isCurrent(token)) return;
      if (data.exists) setBackendViewCount(readFrameTotal(data, 'restore_detections'));
      if (data.exists && data.fresh) {
        takeViews(data, 'restore_detections');
        setDetectionsStale(null);
        return;
      }
      clearDetections();
      // The backend's reason is a clause ("saved detections were made with different settings").
      setDetectionsStale(data.exists && !data.fresh
        ? `The saved detections cannot be shown: ${readReasonText(data.stale_reason, 'stale_reason', 'restore_detections')}. `
          + 'Detect again to refresh them.'
        : null);
      // Nothing to restore because the view count could not be resolved (e.g. unequal
      // per-camera counts): say why rather than show a silently blank overlay.
      if (!data.exists && data.error) setDetectError(data.error);
    } catch (e) {
      if (!detectionsSeq.isCurrent(token)) return;
      // A non-2xx here is a real fault (e.g. an unreadable inputs.mat), not "nothing saved".
      clearDetections();
      setDetectionsStale(null);
      setDetectError(`Could not read saved detections: ${calibrationFailure(body.source_path_idx, e)}`);
    }
  }, [cameras, board, steppedBoard, detectionsSeq, multiCamera, frameCount, jointResolveBody, takeJointResolve, sourcePathIdx,
      storedDetectionsBody, takeViews, clearDetections, calibrationFailure, postSettled]);

  // Overlay is valid only for the inputs that produced it. viewerRefreshKey is a dependency
  // on purpose: it folds in the source path (in-place edits) and orders the probe after the
  // debounced save, since the backend resolves the source by index. sourceEpoch re-reads after
  // a board change has been saved.
  useEffect(() => {
    if (!configLoaded || !withDetections) return;
    // The inputs changed: a Detect still running for the old ones is dropped now, not when the
    // debounced restore takes its ticket.
    detectionsSeq.invalidate();
    clearDetections();
    setClicksIgnored(null);
    setDetectError(null);
    const t = setTimeout(() => { void restoreDetections(); }, RESTORE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [configLoaded, withDetections, restoreDetections, clearDetections, detectionsSeq, viewerRefreshKey, sourceEpoch]);

  /**
   * Detect every view of every camera, replacing the overlay, as a background job whose count shows
   * as it runs: a multi-camera rig's (`joint/detect`), or one camera's or a pair's (`detect_views`).
   * A Detect superseded while it runs (a camera or source change, a restore) is dropped: its busy
   * state clears at once (`detectionsSeq`), and the server's job runs to its end and saves its
   * detections as it always does, so a later restore of those same inputs shows them.
   */
  const detectAllViews = useCallback(async () => {
    const token = detectionsSeq.next();
    setDetecting(true);
    clearDetections();
    setRedetect(null);
    setClicksIgnored(null);
    setDetectJob(JOB_STARTING);
    const poll = (url: string, where: string) => pollJob(url, where, {
      isCurrent: () => detectionsSeq.isCurrent(token), onStatus: setDetectJob,
    });
    if (multiCamera) {
      // Detect every image of every camera again and resolve the rig; a stored joint inputs file
      // made by an older PIVTOOLs or damaged is replaced, and `clicks_ignored` says why.
      try {
        const start = parseJobStart(await postSettled('/backend/calibration/joint/detect', jointResolveBody()), 'joint/detect');
        if (!detectionsSeq.isCurrent(token)) return;
        if (start.kind === 'refused') {
          setDetectError(`Detection failed: ${start.error}`);
          return;
        }
        const job = await poll(`/backend/calibration/joint/detect/status/${start.jobId}`, 'joint/detect/status');
        if (job == null) return;
        if (job.status === 'failed') {
          setDetectError(`Detection failed: ${job.error}`);
          return;
        }
        // The completed job carries what a resolve of the new detections answers.
        const answer = readJointResolve(job.body, steppedBoard);
        if (answer.kind !== 'resolved') {
          throw new Error(`joint/detect/status: a completed job's detections read as ${answer.kind}`);
        }
        takeJointResolve(answer.resolve);
        setClicksIgnored(answer.resolve.clicksIgnored);
        setDetectionsStale(null);
        setDetectError(jointNotSaved(answer.resolve));
      } catch (e) {
        if (!detectionsSeq.isCurrent(token)) return;
        setDetectError(`Detection failed: ${calibrationFailure(sourcePathIdx, e)}`);
      } finally {
        if (detectionsSeq.isCurrent(token)) {
          setDetecting(false);
          setDetectJob(null);
        }
      }
      return;
    }
    const body = detectionBody();
    try {
      const start = readDetectViewsStart(await postSettled('/backend/calibration/detect_views', body));
      if (!detectionsSeq.isCurrent(token)) return;
      if (start.kind === 'refused') {
        setDetectError(`Detection failed: ${start.error}`);
        return;
      }
      const job = await poll(`/backend/calibration/detect_views/status/${start.jobId}`, 'detect_views/status');
      if (job == null) return;
      if (job.status === 'failed') {
        setDetectError(`Detection failed: ${job.error}`);
        return;
      }
      const data = job.body;
      if (data.success !== true) {
        throw new Error(`detect_views/status: a completed job's success is ${JSON.stringify(data.success)}, not true`);
      }
      if (typeof data.persisted !== 'boolean') {
        throw new Error(`the detect reply's persisted is ${JSON.stringify(data.persisted)}, not true or false`);
      }
      const viewCount = readFrameTotal(data, 'detect_views');
      const ignored = readClicksIgnored(data.clicks_ignored, 'detect_views');
      takeViews(data, 'detect_views');
      setBackendViewCount(viewCount);
      setClicksIgnored(ignored);
      setDetectionsStale(null);
      const errs: string[] = [];
      const byCamera = data.by_camera as Record<string, { n_detected?: unknown }> | undefined;
      for (const cam of cameras) {
        if (byCamera?.[String(cam)]?.n_detected === 0) errs.push(`No board detected on camera ${cam}`);
      }
      // The backend persists these for Generate; say so when it could not. Clicks cannot be
      // saved over them either (they carry no stamp): the stored set is another one.
      if (!data.persisted) {
        if (typeof data.persist_skipped !== 'string') {
          throw new Error(`the detect reply was not persisted and says ${JSON.stringify(data.persist_skipped)}, not why`);
        }
        // The backend's clause says the detections were not saved and why.
        errs.push(`Detected, but Generate and clicks cannot use these detections: ${data.persist_skipped}`);
      }
      setDetectError(errs.length ? errs.join('; ') : null);
    } catch (e) {
      if (!detectionsSeq.isCurrent(token)) return;
      setDetectError(`Detection failed: ${calibrationFailure(body.source_path_idx, e)}`);
    } finally {
      if (detectionsSeq.isCurrent(token)) {
        setDetecting(false);
        setDetectJob(null);
      }
    }
  }, [detectionsSeq, multiCamera, steppedBoard, jointResolveBody, takeJointResolve, sourcePathIdx, detectionBody, takeViews,
      clearDetections, cameras, calibrationFailure, postSettled]);

  /**
   * Record what a generate reply resolved: the view count (`frame_total` + its source) and the
   * stamp of the detections it stored, which the next click save echoes.
   */
  const noteGenerateReply = useCallback((data: Record<string, unknown>) => {
    const viewCount = readFrameTotal(data, 'generate_model');
    const stamp = readDetectionStamp(data.detection_stamp, 'generate_model');
    setBackendViewCount(viewCount);
    setDetectionStamp(stamp);
    // The generate detected and stored a new set: clicks are made on it from here.
    setRedetect(null);
  }, []);

  /**
   * Take the stamp a click save answered, only over the stamp the save was sent with: a detect
   * or restore that answered meanwhile holds the newer set.
   */
  const noteSavedStamp = useCallback((sent: string | null, answered: string | null) => {
    setDetectionStamp((held) => (held === sent ? answered : held));
  }, []);

  /**
   * The count a blank n_views resolves to: the backend's last resolution, else what
   * validation found when every camera agrees. The validation fallback is labelled by the
   * format, since validate counts .set entries / .cine frames for containers.
   */
  const autoViewCount = useMemo((): ViewCount | null => {
    if (nViews != null) return null;
    if (backendViewCount) return backendViewCount;
    if (!validation || validating) return null;
    const counts = cameras.map(c => validation.cameras[c]?.found_count ?? 0);
    if (counts.some(n => n <= 0 || n !== counts[0])) return null;
    const source = imageType === 'lavision_set' ? '.set index' : imageType === 'cine' ? '.cine header' : 'files';
    return { n: counts[0], source };
  }, [nViews, backendViewCount, validation, validating, cameras, imageType]);

  /** One diagnosis entry per validated camera, for `<SourceDiagnosis>`. */
  const diagnosis = useMemo((): DiagnosisEntry[] => {
    if (!validation) return [];
    return cameras.filter(cam => validation.cameras[cam]).map(cam => {
      const { found, suggestions, streams, warnings } = validation.cameras[cam];
      return { label: `Camera ${cam}`, found, suggestions, streams, warnings };
    });
  }, [validation, cameras]);

  // ---------- Camera selection invariants ----------
  useEffect(() => {
    if (mode !== 'mono') return;
    if (camera != null && cameraOptions.length > 0 && !cameraOptions.includes(camera)) setCamera(cameraOptions[0]);
  }, [mode, cameraOptions, camera]);

  useEffect(() => {
    if (mode !== 'pair' || cameraOptions.length < 2 || cam1 == null || cam2 == null) return;
    if (!cameraOptions.includes(cam1)) setCam1(cameraOptions[0]);
    if (!cameraOptions.includes(cam2)) setCam2(cameraOptions[1]);
    if (cam1 === cam2) {
      const other = cameraOptions.filter(c => c !== cam1);
      if (other.length > 0) setCam2(other[0]);
    }
  }, [mode, cameraOptions, cam1, cam2]);

  useEffect(() => {
    if (mode === 'pair' && cam1 != null && activeCam !== cam1 && activeCam !== cam2) setActiveCam(cam1);
  }, [mode, activeCam, cam1, cam2]);

  // ---------- Source path box: the selected source's entry of calibration_sources ----------
  // Functional update: a pick writes the text and then the path in one event.
  const setSourcePath = useCallback((path: string) => {
    setCalibrationSources(prev => withSourceAt(prev, sourcePathIdx, path));
  }, [sourcePathIdx]);

  // ---------- Silent fill of a committed source path (`commitCalibrationPath`) ----------
  // The lines and the commit chain are held above the tabs, so a fill that ends after a tab
  // switch still shows its line on return.
  const fillLines = useCalibrationFill();

  /**
   * A picked path, or a typed path the user left: save it, then (when it changed) detect
   * `detectPath` and write the fill through `applyCalibrationSuggestion`. Saves are held from
   * the path save until the commit settles, as for an applied suggestion.
   */
  const commitSourcePath = useCallback(async (kind: CommitKind, raw: string, detectPath: string) => {
    const path = sanitizePath(raw);
    setSourcePath(path);
    // An unloaded list must never be saved over the server's.
    const serverSources = (): string[] => {
      if (!sourcesLoadedRef.current || savedSourcesRef.current === null) {
        throw new Error('the calibration sources did not load; reload the page');
      }
      return JSON.parse(savedSourcesRef.current);
    };
    // In order: a pending settings save resolves its folder by index, so it lands before the
    // source list can move the index to another folder.
    const flushSaves = async () => {
      await settingsSave.flush();
      await sourcesSave.flush();
    };
    const idx = sourcePathIdx;
    const result = await commitCalibrationPath(fillLines, kind, path, detectPath, idx, {
      savedPath: (i) => (sourcesLoadedRef.current && savedSourcesRef.current !== null
        ? JSON.parse(savedSourcesRef.current)[i] : undefined),
      serverSources,
      hold: async () => {
        applyingRef.current = true;
        await flushSaves();
      },
      release: () => {
        applyingRef.current = false;
        setApplySettled(n => n + 1);
      },
      saveSources: async (sources) => { await saveSources(sources, idx, true); },
      applyTarget: { refetchConfig, beforeWrite: flushSaves, reload: reloadSource, noteSettingsAnswer },
    });
    // A fill re-validates through its reload; otherwise the form now holds the saved path's settings.
    if (result === 'not_filled') void validateRef.current();
  }, [sourcePathIdx, setSourcePath, settingsSave, sourcesSave, saveSources, refetchConfig, reloadSource, fillLines,
      noteSettingsAnswer]);

  const pickSourcePath = useCallback((path: string, detectPath: string) => {
    void commitSourcePath('pick', path, detectPath);
  }, [commitSourcePath]);
  const leaveSourcePath = useCallback((path: string) => { void commitSourcePath('blur', path, path); }, [commitSourcePath]);

  /** Apply the camera change held back from this source's fill (it also changes Setup). */
  const applyDetectedCameras = useCallback(async (apply: SuggestionApply) => {
    await applySuggestion(apply);
    fillLines.camerasApplied(sourcePathIdx);
  }, [applySuggestion, fillLines, sourcePathIdx]);
  const sourceLine = fillLines.view(sourcePathIdx, calibrationSources[sourcePathIdx] ?? '');

  // ---------- Number of views ----------
  /** Set the view count; typed depths follow it, since the settings hold one depth per view. */
  const setViewCount = useCallback((text: string) => {
    setNumImages(text);
    const n = positiveIntOrNull(text);
    if (n !== null) setDepthsMm((held) => (held === null ? held : depthsFor(held, n)));
  }, []);

  // ---------- Camera subfolders: addressed by camera number (backend reads subfolders[camera-1]) ----------
  const setSubfolderFor = useCallback((cam: number, value: string) => {
    setCameraSubfolders(prev => {
      const next = [...prev];
      while (next.length < cam) next.push('');
      next[cam - 1] = value;
      return next;
    });
  }, []);

  // ---------- Changed since generate ----------
  const changedSinceGenerate = useMemo((): string[] => {
    // A generate reply carries no geometry; the saved record, reloaded at once, does (loadModel
    // requires it), so there is nothing to compare until it lands.
    if (!modelData || !('geometry' in modelData)) return [];
    const geo = modelData.geometry as Record<string, unknown>;
    const diff = [...boardGeometryDiff(board, geo), ...adapterRef.current.geometryDiff(geo)];
    if (geo.datum_frame != null && Number(geo.datum_frame) !== datumFrame) diff.push('datum frame');
    if (modelData?.n_views != null && nViews != null && Number(modelData.n_views) !== nViews) diff.push('number of images');
    return diff;
    // adapter.methods carries the tab fields geometryDiff reads.
  }, [modelData, board, datumFrame, nViews, adapter.methods]);

  // ---------- Apply (persistent job) ----------
  const jobs = useCalibrationJobs();
  const calibrationSource = calibrationSources[sourcePathIdx] ?? '';
  const applyFamily: CalibrationJobFamily = useMemo(() => ({
    method,
    sourcePathIdx,
    calibrationSource,
    cameras: mode === 'mono' ? [] : cameras,
  }), [method, mode, sourcePathIdx, calibrationSource, cameras]);
  const applyJobs = jobs.jobsFor(applyFamily);

  /**
   * Apply the saved model to `datasets` (indices into `paths.base_paths`). Always sent as an
   * explicit `active_paths`, so the request states what it applies to.
   */
  const startApply = useCallback(async (typeName: string, datasets: number[]) => {
    const sorted = [...datasets].sort((a, b) => a - b);
    await jobs.startApply({ ...applyFamily, datasets: sorted }, {
      method, source_path_idx: sourcePathIdx,
      ...(mode === 'pair' ? { camera_pair: cameras, interpolator } : {}),
      type_name: typeName,
      active_paths: sorted,
    }, postSettled);
  }, [jobs, applyFamily, method, mode, sourcePathIdx, cameras, interpolator, postSettled]);

  const cancelApply = useCallback((job: CalibrationFamilyJob) => jobs.cancelApply(job), [jobs]);

  // ---------- Stored clicks the tab shows ----------
  // A joint rig's datum click record is shown on the camera and image it was clicked on (which
  // may no longer be the datum camera or the Datum view: that mismatch is refused, never moved).
  const jointDatum = jointInputs?.datumClicks ?? null;
  const shownStoredClicks = useMemo((): StoredClicks => {
    if (!multiCamera) return storedClicks;
    if (jointDatum == null) return {};
    return { [String(jointDatum.camera)]: { [String(jointDatum.frame)]: jointDatum.record } };
  }, [multiCamera, storedClicks, jointDatum]);

  return {
    // selection
    method, sourcePathIdx, setSourcePathIdx, camera, setCamera, cam1, setCam1, cam2, setCam2,
    activeCam, setActiveCam, cameras, cameraOptions, cameraBody, multiCamera,
    // form (blank until formReady)
    formReady,
    imageFormat, setImageFormat, imageType, setImageType, numImages, setNumImages: setViewCount,
    zeroBasedIndexing, setZeroBasedIndexing,
    calibrationSources, setSourcePath, pickSourcePath, leaveSourcePath, sourceLine, applyDetectedCameras,
    loadedSourcePath,
    useCameraSubfolders, setUseCameraSubfolders,
    cameraSubfolders, setCameraSubfolders, setSubfolderFor,
    depthsMm, setDepthsMm, datumFrame, setDatumFrame, interpolator, setInterpolator, pivType, setPivType,
    board, setBoard, fixK2, setFixK2, distortionModel, setDistortionModel, skippedRecords,
    nViews, frameCount, autoViewCount, autoViewCountText: autoViewCountText(autoViewCount), noteGenerateReply,
    // status
    configLoaded, sourceEpoch,
    // Every load that failed, each its own sentence: one never hides another.
    loadError: [sourcesError, settingsError, modelLoadError, jointInputsError].filter(Boolean).join(' ') || null,
    validation, validating, validateImages, viewerRefreshKey, diagnosis, applySuggestion,
    cameraIdentities: validation?.cameraIdentities ?? NO_IDENTITIES,
    modelData, figuresUnwritten, beginGenerate, setGeneratedModel, isGenerateCurrent, loadedWorldFrame,
    storedClicks: shownStoredClicks, storedOriginMm, jointModel, jointInputs, postSettled,
    modelLoading, loadModel, changedSinceGenerate,
    detections, views, jointResolve, detectionsStale, detectError, setDetectError, detecting, detectJob, showOverlay, setShowOverlay,
    detectionStamp, noteSavedStamp, fitViewCounts, redetect, noteRedetect: setRedetect,
    // A tab's own datum detect (for snapping) reports its `clicks_ignored` here too.
    clicksIgnored, noteClicksIgnored: setClicksIgnored,
    withDetections, restoreDetections, detectAllViews,
    // apply
    applyJobs, applyRunning: applyJobs.some(j => isApplyJobActive(j.status)),
    startApply, cancelApply,
  };
}

export type CalibrationCore = ReturnType<typeof useCalibrationCore>;
