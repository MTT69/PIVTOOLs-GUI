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
  SavedWorldFrame,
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

/**
 * What a board contributes to the shared core. Callbacks are read through a ref, so they may
 * be fresh closures every render; `methods` and `boardParams` are compared by value.
 */
/** The settings the unmount flush names in its failure toast (the tab's error line is gone by then). */
const SETTINGS_SETTING = 'Calibration settings';
const SOURCES_SETTING = 'Calibration sources';
/** The settings section a board's own fields live under (`BoardAdapter.methods`). */
const BOARD_SECTION = 'methods';

export interface BoardAdapter {
  /** Backend `board` key. */
  board: 'dotboard' | 'charuco' | 'stepped';
  /**
   * Hydrate the board's own state from a sidecar settings dict. Throws, before setting
   * anything, when a stored number is not a number (the load then fails and shows why).
   */
  readSettings: (s: SidecarSettings) => void;
  /** The `methods` blocks this tab persists (backend deep-merges them into the sidecar). */
  methods: Record<string, unknown>;
  /** Request-level board params: only fields the user set (empty fields are omitted). */
  boardParams: Record<string, unknown>;
  /** Human names of form fields that differ from a model's stamped `geometry`. */
  geometryDiff: (geometry: Record<string, unknown>) => string[];
}

export interface CalibrationCoreOptions {
  adapter: BoardAdapter;
  mode: CameraMode;
  cameraOptions: number[];
  /** Overlay detections via restore_detections / detect_views (false for stepped). */
  detections: boolean;
  /** Re-read config.yaml into the page, so `cameraOptions` follows a camera-count write. */
  refetchConfig: () => Promise<void>;
}

