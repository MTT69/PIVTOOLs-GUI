import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage, fetchJson, postJson, saveErrorText } from '@/lib/api';
import { fetchCalibrationSources } from '@/lib/configBody';
import { retrySource, settingsFilePointer } from '@/lib/settingsFileRefusal';
import { useCalibrationFailure, useNoteSettingsAnswer, useShowSettingsRefusal } from '@/contexts/SettingsRefusalContext';
import { isApplyJobActive } from '@/lib/applyJob';
import { DiagnosisEntry, SuggestionApply, parseDiagnosis } from '@/lib/sourceDiagnosis';
import { CommitKind } from '@/lib/sourceFill';
import { sanitizePath, withSourceAt } from '@/lib/sourcePath';
import { NO_IDENTITIES } from '@/lib/cameraIdentity';
import { CalibrationJobFamily, useCalibrationJobs } from '@/contexts/CalibrationJobContext';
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
import { type BoardBlock, boardBackend, boardGeometryDiff, readBoardBlock } from '@/lib/calibrationBoard';
import { type Pixel, type StoredClicks, type ViewState, type WorldFramePayload, readViewStatus } from '@/lib/calibrationClicks';
import {
  RefusedField, putBack, putBackChoice, putBackNumber, putBackNumberText, putBackRefusedSave, putBackThroughLoader,
  restoreFields, storedFlag, storedText, storedTextList,
} from './refusedSave';
import {
  CalibrationValidation,
  CameraValidationResult,
  DetectionsByCamera,
  FrameDetection,
  ModelData,
  SidecarSettings,
  INTERPOLATORS,
  Interpolator,
  PIV_TYPES,
  PivType,
  ViewCount,
  autoViewCountText,
  calibrationIdentities,
  emptyValidation,
  loadedNumberText,
  numOrNull,
  positiveIntOrNull,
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

/** A required settings value as the form holds it; the schema refuses a file without it. */
function required<T>(value: T | undefined, key: string): T {
  if (value === undefined) throw new Error(`settings.yaml ${key} is missing: the settings file holds no value for it`);
  return value;
}

/** A required whole number of the settings file (a camera, a 1-based frame). */
function wholeOf(value: unknown, key: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`settings.yaml ${key} is ${JSON.stringify(value)}, not a whole number`);
  }
  return value;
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

/** One camera's views of a detect or restore reply (`by_camera[cam].frames`): overlay points and statuses. */
function readCameraViews(byCamera: unknown, camera: number, where: string): {
  overlay: Record<number, FrameDetection>;
  views: ViewState[];
} {
  const frames = (byCamera as Record<string, { frames?: Record<string, Record<string, unknown>> }> | null)?.[String(camera)]?.frames;
  if (!frames) throw new Error(`${where}: the reply has no views for camera ${camera}`);
  const overlay: Record<number, FrameDetection> = {};
  const views: ViewState[] = [];
  for (const [f, payload] of Object.entries(frames)) {
    const frame = Number(f);
    views.push(readViewState(payload, camera, frame, where));
    // A view that is not ok carries no points.
    const points = payload.image_points as [number, number][];
    if (points.length > 0) {
      overlay[frame] = { grid_points: points, grid_indices: payload.grid_indices as [number, number][] };
    }
  }
  views.sort((a, b) => a.frame - b.frame);
  return { overlay, views };
}

/** A required true/false of the settings file. */
function flagOf(value: unknown, key: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`settings.yaml ${key} is ${JSON.stringify(value)}, not true or false`);
  return value;
}

/** A required choice of the settings file. */
function choiceOf<T extends string>(value: unknown, key: string, choices: readonly T[]): T {
  const found = choices.find((c) => c === value);
  if (found === undefined) throw new Error(`settings.yaml ${key} is ${JSON.stringify(value)}, not one of ${choices.join(', ')}`);
  return found;
}

