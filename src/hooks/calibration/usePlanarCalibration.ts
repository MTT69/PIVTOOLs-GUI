import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, errorMessage, postJson } from '@/lib/api';
import { ANY_NUMBER, parseNumberField } from '@/lib/numberField';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { boardBackend, boardTakesClicks } from '@/lib/calibrationBoard';
import {
  type ClickRequest, type Pixel, type SnapAnswer, type ViewClickAnswer, type ViewSave, type ViewState,
  readClicksIgnored, storedRecord, viewKey,
} from '@/lib/calibrationClicks';
import { type MethodAdapter, useCalibrationCore } from './useCalibrationCore';
import { useSteppedPlanar } from './useSteppedPlanar';
import { type ClickTarget, useViewClicks } from './useViewClicks';
import { type FrameDetection, type ModelData, type SidecarSettings, numOrNull } from './shared';

/** The Planar tab's two models (`methods.planar.model_type`); a stepped board fits polynomial as a 3D polynomial. */
export const PLANAR_MODEL_TYPES = ['polynomial', 'pinhole'] as const;
export type PlanarModelType = (typeof PLANAR_MODEL_TYPES)[number];

/**
 * `fit.fix_k2` reaches a pinhole fit only below this many views (the backend's
 * `FEW_VIEW_LIMIT`): with one or two views of a plane the r⁴ radial term is unconstrained,
 * and from three views on it is fitted. The box shows only where it acts.
 */
export const FEW_VIEW_LIMIT = 3;

/** The flat generate answers stale saved detections (another board, an older detector) with 409. */
const STALE_DETECTIONS_STATUS = 409;

/** A generate's outcome for the Calibrate section. */
export type GenerateState =
  | { status: 'running' }
  | { status: 'completed' }
  | { status: 'failed'; error: string };

/** The model types a saved model may stamp for each Planar choice. */
const STAMPED_MODEL_TYPES: Record<PlanarModelType, readonly string[]> = {
  polynomial: ['polynomial', 'polynomial3d'],
  pinhole: ['pinhole'],
};

/**
 * The Planar tab: one camera's model from views of a board, on the shared core (mono).
 *
 * The board decides the route. A dot or ChArUco board uses the flat routes for a single
 * camera, and the joint solve (embedded, not this hook) for a multi-camera rig. A stepped
 * board uses the stepped routes, one camera at a time on any rig (the joint solve takes no
 * stepped board). Every view is detected and shown with its status; the views that need
 * clicks are clicked or skipped, and camera 1's datum view may be clicked to set the frame.
 */