/**
 * The shared skeleton of every calibration tab (planar dotboard/ChArUco, stereo
 * dotboard/ChArUco/stepped). A mono tab is the one-camera case of a pair tab, so state that
 * is per camera (validation, detections) is keyed by camera number.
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
  adapter, mode, cameraOptions, detections: withDetections, refetchConfig,
}: CalibrationCoreOptions) {
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  // ---------- Selection ----------
  const [sourcePathIdx, setSourcePathIdx] = useState(0);
  const [camera, setCamera] = useState(1);
  const [cam1, setCam1] = useState(1);
  const [cam2, setCam2] = useState(2);
  const [activeCam, setActiveCam] = useState(1);
  const cameras = useMemo(() => (mode === 'mono' ? [camera] : [cam1, cam2]), [mode, camera, cam1, cam2]);
  const camerasKey = cameras.join(',');

  // ---------- Form (hydrated from the sidecar; initial values are placeholders only) ----------
  const [imageFormat, setImageFormat] = useState('');
  const [imageType, setImageType] = useState('standard');
  // '' = unset: the backend resolves the count (settings, then auto-detect).
  const [numImages, setNumImages] = useState('');
  // Sidecar image.zero_based_indexing: the first FILE is numbered 0 (frames stay 1-based).
  const [zeroBasedIndexing, setZeroBasedIndexing] = useState(false);
  const [calibrationSources, setCalibrationSources] = useState<string[]>([]);
  const [useCameraSubfolders, setUseCameraSubfolders] = useState(false);
  const [cameraSubfolders, setCameraSubfolders] = useState<string[]>([]);
  const [dt, setDt] = useState('');
  const [datumFrame, setDatumFrame] = useState(1);
  const [interpolator, setInterpolator] = useState<Interpolator>('lanczos');
  const [pivType, setPivType] = useState<PivType>('instantaneous');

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
  const [loadedWorldFrame, setLoadedWorldFrame] = useState<SavedWorldFrame | null>(null);
  // Pair mode: the second camera's saved picks (stereo dotboard labels cam2 by them).
  const [loadedWorldFrame2, setLoadedWorldFrame2] = useState<SavedWorldFrame | null>(null);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelLoadError, setModelLoadError] = useState<string | null>(null);
  const [detections, setDetections] = useState<DetectionsByCamera>({});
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

  const boardParamsKey = JSON.stringify(adapter.boardParams);
  const nViews = positiveIntOrNull(numImages);
  const frameCount: number | null = nViews
    ?? (validation && validation.matching_count > 0 ? validation.matching_count : null);

  // Identity of everything a detection depends on; a response issued under another
  // identity belongs to a different selection and is dropped.
  const detectContext = `${sourcePathIdx}|${camerasKey}|${boardParamsKey}|${imageFormat}|${imageType}|${zeroBasedIndexing}|${viewerRefreshKey}`;
  const detectContextRef = useRef(detectContext);
  detectContextRef.current = detectContext;

  // ---------- Settings payload (what the sidecar save writes) ----------
  const settingsPayload = useMemo(() => JSON.stringify({
    image: {
      image_format: imageFormat,
      image_type: imageType,
      n_views: nViews,
      zero_based_indexing: zeroBasedIndexing,
      use_camera_subfolders: useCameraSubfolders,
      camera_subfolders: cameraSubfolders,
    },
    rig: mode === 'mono'
      ? { camera, dt: numOrNull(dt), datum_frame: datumFrame, piv_type: pivType }
      : { camera_pair: [cam1, cam2], dt: numOrNull(dt), datum_frame: datumFrame, interpolator, piv_type: pivType },
    methods: adapter.methods,
  }), [imageFormat, imageType, nViews, zeroBasedIndexing, useCameraSubfolders, cameraSubfolders, mode, camera,
      cam1, cam2, dt, datumFrame, interpolator, pivType, adapter.methods]);

  // ---------- Hydration ----------
  const applySettings = useCallback((s: SidecarSettings) => {
    const img = s.image || {};
    const rig = s.rig || {};
    // Read first: a stored value that is not a number fails the load before any core field
    // changes. The board hydrates first for the same reason (its reader throws before it sets).
    const nViewsText = loadedNumberText(img.n_views, 'image.n_views');
    const dtText = loadedNumberText(rig.dt, 'rig.dt');
    adapterRef.current.readSettings(s);
    setImageFormat(img.image_format ?? '');
    if (img.image_type) setImageType(img.image_type);
    setNumImages(nViewsText);
    setZeroBasedIndexing(Boolean(img.zero_based_indexing));
    setUseCameraSubfolders(Boolean(img.use_camera_subfolders));
    setCameraSubfolders(Array.isArray(img.camera_subfolders) ? img.camera_subfolders : []);
    setDt(dtText);
    if (rig.datum_frame != null) setDatumFrame(Number(rig.datum_frame));
    if (rig.piv_type === 'instantaneous' || rig.piv_type === 'ensemble') setPivType(rig.piv_type);
    if (mode === 'pair') {
      if (rig.interpolator === 'cubic' || rig.interpolator === 'lanczos') setInterpolator(rig.interpolator);
      if (Array.isArray(rig.camera_pair) && rig.camera_pair.length >= 2) {
        setCam1(Number(rig.camera_pair[0]));
        setCam2(Number(rig.camera_pair[1]));
        setActiveCam(Number(rig.camera_pair[0]));
      }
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
      applySettings(data.settings);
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
    const effFormat = img?.image_format ?? imageFormat;
    const effType = img?.image_type ?? imageType;
    const effZeroBased = img?.zero_based_indexing ?? zeroBasedIndexing;
    const effUseSubfolders = img?.use_camera_subfolders ?? useCameraSubfolders;
    const effSubfolders = img?.camera_subfolders ?? cameraSubfolders;
    const effNViews = fromSettings ? (img?.n_views ?? null) : nViews;
    const pair = fromSettings?.rig?.camera_pair;
    const cams = mode === 'pair' && Array.isArray(pair) && pair.length >= 2
      ? [Number(pair[0]), Number(pair[1])]
      : cameras;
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
  // One restorer per field the save sends; the board's own fields go back through its loader.
  const restoreSent = useCallback((fields: RefusedField[]) => {
    const isBoardField = (f: RefusedField) => f.path.startsWith(`${BOARD_SECTION}.`);
    restoreFields(fields.filter((f) => !isBoardField(f)), {
      'image.image_format': (f) => putBack(setImageFormat, f.sent as string, storedText(f)),
      // A file holding no image type leaves the choice, as loading it does.
      'image.image_type': (f) => { if (f.stored != null) putBack(setImageType, f.sent as string, storedText(f)); },
      'image.n_views': (f) => putBackNumberText(setNumImages, f),
      'image.zero_based_indexing': (f) => putBack(setZeroBasedIndexing, f.sent as boolean, storedFlag(f)),
      'image.use_camera_subfolders': (f) => putBack(setUseCameraSubfolders, f.sent as boolean, storedFlag(f)),
      'image.camera_subfolders': (f) => putBack(setCameraSubfolders, f.sent as string[], storedTextList(f)),
      'rig.camera': (f) => putBackNumber(setCamera, f),
      'rig.camera_pair': (f) => {
        const stored = f.stored;
        if (stored == null) return;
        if (!Array.isArray(stored) || stored.length !== 2 || !stored.every((c) => typeof c === 'number')) {
          throw new Error(`settings.yaml rig.camera_pair is ${JSON.stringify(stored)}, not two camera numbers`);
        }
        const sent = f.sent as [number, number];
        putBack(setCam1, sent[0], stored[0]);
        putBack(setCam2, sent[1], stored[1]);
        // The shown camera follows its slot of the pair.
        setActiveCam((shown) => (shown === sent[0] ? stored[0] : shown === sent[1] ? stored[1] : shown));
      },
      'rig.dt': (f) => putBackNumberText(setDt, f),
      'rig.datum_frame': (f) => putBackNumber(setDatumFrame, f),
      'rig.interpolator': (f) => putBackChoice(setInterpolator, f, INTERPOLATORS),
      'rig.piv_type': (f) => putBackChoice(setPivType, f, PIV_TYPES),
    });
    putBackThroughLoader(fields.filter(isBoardField), BOARD_SECTION, adapterRef.current.methods,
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
        if (followUp) setSettingsError(null);
      } catch (e) {
        // Flushed on unmount the tab is gone, so its error line cannot show: a toast does.
        if (!followUp) {
          toastSaveError(SETTINGS_SETTING, saveErrorText(e));
          return;
        }
        // A refused change wrote nothing: the controls it sent go back to what the file holds.
        const putBackProblem = await putBackRefusedSave(e, {
          sourcePathIdx: idx, sent, isCurrent: () => gen === hydrationGenRef.current, restore: restoreSent,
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
  const modelUrl = mode === 'mono'
    ? `/backend/calibration/model?stereo=0&board=${adapter.board}&camera=${camera}&source_path_idx=${sourcePathIdx}`
    : `/backend/calibration/model?stereo=1&board=${adapter.board}&camera_pair=${cam1},${cam2}&source_path_idx=${sourcePathIdx}`;
  const loadModel = useCallback(async (): Promise<ModelData | null> => {
    const idx = sourcePathIdx;
    const token = modelSeq.next();
    setModelLoading(true);
    setModelLoadError(null);
    try {
      const data = await fetchJson(modelUrl);
      if (!modelSeq.isCurrent(token)) return null;
      // No model yet is the normal first-use state. The sidecar may still hold world-frame
      // picks (inputs.mat) so a deleted model can be re-solved without re-clicking.
      setModelData(data.exists ? data : null);
      setLoadedWorldFrame(data?.world_frame ?? null);
      setLoadedWorldFrame2(mode === 'pair' ? (data?.world_frame2 ?? null) : null);
      return data.exists ? data : null;
    } catch (e) {
      if (!modelSeq.isCurrent(token)) return null;
      setModelData(null);
      setModelLoadError(`Failed to load model: ${calibrationFailure(idx, e)}`);
      return null;
    } finally {
      if (modelSeq.isCurrent(token)) setModelLoading(false);
    }
  }, [modelSeq, modelUrl, mode, sourcePathIdx, calibrationFailure]);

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
    setDetectionsStale(null);
    setBackendViewCount(null);
    detectionsSeq.invalidate();
    generateSeq.invalidate();
    void loadModel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configLoaded, sourceEpoch]);

  // ---------- Stored detections ----------
  const detectionBody = useCallback(() => ({
    ...(mode === 'mono' ? { camera } : { stereo: true, camera_pair: [cam1, cam2] }),
    source_path_idx: sourcePathIdx, board: adapterRef.current.board,
    board_params: JSON.parse(boardParamsKey), image_format: imageFormat, image_type: imageType,
    frame_total: nViews,
  }), [mode, camera, cam1, cam2, sourcePathIdx, boardParamsKey, imageFormat, imageType, nViews]);

  const framesFrom = (byCamera: any, cam: number): Record<number, FrameDetection> => {
    const out: Record<number, FrameDetection> = {};
    for (const [f, v] of Object.entries((byCamera?.[String(cam)]?.frames ?? {}) as Record<string, any>)) {
      out[Number(f)] = { grid_points: v.image_points, grid_indices: v.grid_indices };
    }
    return out;
  };

  /**
   * Read the detections already stored in inputs.mat. The backend returns them only while
   * their det_key matches the current geometry, format and view count; stale points are never
   * drawn because Generate would refuse to reuse them.
   */
  const restoreDetections = useCallback(async () => {
    const token = detectionsSeq.next();
    const body = detectionBody();
    try {
      const data = await postJson('/backend/calibration/restore_detections', body);
      if (!detectionsSeq.isCurrent(token)) return;
      if (data.exists) setBackendViewCount({ n: data.frame_total, source: data.frame_total_source });
      if (data.exists && data.fresh) {
        const next: DetectionsByCamera = {};
        for (const cam of cameras) next[cam] = framesFrom(data.by_camera, cam);
        setDetections(next);
        setDetectionsStale(null);
        return;
      }
      setDetections({});
      setDetectionsStale(data.exists && !data.fresh
        ? `Saved detections were made with different settings${data.stored?.n_views ? ` (${data.stored.n_views} views)` : ''}. Detect again to refresh them.`
        : null);
      // Nothing to restore because the view count could not be resolved (e.g. unequal
      // per-camera counts): say why rather than show a silently blank overlay.
      if (!data.exists && data.error) setDetectError(data.error);
    } catch (e) {
      if (!detectionsSeq.isCurrent(token)) return;
      // A non-2xx here is a real fault (e.g. an unreadable inputs.mat), not "nothing saved".
      setDetections({});
      setDetectionsStale(null);
      setDetectError(`Could not read saved detections: ${calibrationFailure(body.source_path_idx, e)}`);
    }
  }, [detectionsSeq, detectionBody, cameras, calibrationFailure]);

  // Overlay is valid only for the inputs that produced it. viewerRefreshKey is a dependency
  // on purpose: it folds in the source path (in-place edits) and orders the probe after the
  // debounced save, since the backend resolves the source by index.
  useEffect(() => {
    if (!configLoaded || !withDetections) return;
    setDetections({});
    setDetectError(null);
    const t = setTimeout(() => { void restoreDetections(); }, RESTORE_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [configLoaded, withDetections, restoreDetections, viewerRefreshKey]);

  /** Detect the board on one frame of one camera and merge it into the overlay. */
  const detectFrame = useCallback(async (frame: number, cam: number) => {
    const context = detectContextRef.current;
    try {
      const data = await postJson('/backend/calibration/detect_frame', {
        camera: cam, source_path_idx: sourcePathIdx, frame, board: adapterRef.current.board,
        board_params: JSON.parse(boardParamsKey), image_format: imageFormat, image_type: imageType,
      });
      if (detectContextRef.current !== context) return;
      if (data.success) {
        setDetections(prev => ({
          ...prev,
          [cam]: { ...(prev[cam] ?? {}), [frame]: { grid_points: data.image_points, grid_indices: data.grid_indices } },
        }));
        setDetectError(null);
      } else {
        setDetectError(data.error || `No board detected on Cam${cam} frame ${frame}`);
      }
    } catch (e) {
      if (detectContextRef.current !== context) return;
      setDetectError(`Detection failed on Cam${cam} frame ${frame}: ${calibrationFailure(sourcePathIdx, e)}`);
    }
  }, [sourcePathIdx, boardParamsKey, imageFormat, imageType, calibrationFailure]);

  /** Detect every view of every camera in one round-trip; replaces the overlay. */
  const detectAllViews = useCallback(async () => {
    const token = detectionsSeq.next();
    setDetecting(true);
    setDetections({});
    const body = detectionBody();
    try {
      const data = await postJson('/backend/calibration/detect_views', body);
      if (!detectionsSeq.isCurrent(token)) return;
      if (!data.success) {
        setDetectError(data.error || 'Detection failed');
        return;
      }
      setBackendViewCount({ n: data.frame_total, source: data.frame_total_source });
      const next: DetectionsByCamera = {};
      const errs: string[] = [];
      for (const cam of cameras) {
        next[cam] = framesFrom(data.by_camera, cam);
        if (data.by_camera?.[String(cam)]?.n_detected === 0) errs.push(`No board detected on Cam${cam}`);
      }
      setDetections(next);
      setDetectionsStale(null);
      // The backend persists these for Generate; say so when it could not.
      if (!data.persisted) errs.push(`Detected, but not saved for Generate: ${data.persist_skipped}`);
      setDetectError(errs.length ? errs.join('; ') : null);
    } catch (e) {
      if (!detectionsSeq.isCurrent(token)) return;
      setDetectError(`Detection failed: ${calibrationFailure(body.source_path_idx, e)}`);
    } finally {
      if (detectionsSeq.isCurrent(token)) setDetecting(false);
    }
  }, [detectionsSeq, detectionBody, cameras, calibrationFailure]);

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
    if (cameraOptions.length > 0 && !cameraOptions.includes(camera)) setCamera(cameraOptions[0]);
  }, [mode, cameraOptions, camera]);

  useEffect(() => {
    if (mode !== 'pair' || cameraOptions.length < 2) return;
    if (!cameraOptions.includes(cam1)) setCam1(cameraOptions[0]);
    if (!cameraOptions.includes(cam2)) setCam2(cameraOptions[1]);
    if (cam1 === cam2) {
      const other = cameraOptions.filter(c => c !== cam1);
      if (other.length > 0) setCam2(other[0]);
    }
  }, [mode, cameraOptions, cam1, cam2]);

  useEffect(() => {
    if (mode === 'pair' && activeCam !== cam1 && activeCam !== cam2) setActiveCam(cam1);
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
    const diff = adapterRef.current.geometryDiff(geo);
    if (geo.datum_frame != null && Number(geo.datum_frame) !== datumFrame) diff.push('datum frame');
    if (modelData?.n_views != null && nViews != null && Number(modelData.n_views) !== nViews) diff.push('number of images');
    return diff;
    // adapter.methods carries the board fields geometryDiff reads.
  }, [modelData, datumFrame, nViews, adapter.methods]);

  // ---------- Apply (persistent job) ----------
  const jobs = useCalibrationJobs();
  const applyFamily: CalibrationJobFamily = useMemo(() => ({
    board: mode === 'mono' ? adapter.board : `stereo_${adapter.board}`,
    sourcePathIdx,
    cameras: mode === 'mono' ? [] : [cam1, cam2],
  }), [mode, adapter.board, sourcePathIdx, cam1, cam2]);
  const applyJobs = jobs.jobsFor(applyFamily);

  /**
   * Apply the saved model to `datasets` (indices into `paths.base_paths`). Always sent as an
   * explicit `active_paths`, so the request states what it applies to.
   */
  const startApply = useCallback(async (typeName: string, datasets: number[]) => {
    const dtVal = numOrNull(dt);
    const sorted = [...datasets].sort((a, b) => a - b);
    await jobs.startApply({ ...applyFamily, datasets: sorted }, {
      stereo: mode === 'pair', board: adapter.board, source_path_idx: sourcePathIdx,
      ...(mode === 'pair' ? { camera_pair: [cam1, cam2], interpolator } : {}),
      type_name: typeName,
      // Empty dt is omitted: apply falls back to the model-stamped dt.
      ...(dtVal != null ? { dt: dtVal } : {}),
      active_paths: sorted,
    });
  }, [jobs, applyFamily, mode, adapter.board, sourcePathIdx, cam1, cam2, interpolator, dt]);

  const cancelApply = useCallback(
    (datasets: number[]) => jobs.cancelApply({ ...applyFamily, datasets }), [jobs, applyFamily]);

  return {
    // selection
    sourcePathIdx, setSourcePathIdx, camera, setCamera, cam1, setCam1, cam2, setCam2,
    activeCam, setActiveCam, cameras, cameraOptions,
    // form
    imageFormat, setImageFormat, imageType, setImageType, numImages, setNumImages,
    zeroBasedIndexing, setZeroBasedIndexing,
    calibrationSources, setSourcePath, pickSourcePath, leaveSourcePath, sourceLine, applyDetectedCameras,
    useCameraSubfolders, setUseCameraSubfolders,
    cameraSubfolders, setCameraSubfolders, setSubfolderFor,
    dt, setDt, datumFrame, setDatumFrame, interpolator, setInterpolator, pivType, setPivType,
    nViews, frameCount, autoViewCountText: autoViewCountText(autoViewCount), noteViewCount,
    // status
    configLoaded, sourceEpoch,
    loadError: sourcesError ?? settingsError ?? modelLoadError,
    validation, validating, validateImages, viewerRefreshKey, diagnosis, applySuggestion,
    cameraIdentities: validation?.cameraIdentities ?? NO_IDENTITIES,
    modelData, beginGenerate, setGeneratedModel, isGenerateCurrent, loadedWorldFrame, loadedWorldFrame2, modelLoading, loadModel, changedSinceGenerate,
    detections, detectionsStale, detectError, setDetectError, detecting, showOverlay, setShowOverlay,
    restoreDetections, detectFrame, detectAllViews,
    // apply
    applyJobs, applyRunning: applyJobs.some(j => isApplyJobActive(j.status)),
    startApply, cancelApply,
  };
}

export type CalibrationCore = ReturnType<typeof useCalibrationCore>;
