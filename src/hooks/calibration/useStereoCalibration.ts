import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { postJson } from '@/lib/api';
import { ANY_NUMBER, parseNumberField } from '@/lib/numberField';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { type BoardBackend, boardBackend, boardTakesClicks } from '@/lib/calibrationBoard';
import {
  type ClickRequest, type Pixel, type SnapAnswer, type ViewClickAnswer, type ViewSave, type ViewState,
  readClicksIgnored, storedRecord, viewKey,
} from '@/lib/calibrationClicks';
import { type MethodAdapter, useCalibrationCore } from './useCalibrationCore';
import { FEW_VIEW_LIMIT, type GenerateState } from './usePlanarCalibration';
import { useSteppedStereo } from './useSteppedStereo';
import { type ClickTarget, useViewClicks } from './useViewClicks';
import { type ModelData, type SidecarSettings, numOrNull } from './shared';

/**
 * How the two cameras of a stepped-board stereo rig see the board (`methods.stereo.stereo_config`):
 * read from the detections, both on the front face, or one through the plate from behind.
 */
export const STEREO_CONFIGS = ['auto', 'same_side', 'transmission'] as const;
export type StereoConfig = (typeof STEREO_CONFIGS)[number];

/** The one model the Stereo tab fits. */
const STEREO_MODEL_TYPE = 'pinhole';

/** One camera's datum view as the generate needs it: labelled by the board, by its clicks, or not. */
export type DatumState =
  | { kind: 'labelled'; byClicks: boolean }
  | { kind: 'needs_clicks'; reason: string }
  | { kind: 'refused'; reason: string }
  | { kind: 'not_detected' };

/** Pinhole intrinsics of one camera as the model and generate replies carry them. */
export interface CamIntrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  dist_coeffs: number[];
  rms: number;
}

/**
 * The stereo model for the results card. `cam1`/`cam2` are the RECORD's cameras in solve
 * order (`intrinsics1`, `rms_cam1` belong to `cam1`), which can differ from the selected pair.
 */
export interface StereoModel {
  cam1: number;
  cam2: number;
  modelType: string;
  rmsCam1: number;
  rmsCam2: number;
  intrinsics1: CamIntrinsics | null;
  intrinsics2: CamIntrinsics | null;
  /** Optical-axis angle between the cameras, degrees. */
  angleDeg: number | null;
  baselineMm: number | null;
  /** Joint reprojection RMS (px); null when the solve reports none (a composed stepped pair). */
  stereoRmsPx: number | null;
  method: string | null;
  nPairs: number | null;
  /** Resolved same_side | transmission of a stepped fit; null on a flat board. */
  stereoConfig: string | null;
  /** Dots the stepped fit's reprojection gate removed per camera, and its limit in px. */
  gated: { camera: number; n: number; limitPx: number | null }[];
}

/** A number of a reply, or null when it is absent or not finite. */
const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The stereo model reply (model route or generate) as the card shows it. Throws naming a missing field. */
function toStereoModel(d: ModelData): StereoModel {
  const cam1 = Number(d.cam1);
  const cam2 = Number(d.cam2);
  if (!Number.isInteger(cam1) || !Number.isInteger(cam2)) {
    throw new Error(`the stereo model reply names cameras ${JSON.stringify([d.cam1, d.cam2])}, not two camera numbers`);
  }
  if (typeof d.model_type !== 'string') {
    throw new Error(`the stereo model reply's model_type is ${JSON.stringify(d.model_type)}, not a model name`);
  }
  const rmsCam1 = finiteOrNull(d.rms_cam1);
  const rmsCam2 = finiteOrNull(d.rms_cam2);
  if (rmsCam1 == null || rmsCam2 == null) {
    throw new Error(`the stereo model reply's RMS is ${JSON.stringify([d.rms_cam1, d.rms_cam2])}, not two numbers`);
  }
  const gated = [
    { camera: cam1, n: finiteOrNull(d.n_gated_points1), limitPx: finiteOrNull(d.gate_limit_px1) },
    { camera: cam2, n: finiteOrNull(d.n_gated_points2), limitPx: finiteOrNull(d.gate_limit_px2) },
  ].flatMap((g) => (g.n != null && g.n > 0 ? [{ camera: g.camera, n: g.n, limitPx: g.limitPx }] : []));
  return {
    cam1, cam2,
    modelType: d.model_type,
    rmsCam1,
    rmsCam2,
    intrinsics1: (d.intrinsics1 ?? null) as CamIntrinsics | null,
    intrinsics2: (d.intrinsics2 ?? null) as CamIntrinsics | null,
    angleDeg: finiteOrNull(d.stereo_angle_deg),
    baselineMm: finiteOrNull(d.baseline_mm),
    stereoRmsPx: finiteOrNull(d.stereo_rms_px),
    method: typeof d.method === 'string' ? d.method : null,
    nPairs: finiteOrNull(d.num_pairs_used),
    stereoConfig: typeof d.stereo_config === 'string' ? d.stereo_config : null,
    gated,
  };
}