export function usePlanarCalibration(cameraOptions: number[], refetchConfig: () => Promise<void>) {
  const calibrationFailure = useCalibrationFailure();
  // methods.planar.model_type and methods.charuco.min_corners; null until the settings load.
  const [modelType, setModelType] = useState<PlanarModelType | null>(null);
  const [minCorners, setMinCorners] = useState<number | null>(null);

  const methods = useMemo(() => ({
    planar: { model_type: modelType },
    charuco: { min_corners: minCorners },
  }), [modelType, minCorners]);

  const adapter: MethodAdapter = {
    readSettings: (s: SidecarSettings) => {
      const planar = s.methods?.planar;
      const charuco = s.methods?.charuco;
      const mt = planar?.model_type;
      if (!PLANAR_MODEL_TYPES.includes(mt as PlanarModelType)) {
        throw new Error(`settings.yaml methods.planar.model_type is ${JSON.stringify(mt)}, not polynomial or pinhole`);
      }
      const mc = charuco?.min_corners;
      if (typeof mc !== 'number' || !Number.isInteger(mc)) {
        throw new Error(`settings.yaml methods.charuco.min_corners is ${JSON.stringify(mc)}, not a whole number`);
      }
      setModelType(mt as PlanarModelType);
      setMinCorners(mc);
    },
    methods,
    geometryDiff: (geo) => {
      const out: string[] = [];
      if (modelType && typeof geo.model_type === 'string' && !STAMPED_MODEL_TYPES[modelType].includes(geo.model_type)) {
        out.push('camera model');
      }
      if (geo.min_corners != null && minCorners != null && geo.min_corners !== minCorners) out.push('minimum corners');
      return out;
    },
  };

  const core = useCalibrationCore({ adapter, mode: 'mono', cameraOptions, refetchConfig });
  const { camera, sourcePathIdx, datumFrame, imageFormat, imageType, nViews, board, viewerRefreshKey, method } = core;
  const {
    loadModel, restoreDetections, beginGenerate, isGenerateCurrent, setGeneratedModel, noteViewCount, detectAllViews,
    noteClicksIgnored,
  } = core;
  const backend = board ? boardBackend(board) : null;
  const isStepped = backend === 'stepped';
  /** A dot or ChArUco board on a multi-camera rig: the joint solve, embedded in the tab. */
  const joint = (backend === 'dotboard' || backend === 'charuco') && cameraOptions.length >= 2;
  const dtValue = numOrNull(core.dt);

  const stepped = useSteppedPlanar({
    enabled: isStepped, camera, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dt: dtValue,
    refreshKey: `${viewerRefreshKey}|${core.sourceEpoch}`,
    beginGenerate, isGenerateCurrent, setGeneratedModel,
  });
  const { saveClicks: steppedSave, snap: steppedSnap, generate: steppedGenerate, detect: steppedDetect } = stepped;

  // ---------- Flat routes: datum snap and click save ----------
  // The datum detection the backend caches for snapping, by everything it depends on.
  const datumKeyRef = useRef<string | null>(null);
  const datumKey = `${camera}|${sourcePathIdx}|${datumFrame}|${JSON.stringify(board)}|${viewerRefreshKey}`;

  const flatSnap = useCallback(async (target: ClickTarget, px: number, py: number): Promise<SnapAnswer | null> => {
    // Only the datum view is cached for snapping; another view keeps its clicked pixel and is
    // labelled from the clicks when they are saved.
    if (target.frame !== datumFrame) return null;
    const body = {
      method, camera: target.camera, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
      image_format: imageFormat, image_type: imageType,
    };
    if (datumKeyRef.current !== datumKey) {
      const d = await postJson('/backend/calibration/detect_datum', body);
      if (!d.success) throw new Error(d.error ?? 'the datum view was not detected');
      noteClicksIgnored(readClicksIgnored(d.clicks_ignored, 'detect_datum'));
      if (d.status === 'refused') throw new Error(`the datum view is refused: ${d.reason}`);
      datumKeyRef.current = datumKey;
    }
    return postJson('/backend/calibration/snap_fiducial', { ...body, click_x: px, click_y: py });
  }, [method, sourcePathIdx, datumFrame, imageFormat, imageType, datumKey, noteClicksIgnored]);

  const flatSave = useCallback(async (target: ClickTarget, request: ClickRequest | null): Promise<ViewClickAnswer> => {
    const data = await postJson('/backend/calibration/clicks/save', {
      method, camera: target.camera, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
      image_format: imageFormat, image_type: imageType,
      clicks: { [String(target.camera)]: { [String(target.frame)]: request } },
    });
    if (data.success === false) throw new Error(String(data.error ?? 'the clicks were not saved'));
    const answer = data.views?.[String(target.camera)]?.[String(target.frame)] as ViewClickAnswer | undefined;
    if (!answer) throw new Error(`the save answered nothing for camera ${target.camera}, view ${target.frame}`);
    // The stored records come back with the model reply; the view statuses with the detections.
    void loadModel();
    void restoreDetections();
    return answer;
  }, [method, sourcePathIdx, datumFrame, imageFormat, imageType, loadModel, restoreDetections]);

  // ---------- Click session, answers and skips ----------
  const [answers, setAnswers] = useState<Record<string, ViewSave>>({});
  const [skipRequests, setSkipRequests] = useState<ReadonlySet<string>>(new Set());

  const save = useCallback(async (target: ClickTarget, request: ClickRequest | null) => {
    const answer = await (isStepped ? steppedSave : flatSave)(target, request);
    setAnswers((prev) => ({ ...prev, [viewKey(target.camera, target.frame)]: { answer, removal: request === null } }));
    return answer;
  }, [isStepped, steppedSave, flatSave]);

  const clicks = useViewClicks({ stepped: isStepped, snap: isStepped ? steppedSnap : flatSnap, save });

  const views: ViewState[] = isStepped ? stepped.views : core.views;
  const storedClicks = isStepped ? stepped.storedClicks : core.storedClicks;
  const overlay: Record<number, FrameDetection> = isStepped
    ? stepped.overlay
    : (camera != null ? core.detections[camera] ?? {} : {});

  // Another set of views (another camera, source or view count) starts with no skips and no
  // answers; a status change within the set (a view clicked) keeps the others'.
  const viewSetKey = views.map((v) => viewKey(v.camera, v.frame)).join(',');
  useEffect(() => {
    setSkipRequests(new Set());
    setAnswers({});
  }, [viewSetKey]);

  /** The skips in force: views still needing clicks, with none stored, that the user skipped. */
  const skipped = useMemo((): ReadonlySet<string> => new Set(views
    .filter((v) => v.status === 'needs_clicks' && storedRecord(storedClicks, v.camera, v.frame) == null)
    .map((v) => viewKey(v.camera, v.frame))
    .filter((k) => skipRequests.has(k))), [views, storedClicks, skipRequests]);

  const skip = useCallback((v: ViewState) => {
    setSkipRequests((prev) => new Set(prev).add(viewKey(v.camera, v.frame)));
  }, []);
  const unskip = useCallback((v: ViewState) => {
    setSkipRequests((prev) => { const next = new Set(prev); next.delete(viewKey(v.camera, v.frame)); return next; });
  }, []);

  /** A view the user may click: one that needs clicks, or the datum view, whose clicks set the frame. */
  const canClick = useCallback((v: ViewState) => (
    board != null && boardTakesClicks(board) && v.status !== 'refused'
    && (v.status === 'needs_clicks' || v.frame === datumFrame)
  ), [board, datumFrame]);

  /** Whether camera 1's datum view holds clicks: the frame is then the clicks', and no origin is typed. */
  const datumClicked = camera != null && datumFrame != null && storedRecord(storedClicks, camera, datumFrame) != null;

  // ---------- Typed origin (a datum without clicks) ----------
  const [originX, setOriginX] = useState('');
  const [originY, setOriginY] = useState('');
  useEffect(() => {
    const o = core.storedOriginMm;
    setOriginX(o ? String(o[0]) : '');
    setOriginY(o ? String(o[1]) : '');
  }, [core.storedOriginMm]);

  /** The typed origin as the generate sends it: [X, Y], null when both are blank; an error otherwise. */
  const typedOrigin = useMemo((): { ok: true; value: Pixel | null } | { ok: false; error: string } => {
    if (originX.trim() === '' && originY.trim() === '') return { ok: true, value: null };
    const x = parseNumberField(originX, ANY_NUMBER);
    const y = parseNumberField(originY, ANY_NUMBER);
    if (!x.ok) return { ok: false, error: `Origin X: ${x.error}` };
    if (!y.ok) return { ok: false, error: `Origin Y: ${y.error}` };
    return { ok: true, value: [x.value, y.value] };
  }, [originX, originY]);

  // ---------- Generate ----------
  const [generateState, setGenerateState] = useState<GenerateState | null>(null);
  const [flatRedetect, setFlatRedetect] = useState<string | null>(null);
  useEffect(() => { setFlatRedetect(null); setGenerateState(null); }, [datumKey]);

  const generate = useCallback(async () => {
    if (camera == null || !typedOrigin.ok) return;
    // A typed origin goes only with a datum that has no clicks (the backend refuses it beside them).
    const origin = datumClicked ? undefined : typedOrigin.value;
    if (isStepped) {
      setGenerateState({ status: 'running' });
      await steppedGenerate(origin);
      setGenerateState(null);
      return;
    }
    const token = beginGenerate();
    setGenerateState({ status: 'running' });
    setFlatRedetect(null);
    try {
      const data = await postJson('/backend/calibration/generate_model', {
        method, camera, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
        frame_total: nViews, image_format: imageFormat, image_type: imageType,
        // Δt is stamped into the model; blank is omitted, so the backend uses rig.dt or says it is missing.
        ...(dtValue != null ? { dt: dtValue } : {}),
        ...(origin !== undefined ? { origin_mm: origin } : {}),
      });
      if (!isGenerateCurrent(token)) { setGenerateState(null); return; }
      if (!data.success) {
        setGenerateState({ status: 'failed', error: String(data.error ?? 'the fit gave no reason') });
        return;
      }
      setGeneratedModel(token, data);
      noteViewCount(data);
      setGenerateState({ status: 'completed' });
    } catch (e) {
      if (!isGenerateCurrent(token)) { setGenerateState(null); return; }
      if (e instanceof ApiError && e.status === STALE_DETECTIONS_STATUS) {
        setFlatRedetect(errorMessage(e));
        setGenerateState(null);
        return;
      }
      setGenerateState({ status: 'failed', error: calibrationFailure(sourcePathIdx, e) });
    }
  }, [camera, typedOrigin, datumClicked, isStepped, steppedGenerate, method, beginGenerate, isGenerateCurrent,
      setGeneratedModel, noteViewCount, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dtValue,
      calibrationFailure]);

  /** Detect every view again, with the route the board uses. */
  const detect = useCallback(async () => {
    setFlatRedetect(null);
    if (isStepped) await steppedDetect();
    else await detectAllViews();
  }, [isStepped, steppedDetect, detectAllViews]);

  /** The fix_k2 box acts on a pinhole fit of fewer than FEW_VIEW_LIMIT views. */
  const viewCount = nViews ?? core.autoViewCount?.n ?? null;
  const showFixK2 = modelType === 'pinhole' && viewCount != null && viewCount < FEW_VIEW_LIMIT;

  return {
    core, backend, isStepped, joint,
    modelType, setModelType, minCorners, setMinCorners, showFixK2,
    views, storedClicks, overlay, answers, skipped, skip, unskip, canClick, clicks,
    datumClicked, originX, setOriginX, originY, setOriginY, typedOrigin,
    detect, detecting: isStepped ? stepped.detecting : core.detecting,
    detectError: isStepped ? stepped.error : core.detectError,
    clicksIgnored: isStepped ? stepped.clicksIgnored : core.clicksIgnored,
    redetect: isStepped ? stepped.redetect : flatRedetect,
    loadPose: stepped.loadPose,
    generate,
    generating: isStepped ? stepped.generating : generateState?.status === 'running',
    generateError: isStepped ? stepped.generateError : (generateState?.status === 'failed' ? generateState.error : null),
    generated: !isStepped && generateState?.status === 'completed',
  };
}

export type PlanarCalibration = ReturnType<typeof usePlanarCalibration>;

/** The model reply's root-mean-square residual in the unit the backend states; null when it states none. */
export function modelRms(d: ModelData): { value: number; unit: string } | null {
  if (typeof d.rms_units !== 'string') return null;
  if (d.model_type === 'polynomial') {
    if (typeof d.rms_x_mm !== 'number' || typeof d.rms_y_mm !== 'number') return null;
    return { value: Math.hypot(d.rms_x_mm, d.rms_y_mm), unit: d.rms_units };
  }
  if (typeof d.rms !== 'number') return null;
  return { value: d.rms, unit: d.rms_units };
}
