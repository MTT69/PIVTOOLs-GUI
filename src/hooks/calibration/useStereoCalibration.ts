import { useCallback, useEffect, useMemo, useState } from 'react';
import { backendError } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { type BoardBackend, boardBackend } from '@/lib/calibrationBoard';
import { type MethodAdapter, useCalibrationCore } from './useCalibrationCore';
import { type GenerateState } from './usePlanarCalibration';
import { useBoardClicks } from './useBoardClicks';
import { useSteppedStereo } from './useSteppedStereo';
import { type ModelData, type SidecarSettings, numOrNull } from './shared';

/**
 * How the two cameras of a stepped-board stereo rig see the board (`methods.stereo.stereo_config`):
 * read from the detections, both on the front face, or one through the plate from behind.
 */
export const STEREO_CONFIGS = ['auto', 'same_side', 'transmission'] as const;
export type StereoConfig = (typeof STEREO_CONFIGS)[number];

/** The one model the Stereo tab fits. */
const STEREO_MODEL_TYPE = 'pinhole';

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
 * routes with the stereo method and the camera pair, a stepped board the stepped routes for the pair.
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
  const { cam1, cam2, sourcePathIdx, datumFrame, imageFormat, imageType, nViews, viewerRefreshKey, method } = core;
  const {
    restoreDetections, beginGenerate, isGenerateCurrent, setGeneratedModel, noteGenerateReply, detectAllViews, postSettled,
  } = core;
  const backend: BoardBackend | null = core.board ? boardBackend(core.board) : null;
  const isStepped = backend === 'stepped';
  const pair = useMemo((): readonly [number, number] | null => (
    cam1 == null || cam2 == null ? null : [cam1, cam2]
  ), [cam1, cam2]);
  const dtValue = numOrNull(core.dt);

  const stepped = useSteppedStereo({
    enabled: isStepped, pair, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dt: dtValue,
    refreshKey: `${viewerRefreshKey}|${core.sourceEpoch}`,
    beginGenerate, isGenerateCurrent, setGeneratedModel, post: postSettled,
  });
  const { generate: steppedGenerate, detect: steppedDetect } = stepped;

  // The clicks, skips, typed origin, Calibrate gate and fix_k2 box, shared with the Planar tab.
  // Every stereo fit is a pinhole fit.
  const boardClicks = useBoardClicks({ core, isStepped, stepped, pinholeFit: true });
  const { generateBlocked, generateOrigin, selectionKey } = boardClicks;

  // ---------- Generate ----------
  const [generateState, setGenerateState] = useState<GenerateState | null>(null);
  useEffect(() => { setGenerateState(null); }, [selectionKey]);

  const generate = useCallback(async () => {
    if (pair == null || generateBlocked !== null) return;
    if (isStepped) {
      await steppedGenerate(generateOrigin);
      return;
    }
    const token = beginGenerate();
    setGenerateState({ status: 'running' });
    try {
      const data = await postSettled('/backend/calibration/generate_model', {
        method, camera_pair: pair, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
        frame_total: nViews, image_format: imageFormat, image_type: imageType,
        // Δt is stamped into the model; blank is omitted, so the backend uses rig.dt or says it is missing.
        ...(dtValue != null ? { dt: dtValue } : {}),
        ...(generateOrigin !== undefined ? { origin_mm: generateOrigin } : {}),
      });
      if (!isGenerateCurrent(token)) { setGenerateState(null); return; }
      if (!data.success) {
        setGenerateState({ status: 'failed', error: backendError(data.error, 'generate_model answered success false') });
        return;
      }
      // The generate reply is in the pair's order and carries no camera fields or model type
      // (the flat stereo solve fits pinhole only). Its stereo_angle_deg is the R_stereo
      // rotation angle, not the optical-axis angle the saved record gives, so the card waits
      // for the record's angle (reloaded at once) instead of showing the other one.
      setGeneratedModel(token, {
        ...data, cam1: pair[0], cam2: pair[1], model_type: STEREO_MODEL_TYPE, stereo_angle_deg: null,
      }, 'generate_model');
      noteGenerateReply(data);
      setGenerateState({ status: 'completed' });
      // The generate stores the detections it used: their statuses refresh the lists.
      void restoreDetections();
    } catch (e) {
      if (!isGenerateCurrent(token)) { setGenerateState(null); return; }
      setGenerateState({ status: 'failed', error: calibrationFailure(sourcePathIdx, e) });
    }
  }, [pair, generateBlocked, generateOrigin, isStepped, steppedGenerate, beginGenerate, method,
      sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dtValue, isGenerateCurrent, setGeneratedModel,
      noteGenerateReply, restoreDetections, calibrationFailure, postSettled]);

  /** Detect every view of both cameras again, with the routes the board uses. */
  const detect = useCallback(async () => {
    if (isStepped) await steppedDetect();
    else await detectAllViews();
  }, [isStepped, steppedDetect, detectAllViews]);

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
    stereoConfig, setStereoConfig, minCorners, setMinCorners,
    ...boardClicks, datumLevels: stepped.datumLevels,
    detect, detecting: isStepped ? stepped.detecting : core.detecting,
    detectJob: isStepped ? stepped.detectJob : core.detectJob,
    detectError: isStepped ? stepped.error : core.detectError,
    clicksIgnored: isStepped ? stepped.clicksIgnored : core.clicksIgnored,
    // A stepped sequence detected with another datum view is a reason to detect again, too.
    redetect: isStepped ? (stepped.redetect ?? stepped.datumMoved) : core.redetect,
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