/**
 * The Stereo tab: two pinhole cameras and their relative pose from views of one board, on the
 * shared core (pair). The board decides the routes: a dot or ChArUco board uses the flat
 * routes with `stereo` and the camera pair, a stepped board the stepped routes for the pair.
 *
 * Every view of both cameras is detected and shown with its status. Views that need clicks are
 * clicked or skipped, per camera. The world frame is camera 1's: its datum view may be clicked
 * to set it (else the board's fiducials, ChArUco's image-anchored default, or a typed origin),
 * and camera 2 is placed by its own labels. The datum view must be labelled in both cameras
 * before a generate. A pair the two cameras label differently is refused by the backend by
 * name; the refusal is shown as the generate's answer.
 */
export function useStereoCalibration(cameraOptions: number[], refetchConfig: () => Promise<void>) {
  const calibrationFailure = useCalibrationFailure();
  // methods.stereo.stereo_config and methods.charuco.min_corners; null until the settings load.
  const [stereoConfig, setStereoConfig] = useState<StereoConfig | null>(null);
  const [minCorners, setMinCorners] = useState<number | null>(null);

  const methods = useMemo(() => ({
    stereo: { stereo_config: stereoConfig },
    charuco: { min_corners: minCorners },
  }), [stereoConfig, minCorners]);

  const adapter: MethodAdapter = {
    readSettings: (s: SidecarSettings) => {
      const sc = s.methods?.stereo?.stereo_config;
      if (!STEREO_CONFIGS.includes(sc as StereoConfig)) {
        throw new Error(`settings.yaml methods.stereo.stereo_config is ${JSON.stringify(sc)}, not ${STEREO_CONFIGS.join(', ')}`);
      }
      const mc = s.methods?.charuco?.min_corners;
      if (typeof mc !== 'number' || !Number.isInteger(mc)) {
        throw new Error(`settings.yaml methods.charuco.min_corners is ${JSON.stringify(mc)}, not a whole number`);
      }
      setStereoConfig(sc as StereoConfig);
      setMinCorners(mc);
    },
    methods,
    geometryDiff: (geo) => (
      geo.min_corners != null && minCorners != null && geo.min_corners !== minCorners ? ['minimum corners'] : []
    ),
  };

  const core = useCalibrationCore({ adapter, mode: 'pair', cameraOptions, refetchConfig });
  const { cam1, cam2, sourcePathIdx, datumFrame, imageFormat, imageType, nViews, board, viewerRefreshKey, method } = core;
  const {
    loadModel, restoreDetections, beginGenerate, isGenerateCurrent, setGeneratedModel, noteViewCount, detectAllViews,
    noteClicksIgnored,
  } = core;
  const backend: BoardBackend | null = board ? boardBackend(board) : null;
  const isStepped = backend === 'stepped';
  const pair = useMemo((): readonly [number, number] | null => (
    cam1 == null || cam2 == null ? null : [cam1, cam2]
  ), [cam1, cam2]);
  const dtValue = numOrNull(core.dt);

  const stepped = useSteppedStereo({
    enabled: isStepped, pair, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dt: dtValue,
    refreshKey: `${viewerRefreshKey}|${core.sourceEpoch}`,
    beginGenerate, isGenerateCurrent, setGeneratedModel,
  });
  const { saveClicks: steppedSave, snap: steppedSnap, generate: steppedGenerate, detect: steppedDetect } = stepped;

  // ---------- Flat routes: datum snap and click save, for the pair's model folder ----------
  const pairBody = useMemo(() => ({ method, stereo: true, camera_pair: pair }), [method, pair]);
  // The datum detection the backend caches for snapping, per camera, by everything it depends on.
  const datumKeysRef = useRef<Record<number, string>>({});
  const datumKey = `${sourcePathIdx}|${datumFrame}|${JSON.stringify(board)}|${viewerRefreshKey}`;

  const flatSnap = useCallback(async (target: ClickTarget, px: number, py: number): Promise<SnapAnswer | null> => {
    // Only the datum view is cached for snapping; another view keeps its clicked pixel and is
    // labelled from the clicks when they are saved.
    if (target.frame !== datumFrame) return null;
    const body = {
      ...pairBody, camera: target.camera, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
      image_format: imageFormat, image_type: imageType,
    };
    if (datumKeysRef.current[target.camera] !== datumKey) {
      const d = await postJson('/backend/calibration/detect_datum', body);
      // A datum that needs clicks is cached too (the snap then answers snapped:false). A refused
      // datum, or a reply with no status (the board could not be resolved), is not.
      if (d.status !== 'ok' && d.status !== 'needs_clicks') {
        throw new Error(`camera ${target.camera}'s datum view was not detected: ${d.reason ?? d.error ?? 'no reason given'}`);
      }
      noteClicksIgnored(readClicksIgnored(d.clicks_ignored, 'detect_datum'));
      datumKeysRef.current[target.camera] = datumKey;
    }
    return postJson('/backend/calibration/snap_fiducial', { ...body, click_x: px, click_y: py });
  }, [pairBody, sourcePathIdx, datumFrame, imageFormat, imageType, datumKey, noteClicksIgnored]);

  const flatSave = useCallback(async (target: ClickTarget, request: ClickRequest | null): Promise<ViewClickAnswer> => {
    const data = await postJson('/backend/calibration/clicks/save', {
      ...pairBody, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
      image_format: imageFormat, image_type: imageType,
      clicks: { [String(target.camera)]: { [String(target.frame)]: request } },
    });
    const answer = data.views?.[String(target.camera)]?.[String(target.frame)] as ViewClickAnswer | undefined;
    if (data.success === false) {
      if (answer && answer.status === 'refused') return answer;
      throw new Error(String(data.error ?? 'the clicks were not saved'));
    }
    if (!answer) throw new Error(`the save answered nothing for camera ${target.camera}, view ${target.frame}`);
    // The stored records come back with the model reply; the view statuses with the detections.
    void loadModel();
    void restoreDetections();
    return answer;
  }, [pairBody, sourcePathIdx, datumFrame, imageFormat, imageType, loadModel, restoreDetections]);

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

  // Another set of views (another pair, source or view count) starts with no skips and no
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

  /**
   * A view the user may click: one that needs clicks (either camera), or camera 1's datum
   * view, whose clicks set the world frame. Camera 2 sets no frame, so its labelled datum is
   * not clicked.
   */
  const canClick = useCallback((v: ViewState) => (
    board != null && boardTakesClicks(board) && v.status !== 'refused'
    && (v.status === 'needs_clicks' || (v.camera === cam1 && v.frame === datumFrame))
  ), [board, cam1, datumFrame]);

  /** Whether camera 1's datum view holds clicks: the frame is then the clicks', and no origin is typed. */
  const datumClicked = cam1 != null && datumFrame != null && storedRecord(storedClicks, cam1, datumFrame) != null;

  // ---------- The datum view in both cameras ----------
  const datumState = useCallback((camera: number | null): DatumState => {
    if (camera == null || datumFrame == null) return { kind: 'not_detected' };
    const v = views.find((x) => x.camera === camera && x.frame === datumFrame);
    if (!v) return { kind: 'not_detected' };
    if (v.status === 'refused') return { kind: 'refused', reason: v.reason };
    if (v.status === 'ok') return { kind: 'labelled', byClicks: false };
    return storedRecord(storedClicks, camera, datumFrame) != null
      ? { kind: 'labelled', byClicks: true }
      : { kind: 'needs_clicks', reason: v.reason };
  }, [views, storedClicks, datumFrame]);
  const datum1 = datumState(cam1);
  const datum2 = datumState(cam2);

  /** Why the datum view cannot be generated from yet, naming the camera; null when both are labelled. */
  const datumProblem = useMemo((): string | null => {
    for (const [camera, state] of [[cam1, datum1], [cam2, datum2]] as const) {
      if (state.kind === 'not_detected') return 'Detect the views first: the datum view must be labelled in both cameras.';
      if (state.kind === 'refused') {
        return `Camera ${camera}'s datum view (view ${datumFrame}) is refused (${state.reason}). Pick another datum view.`;
      }
      if (state.kind === 'needs_clicks') {
        return `Camera ${camera}'s datum view (view ${datumFrame}) needs 3 clicks (${state.reason}).`;
      }
    }
    return null;
  }, [cam1, cam2, datum1, datum2, datumFrame]);

  // ---------- Typed origin (camera 1's datum without clicks) ----------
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
  /**
   * Why Generate cannot run yet, null when it can. A view that needs clicks, in either camera,
   * is clicked or skipped first, so none is left out unseen.
   */
  const generateBlocked = useMemo((): string | null => {
    if (!core.validation?.valid) return 'Validate the calibration images first';
    if (views.length === 0) return 'Detect the views first';
    if (datumProblem !== null) return datumProblem;
    const unresolved = views.filter((v) => v.status === 'needs_clicks'
      && storedRecord(storedClicks, v.camera, v.frame) == null
      && !skipped.has(viewKey(v.camera, v.frame)));
    if (unresolved.length > 0) {
      return `Click or skip ${unresolved.map((v) => `camera ${v.camera} view ${v.frame}`).join(', ')} first`;
    }
    return typedOrigin.ok ? null : typedOrigin.error;
  }, [core.validation?.valid, views, datumProblem, storedClicks, skipped, typedOrigin]);

  const [generateState, setGenerateState] = useState<GenerateState | null>(null);
  useEffect(() => { setGenerateState(null); }, [datumKey, pair]);

  const generate = useCallback(async () => {
    if (pair == null || generateBlocked !== null || !typedOrigin.ok) return;
    // A typed origin goes only with a datum that has no clicks (the backend refuses it beside them).
    const origin = datumClicked ? undefined : typedOrigin.value;
    if (isStepped) {
      await steppedGenerate(origin);
      return;
    }
    const token = beginGenerate();
    setGenerateState({ status: 'running' });
    try {
      const data = await postJson('/backend/calibration/generate_model', {
        ...pairBody, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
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
      // The generate reply is in the pair's order and carries no camera fields or model type
      // (the flat stereo solve fits pinhole only). Its stereo_angle_deg is the R_stereo
      // rotation angle, not the optical-axis angle the saved record gives, so the card waits
      // for the record's angle (reloaded at once) instead of showing the other one.
      setGeneratedModel(token, {
        ...data, cam1: pair[0], cam2: pair[1], model_type: STEREO_MODEL_TYPE, stereo_angle_deg: null,
      });
      noteViewCount(data);
      setGenerateState({ status: 'completed' });
      // The generate stores the detections it used: their statuses refresh the lists.
      void restoreDetections();
    } catch (e) {
      if (!isGenerateCurrent(token)) { setGenerateState(null); return; }
      setGenerateState({ status: 'failed', error: calibrationFailure(sourcePathIdx, e) });
    }
  }, [pair, generateBlocked, typedOrigin, datumClicked, isStepped, steppedGenerate, beginGenerate, pairBody,
      sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dtValue, isGenerateCurrent, setGeneratedModel,
      noteViewCount, restoreDetections, calibrationFailure]);

  /** Detect every view of both cameras again, with the routes the board uses. */
  const detect = useCallback(async () => {
    if (isStepped) await steppedDetect();
    else await detectAllViews();
  }, [isStepped, steppedDetect, detectAllViews]);

  /** The fix_k2 box acts on a pinhole fit (every stereo fit) of fewer than FEW_VIEW_LIMIT views. */
  const viewCount = nViews ?? core.autoViewCount?.n ?? null;
  const showFixK2 = viewCount != null && viewCount < FEW_VIEW_LIMIT;

  // A reply the card cannot read is shown as its error, with no card.
  const { stereoModel, modelReadError } = useMemo((): { stereoModel: StereoModel | null; modelReadError: string | null } => {
    if (!core.modelData) return { stereoModel: null, modelReadError: null };
    try {
      return { stereoModel: toStereoModel(core.modelData), modelReadError: null };
    } catch (e) {
      return { stereoModel: null, modelReadError: `The saved stereo model cannot be shown: ${(e as Error).message}` };
    }
  }, [core.modelData]);

  return {
    core, backend, isStepped, pair,
    stereoConfig, setStereoConfig, minCorners, setMinCorners, showFixK2,
    views, storedClicks, answers, skipped, skip, unskip, canClick, clicks,
    datum1, datum2, generateBlocked, datumLevels: stepped.datumLevels,
    datumClicked, originX, setOriginX, originY, setOriginY, typedOrigin,
    detect, detecting: isStepped ? stepped.detecting : core.detecting,
    detectProgress: isStepped ? stepped.progress : null,
    detectError: isStepped ? stepped.error : core.detectError,
    clicksIgnored: isStepped ? stepped.clicksIgnored : core.clicksIgnored,
    redetect: isStepped ? stepped.redetect : null,
    steppedOverlay: stepped.overlay,
    loadPose: stepped.loadPose,
    generate,
    generating: isStepped ? stepped.generating : generateState?.status === 'running',
    generateError: isStepped ? stepped.generateError : (generateState?.status === 'failed' ? generateState.error : null),
    generated: !isStepped && generateState?.status === 'completed',
    datumAnchor: stepped.datumAnchor,
    stereoModel, modelReadError,
  };
}

export type StereoCalibration = ReturnType<typeof useStereoCalibration>;