/**
 * The shared skeleton of the Planar (mono) and Stereo (pair) tabs. A mono tab is the one-camera
 * case of a pair tab, so state that is per camera (validation, detections) is keyed by camera
 * number. Every request names the tab's method (`planar` or `stereo`); the board is the
 * settings file's `board` block, which the core holds and saves whole.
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
  const cameras = useMemo((): number[] => {
    if (mode === 'mono') return camera == null ? [] : [camera];
    return cam1 == null || cam2 == null ? [] : [cam1, cam2];
  }, [mode, camera, cam1, cam2]);
  const camerasKey = cameras.join(',');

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
  const [dt, setDt] = useState('');
  const [datumFrame, setDatumFrame] = useState<number | null>(null);
  const [interpolator, setInterpolator] = useState<Interpolator | null>(null);
  const [pivType, setPivType] = useState<PivType | null>(null);
  // The source's board block (null: none chosen yet), shared by the Planar and Stereo tabs.
  const [board, setBoard] = useState<BoardBlock | null>(null);
  // fit.fix_k2: pin the r^4 radial term of a pinhole fit of fewer than FEW_VIEW_LIMIT views.
  const [fixK2, setFixK2] = useState<boolean | null>(null);
  // Model records a seeded (not yet saved) settings form could not read, one line each.
  const [skippedRecords, setSkippedRecords] = useState<string[]>([]);

  // ---------- Status ----------
  const [configLoaded, setConfigLoaded] = useState(false);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  // A refused settings.yaml goes to the panel above the tabs, until its source reads cleanly.
  const noteSettingsAnswer = useNoteSettingsAnswer();
  const calibrationFailure = useCalibrationFailure();
  const [validation, setValidation] = useState<CalibrationValidation | null>(null);
  const [validating, setValidating] = useState(false);
  const [viewerRefreshKey, setViewerRefreshKey] = useState('');
  const [modelData, setModelData] = useState<ModelData | null>(null);
  // The saved model's world frame (null without a model).
  const [loadedWorldFrame, setLoadedWorldFrame] = useState<WorldFramePayload | null>(null);
  // The click records stored in the model folder, by camera and view (kept after a model delete).
  const [storedClicks, setStoredClicks] = useState<StoredClicks>({});
  // The world X, Y (mm) typed for the origin of a datum without clicks (inputs.mat), or null.
  const [storedOriginMm, setStoredOriginMm] = useState<Pixel | null>(null);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [detections, setDetections] = useState<DetectionsByCamera>({});
  // Each detected view's status (ok, needs clicks, refused) with its reason, by camera then view.
  const [views, setViews] = useState<ViewState[]>([]);
  const [detectionsStale, setDetectionsStale] = useState<string | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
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
  const loadedSourcePathRef = useRef('');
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
  const detectionsSeq = useRequestSeq();
  // A generate is issued under one selection; its response must not paint another.
  const generateSeq = useRequestSeq();
  const settingsSave = useDebouncedTask(SAVE_DEBOUNCE_MS);
  const sourcesSave = useDebouncedTask(SAVE_DEBOUNCE_MS);

  const nViews = positiveIntOrNull(numImages);
  const frameCount: number | null = nViews
    ?? (validation && validation.matching_count > 0 ? validation.matching_count : null);
  const boardKey = JSON.stringify(board);
  // The flat detection routes serve a dot or ChArUco board; a stepped board has its own routes.
  const withDetections = board != null && boardBackend(board) !== 'stepped';

  // Identity of everything a detection depends on; a response issued under another
  // identity belongs to a different selection and is dropped.
  const detectContext = `${sourcePathIdx}|${camerasKey}|${boardKey}|${imageFormat}|${imageType}|${zeroBasedIndexing}|${viewerRefreshKey}`;
  const detectContextRef = useRef(detectContext);
  detectContextRef.current = detectContext;

  // ---------- Settings payload (what the sidecar save writes) ----------
  // Only read once the form is hydrated (the save waits for it), so no field is null then.
  const settingsPayload = useMemo(() => JSON.stringify({
    image: {
      image_format: imageFormat === '' ? null : imageFormat,
      image_type: imageType === '' ? null : imageType,
      n_views: nViews,
      zero_based_indexing: zeroBasedIndexing,
      use_camera_subfolders: useCameraSubfolders,
      camera_subfolders: cameraSubfolders,
    },
    rig: mode === 'mono'
      ? { camera, dt: numOrNull(dt), datum_frame: datumFrame, piv_type: pivType }
      : { camera_pair: [cam1, cam2], dt: numOrNull(dt), datum_frame: datumFrame, interpolator, piv_type: pivType },
    fit: { fix_k2: fixK2 },
    board,
    methods: adapter.methods,
  }), [imageFormat, imageType, nViews, zeroBasedIndexing, useCameraSubfolders, cameraSubfolders, mode, camera,
      cam1, cam2, dt, datumFrame, interpolator, pivType, fixK2, board, adapter.methods]);

  // ---------- Hydration ----------
  const applySettings = useCallback((s: SidecarSettings) => {
    // Read every field first: a stored value the form cannot hold fails the load before any
    // field changes. The tab's own fields hydrate first for the same reason.
    const img = required(s.image, 'image');
    const rig = required(s.rig, 'rig');
    const fit = required(s.fit, 'fit');
    const nViewsText = loadedNumberText(img.n_views, 'image.n_views');
    const dtText = loadedNumberText(rig.dt, 'rig.dt');
    const format = required(img.image_format, 'image.image_format');
    const type = required(img.image_type, 'image.image_type');
    const zeroBased = flagOf(img.zero_based_indexing, 'image.zero_based_indexing');
    const useSubfolders = flagOf(img.use_camera_subfolders, 'image.use_camera_subfolders');
    const subfolders = required(img.camera_subfolders, 'image.camera_subfolders');
    const datum = wholeOf(rig.datum_frame, 'rig.datum_frame');
    const piv = choiceOf(rig.piv_type, 'rig.piv_type', PIV_TYPES);
    const loadedBoard = readBoardBlock(required(s.board, 'board'));
    const k2 = flagOf(fit.fix_k2, 'fit.fix_k2');
    const mono = mode === 'mono' ? wholeOf(rig.camera, 'rig.camera') : null;
    const pair = required(rig.camera_pair, 'rig.camera_pair');
    const interp = mode === 'pair' ? choiceOf(rig.interpolator, 'rig.interpolator', INTERPOLATORS) : null;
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
    setDt(dtText);
    setDatumFrame(datum);
    setPivType(piv);
    setBoard(loadedBoard);
    setFixK2(k2);
    if (mode === 'mono') {
      setCamera(mono);
    } else {
      const first = wholeOf(pair[0], 'rig.camera_pair[0]');
      setCam1(first);
      setCam2(wholeOf(pair[1], 'rig.camera_pair[1]'));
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
      if (!data.settings) {
        setSettingsError(`Failed to load calibration settings: ${data.error ?? 'no settings in response'}`);
        return null;
      }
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
      return data.settings as SidecarSettings;
    } catch (e) {
      if (!settingsSeq.isCurrent(token)) return null;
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
    let cams = cameras;
    if (rig && mode === 'pair' && Array.isArray(rig.camera_pair)) cams = [rig.camera_pair[0], rig.camera_pair[1]];
    if (rig && mode === 'mono' && rig.camera != null) cams = [rig.camera];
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
      // Views are paired by index, so with n_views left blank unequal per-camera counts are
      // an error (same rule as the backend's pair count), never the smaller of the two.
      const counts = results.map(r => r.found_count);
      const countMismatch = mode === 'pair' && effNViews == null && results.every(r => r.valid)
        && counts.some(n => n !== counts[0]);
      const ids = calibrationIdentities(results);
      const result: CalibrationValidation = {
        valid: results.every(r => r.valid) && !countMismatch && ids.error === undefined,
        cameras: byCam,
        matching_count: countMismatch ? 0 : Math.min(...counts),
        error: countMismatch
          ? `Camera ${cams[0]} has ${counts[0]} views, camera ${cams[1]} has ${counts[1]} -- `
            + 'calibration pairs views by index, so the counts must match'
          : results.find(r => r.error)?.error ?? ids.error,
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
      mode, cameras, sourcePathIdx, calibrationSources, cameraOptions, calibrationFailure]);
  const validateRef = useRef(validateImages);
  validateRef.current = validateImages;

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
      const s = await loadSettings(0);
      loadedSourcePathRef.current = sources[0] ?? '';
      configLoadedRef.current = true;
      setConfigLoaded(true);
      void validateRef.current(s);
    };
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- Source switch: flush the old source's pending save, hydrate the new one ----------
  useEffect(() => {
    if (!configLoadedRef.current) return;
    settingsSave.flush();
    loadedSourcePathRef.current = calibrationSources[sourcePathIdx] ?? '';
    void (async () => {
      const s = await loadSettings(sourcePathIdx);
      void validateRef.current(s);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcePathIdx]);

  // ---------- Model / detections context changes ----------
  useEffect(() => {
    if (!configLoadedRef.current) return;
    setSourceEpoch(e => e + 1);
  }, [sourcePathIdx, camerasKey]);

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
      'rig.dt': (f) => putBackNumberText(setDt, f),
      'rig.datum_frame': (f) => putBackNumber(setDatumFrame, f),
      'rig.interpolator': (f) => putBackChoice(setInterpolator, f, INTERPOLATORS),
      'rig.piv_type': (f) => putBackChoice(setPivType, f, PIV_TYPES),
      'fit.fix_k2': (f) => putBack<boolean | null>(setFixK2, f.sent as boolean, storedFlag(f)),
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
    // The board and method settings the file held before this save: the routes read them from the
    // file (which board detects, which model type loads), so a saved change of either reloads the
    // model and the detections.
    const routeSettings = (s: { board?: unknown; methods?: unknown }) => JSON.stringify([s.board, s.methods]);
    const routeBefore = savedPayloadRef.current === null ? null : routeSettings(JSON.parse(savedPayloadRef.current));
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
        if (gen === hydrationGenRef.current && routeSettings(sent) !== routeBefore) setSourceEpoch(e => e + 1);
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
    loadedSourcePathRef.current = path;
    const s = await loadSettings(idx);
    setSourceEpoch(e => e + 1);
    return s;
  }, [loadSettings]);

  // ---------- Retry of a refused settings.yaml (the panel above the tabs) ----------
  // Lands a pending save, then reads the selected source again in place, as a source switch does.
  const retrySettings = useCallback(() => {
    const idx = sourcePathIdx;
    void retrySource(settingsSave.flush, async () => {
      const s = await rehydrateSource(idx, calibrationSources[idx] ?? '');
      void validateRef.current(s);
    });
  }, [sourcePathIdx, calibrationSources, settingsSave, rehydrateSource]);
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
      if (loadedSourcePathRef.current !== loadedBefore) void validateRef.current(s);
    });
  }, [calibrationSources, sourcePathIdx, sourcesSave, saveSources, applySettled]);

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
    void validateRef.current(revalidateSettingsRef.current);
  }, [revalidateTick]);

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
    : mode === 'mono'
      ? `/backend/calibration/model?method=${method}&stereo=0&camera=${cameras[0]}&source_path_idx=${sourcePathIdx}`
      : `/backend/calibration/model?method=${method}&stereo=1&camera_pair=${cameras.join(',')}&source_path_idx=${sourcePathIdx}`;
  const loadModel = useCallback(async (): Promise<ModelData | null> => {
    const idx = sourcePathIdx;
    const token = modelSeq.next();
    setModelLoadError(null);
    if (modelUrl == null) {
      setModelData(null);
      setLoadedWorldFrame(null);
      setStoredClicks({});
      setStoredOriginMm(null);
      setModelLoading(false);
      return null;
    }
    setModelLoading(true);
    try {
      const data = await fetchJson(modelUrl);
      if (!modelSeq.isCurrent(token)) return null;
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
      if (!data.clicks || typeof data.clicks !== 'object') {
        throw new Error('the model reply carries no clicks');
      }
      setStoredClicks(data.clicks as StoredClicks);
      setStoredOriginMm((data.origin_mm ?? null) as Pixel | null);
      setModelData(data.exists ? data : null);
      setLoadedWorldFrame(data.exists ? (data.world_frame as WorldFramePayload) : null);
      return data.exists ? data : null;
    } catch (e) {
      if (!modelSeq.isCurrent(token)) return null;
      setModelData(null);
      setModelLoadError(`Failed to load model: ${calibrationFailure(idx, e)}`);
      return null;
    } finally {
      if (modelSeq.isCurrent(token)) setModelLoading(false);
    }
  }, [modelSeq, modelUrl, sourcePathIdx, calibrationFailure]);

  // Read at response time, so a generate that resolves after a selection change reloads the
  // model of the CURRENT selection, never the URL captured when the generate started.
  const loadModelRef = useRef(loadModel);
  loadModelRef.current = loadModel;

  /** Token for one generate; take it before the request is sent. */
  const beginGenerate = useCallback(() => generateSeq.next(), [generateSeq]);

  /**
   * Show a freshly generated model at once, then reload the saved record: generate responses
   * carry no stamped `geometry`/world frame, and the record is what Apply will use.
   * Returns false (and changes nothing) when the selection changed or a newer generate
   * started since `token` was taken: the response belongs to another selection.
   */
  const setGeneratedModel = useCallback((token: number, data: ModelData): boolean => {
    if (!generateSeq.isCurrent(token)) return false;
    setModelLoadError(null);
    setModelData(data);
    void loadModelRef.current();
    return true;
  }, [generateSeq]);

  /** Whether a generate token is still the current one (for the tab's own status updates). */
  const isGenerateCurrent = useCallback((token: number) => generateSeq.isCurrent(token), [generateSeq]);

  useEffect(() => {
    if (!configLoaded) return;
    setModelData(null);
    setDetections({});
    setViews([]);
    setDetectionsStale(null);
    setBackendViewCount(null);
    detectionsSeq.invalidate();
    generateSeq.invalidate();
    void loadModel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configLoaded, sourceEpoch]);

  // ---------- Stored detections ----------
  const detectionBody = useCallback(() => ({
    method,
    ...(mode === 'mono' ? { camera: cameras[0] } : { stereo: true, camera_pair: cameras }),
    source_path_idx: sourcePathIdx, image_format: imageFormat, image_type: imageType,
    frame_total: nViews,
  }), [method, mode, cameras, sourcePathIdx, imageFormat, imageType, nViews]);

  /** Put one detect or restore reply's views of every camera into the overlay and the status list. */
  const takeViews = useCallback((byCamera: unknown, where: string) => {
    const overlay: DetectionsByCamera = {};
    const statuses: ViewState[] = [];
    for (const cam of cameras) {
      const read = readCameraViews(byCamera, cam, where);
      overlay[cam] = read.overlay;
      statuses.push(...read.views);
    }
    setDetections(overlay);
    setViews(statuses);
  }, [cameras]);

  /**
   * Read the detections already stored in inputs.mat. The backend returns them only while
   * their det_key matches the current board, format and view count; stale points are never
   * drawn because Generate would refuse to reuse them.
   */
  const restoreDetections = useCallback(async () => {
    if (cameras.length === 0 || board == null) return;
    const token = detectionsSeq.next();
    const body = detectionBody();
    try {
      const data = await postJson('/backend/calibration/restore_detections', body);
      if (!detectionsSeq.isCurrent(token)) return;
      if (data.exists) setBackendViewCount({ n: data.frame_total, source: data.frame_total_source });
      if (data.exists && data.fresh) {
        takeViews(data.by_camera, 'restore_detections');
        setDetectionsStale(null);
        return;
      }
      setDetections({});
      setViews([]);
      setDetectionsStale(data.exists && !data.fresh
        ? `Saved detections were made with different settings (${data.stale_reason}). Detect again to refresh them.`
        : null);
      // Nothing to restore because the view count could not be resolved (e.g. unequal
      // per-camera counts): say why rather than show a silently blank overlay.
      if (!data.exists && data.error) setDetectError(data.error);
    } catch (e) {
      if (!detectionsSeq.isCurrent(token)) return;
      // A non-2xx here is a real fault (e.g. an unreadable inputs.mat), not "nothing saved".
      setDetections({});
      setViews([]);
      setDetectionsStale(null);
      setDetectError(`Could not read saved detections: ${calibrationFailure(body.source_path_idx, e)}`);
    }
  }, [cameras, board, detectionsSeq, detectionBody, takeViews, calibrationFailure]);

  // Overlay is valid only for the inputs that produced it. viewerRefreshKey is a dependency
  // on purpose: it folds in the source path (in-place edits) and orders the probe after the
  // debounced save, since the backend resolves the source by index. sourceEpoch re-reads after
  // a board change has been saved.
  useEffect(() => {
    if (!configLoaded || !withDetections) return;
    setDetections({});
    setViews([]);
    setDetectError(null);
    const t = setTimeout(() => { void restoreDetections(); }, RESTORE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [configLoaded, withDetections, restoreDetections, viewerRefreshKey, sourceEpoch]);

  /** Detect the board on one frame of one camera and merge it into the overlay. */
  const detectFrame = useCallback(async (frame: number, cam: number) => {
    const context = detectContextRef.current;
    try {
      const data = await postJson('/backend/calibration/detect_frame', {
        method, camera: cam, source_path_idx: sourcePathIdx, frame, image_format: imageFormat, image_type: imageType,
      });
      if (detectContextRef.current !== context) return;
      if (!data.success) {
        setDetectError(data.error || `No board detected on camera ${cam}, view ${frame}`);
        return;
      }
      const view = readViewState(data, cam, frame, 'detect_frame');
      setDetections(prev => ({
        ...prev,
        [cam]: { ...(prev[cam] ?? {}), [frame]: { grid_points: data.image_points, grid_indices: data.grid_indices } },
      }));
      setViews(prev => [...prev.filter(v => v.camera !== cam || v.frame !== frame), view]
        .sort((a, b) => a.camera - b.camera || a.frame - b.frame));
      setDetectError(null);
    } catch (e) {
      if (detectContextRef.current !== context) return;
      setDetectError(`Detection failed on camera ${cam}, view ${frame}: ${calibrationFailure(sourcePathIdx, e)}`);
    }
  }, [method, sourcePathIdx, imageFormat, imageType, calibrationFailure]);

  /** Detect every view of every camera in one round-trip; replaces the overlay. */
  const detectAllViews = useCallback(async () => {
    const token = detectionsSeq.next();
    setDetecting(true);
    setDetections({});
    setViews([]);
    const body = detectionBody();
    try {
      const data = await postJson('/backend/calibration/detect_views', body);
      if (!detectionsSeq.isCurrent(token)) return;
      if (!data.success) {
        setDetectError(data.error || 'Detection failed');
        return;
      }
      setBackendViewCount({ n: data.frame_total, source: data.frame_total_source });
      takeViews(data.by_camera, 'detect_views');
      setDetectionsStale(null);
      const errs: string[] = [];
      for (const cam of cameras) {
        if (data.by_camera?.[String(cam)]?.n_detected === 0) errs.push(`No board detected on camera ${cam}`);
      }
      // The backend persists these for Generate; say so when it could not.
      if (!data.persisted) errs.push(`Detected, but not saved for Generate: ${data.persist_skipped}`);
      setDetectError(errs.length ? errs.join('; ') : null);
    } catch (e) {
      if (!detectionsSeq.isCurrent(token)) return;
      setDetectError(`Detection failed: ${calibrationFailure(body.source_path_idx, e)}`);
    } finally {
      if (detectionsSeq.isCurrent(token)) setDetecting(false);
    }
  }, [detectionsSeq, detectionBody, takeViews, cameras, calibrationFailure]);

  /** Record the view count a generate response resolved (`frame_total` + its source). */
  const noteViewCount = useCallback((data: { frame_total: number; frame_total_source: string }) => {
    setBackendViewCount({ n: data.frame_total, source: data.frame_total_source });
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
    const geo = modelData?.geometry;
    if (!geo || typeof geo !== 'object') return [];
    const diff = [...boardGeometryDiff(board, geo), ...adapterRef.current.geometryDiff(geo)];
    if (geo.datum_frame != null && Number(geo.datum_frame) !== datumFrame) diff.push('datum frame');
    if (modelData?.n_views != null && nViews != null && Number(modelData.n_views) !== nViews) diff.push('number of images');
    return diff;
    // adapter.methods carries the tab fields geometryDiff reads.
  }, [modelData, board, datumFrame, nViews, adapter.methods]);

  // ---------- Apply (persistent job) ----------
  const jobs = useCalibrationJobs();
  const applyFamily: CalibrationJobFamily = useMemo(() => ({
    method,
    sourcePathIdx,
    cameras: mode === 'mono' ? [] : cameras,
  }), [method, mode, sourcePathIdx, cameras]);
  const applyJobs = jobs.jobsFor(applyFamily);

  /**
   * Apply the saved model to `datasets` (indices into `paths.base_paths`). Always sent as an
   * explicit `active_paths`, so the request states what it applies to.
   */
  const startApply = useCallback(async (typeName: string, datasets: number[]) => {
    const dtVal = numOrNull(dt);
    const sorted = [...datasets].sort((a, b) => a - b);
    await jobs.startApply({ ...applyFamily, datasets: sorted }, {
      method, stereo: mode === 'pair', source_path_idx: sourcePathIdx,
      ...(mode === 'pair' ? { camera_pair: cameras, interpolator } : {}),
      type_name: typeName,
      // Empty dt is omitted: apply falls back to the model-stamped dt.
      ...(dtVal != null ? { dt: dtVal } : {}),
      active_paths: sorted,
    });
  }, [jobs, applyFamily, method, mode, sourcePathIdx, cameras, interpolator, dt]);

  const cancelApply = useCallback(
    (datasets: number[]) => jobs.cancelApply({ ...applyFamily, datasets }), [jobs, applyFamily]);

  return {
    // selection
    method, sourcePathIdx, setSourcePathIdx, camera, setCamera, cam1, setCam1, cam2, setCam2,
    activeCam, setActiveCam, cameras, cameraOptions,
    // form (blank until formReady)
    formReady: hydrationTick > 0,
    imageFormat, setImageFormat, imageType, setImageType, numImages, setNumImages,
    zeroBasedIndexing, setZeroBasedIndexing,
    calibrationSources, setSourcePath, pickSourcePath, leaveSourcePath, sourceLine, applyDetectedCameras,
    useCameraSubfolders, setUseCameraSubfolders,
    cameraSubfolders, setCameraSubfolders, setSubfolderFor,
    dt, setDt, datumFrame, setDatumFrame, interpolator, setInterpolator, pivType, setPivType,
    board, setBoard, fixK2, setFixK2, skippedRecords,
    nViews, frameCount, autoViewCount, autoViewCountText: autoViewCountText(autoViewCount), noteViewCount,
    // status
    configLoaded, sourceEpoch,
    loadError: sourcesError ?? settingsError ?? modelLoadError,
    validation, validating, validateImages, viewerRefreshKey, diagnosis, applySuggestion,
    cameraIdentities: validation?.cameraIdentities ?? NO_IDENTITIES,
    modelData, beginGenerate, setGeneratedModel, isGenerateCurrent, loadedWorldFrame, storedClicks, storedOriginMm,
    modelLoading, loadModel, changedSinceGenerate,
    detections, views, detectionsStale, detectError, setDetectError, detecting, showOverlay, setShowOverlay,
    withDetections, restoreDetections, detectFrame, detectAllViews,
    // apply
    applyJobs, applyRunning: applyJobs.some(j => isApplyJobActive(j.status)),
    startApply, cancelApply,
  };
}

export type CalibrationCore = ReturnType<typeof useCalibrationCore>;
