import { useCallback, useMemo, useState } from 'react';
import { type BoardBackend, boardBackend } from '@/lib/calibrationBoard';
import { type CameraPxPerMm, readPxPerMm } from '@/lib/pxPerMm';
import { type MethodAdapter, useCalibrationCore } from './useCalibrationCore';
import { useBoardClicks } from './useBoardClicks';
import { useFlatGenerate } from './useFlatGenerate';
import { useSteppedStereo } from './useSteppedStereo';
import {
  CAMERA_MODEL_TYPES, type CameraModelType, type ModelData, type SidecarSettings, STAMPED_MODEL_TYPES, loadedChoice,
} from './shared';
import { leftOutLines } from '@/lib/boardDepths';

/**
 * How the two cameras of a stepped-board stereo rig see the board (`methods.stereo.stereo_config`):
 * read from the detections, both on the front face, or one through the plate from behind.
 */
export const STEREO_CONFIGS = ['auto', 'same_side', 'transmission'] as const;
export type StereoConfig = (typeof STEREO_CONFIGS)[number];

/** Why the polynomial cannot be fitted to one flat view per camera. */
const FLAT_POLYNOMIAL_NEEDS_DEPTHS = 'The stereo polynomial needs a stepped board, or a board moved to a known depth for each image';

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
  /** Images a moved-board fit left out, one line each. */
  leftOut: string[];
  /** Each camera's image scale on the board plane. */
  pxPerMm: CameraPxPerMm[];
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
    leftOut: leftOutLines(d.left_out),
    pxPerMm: readPxPerMm(d.px_per_mm, 'the stereo model reply', [cam1, cam2]),
  };
}

/**
 * The Stereo tab: two cameras' models, pinhole or polynomial, from views of one board, on the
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
  // methods.stereo.model_type and stereo_config, and methods.charuco.min_corners; null until the settings load.
  const [modelType, setModelType] = useState<CameraModelType | null>(null);
  const [stereoConfig, setStereoConfig] = useState<StereoConfig | null>(null);
  const [minCorners, setMinCorners] = useState<number | null>(null);

  const methods = useMemo(() => ({
    stereo: { model_type: modelType, stereo_config: stereoConfig },
    charuco: { min_corners: minCorners },
  }), [modelType, stereoConfig, minCorners]);

  const adapter: MethodAdapter = {
    readSettings: (s: SidecarSettings) => {
      const mt = loadedChoice(s.methods?.stereo?.model_type, 'methods.stereo.model_type', CAMERA_MODEL_TYPES);
      const sc = s.methods?.stereo?.stereo_config;
      if (!STEREO_CONFIGS.includes(sc as StereoConfig)) {
        throw new Error(`settings.yaml methods.stereo.stereo_config is ${JSON.stringify(sc)}, not ${STEREO_CONFIGS.join(', ')}`);
      }
      const mc = s.methods?.charuco?.min_corners;
      if (typeof mc !== 'number' || !Number.isInteger(mc)) {
        throw new Error(`settings.yaml methods.charuco.min_corners is ${JSON.stringify(mc)}, not a whole number`);
      }
      setModelType(mt);
      setStereoConfig(sc as StereoConfig);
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

  const stepped = useSteppedStereo({
    enabled: isStepped, pair, sourcePathIdx, datumFrame, nViews, imageFormat, imageType,
    refreshKey: `${viewerRefreshKey}|${core.sourceEpoch}`,
    beginGenerate, isGenerateCurrent, setGeneratedModel, post: postSettled,
  });
  const { generate: steppedGenerate, detect: steppedDetect } = stepped;

  // The clicks, skips, typed origin, Calibrate gate and fix_k2 box, shared with the Planar tab.
  const boardClicks = useBoardClicks({ core, isStepped, stepped, pinholeFit: modelType === 'pinhole' });
  const { generateOrigin, selectionKey } = boardClicks;
  const modelRefused = modelType === 'polynomial' && core.board != null && !isStepped && core.depthsMm === null
    ? FLAT_POLYNOMIAL_NEEDS_DEPTHS : null;
  const generateBlocked = modelRefused ?? boardClicks.generateBlocked;

  // ---------- Generate ----------
  const flat = useFlatGenerate({ selectionKey, sourcePathIdx, beginGenerate, isGenerateCurrent, post: postSettled });
  const { run: flatGenerate } = flat;

  const generate = useCallback(async () => {
    if (pair == null || generateBlocked !== null) return;
    if (isStepped) {
      await steppedGenerate(generateOrigin);
      return;
    }
    await flatGenerate({
      method, camera_pair: pair, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
      frame_total: nViews, image_format: imageFormat, image_type: imageType,
      ...(generateOrigin !== undefined ? { origin_mm: generateOrigin } : {}),
    }, (token, answer) => {
      // The generate reply is in the pair's order and carries no camera fields.
      setGeneratedModel(token, { ...answer, cam1: pair[0], cam2: pair[1] }, 'generate_model');
      noteGenerateReply(answer);
      // The generate stores the detections it used: their statuses refresh the lists.
      void restoreDetections();
    });
  }, [pair, generateBlocked, generateOrigin, isStepped, steppedGenerate, flatGenerate, method,
      sourcePathIdx, datumFrame, nViews, imageFormat, imageType, setGeneratedModel,
      noteGenerateReply, restoreDetections]);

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
    modelType, setModelType, modelRefused, stereoConfig, setStereoConfig, minCorners, setMinCorners,
    ...boardClicks, generateBlocked, datumLevels: stepped.datumLevels,
    detect, detecting: isStepped ? stepped.detecting : core.detecting,
    detectJob: isStepped ? stepped.detectJob : core.detectJob,
    detectError: isStepped ? stepped.error : core.detectError,
    clicksIgnored: isStepped ? stepped.clicksIgnored : core.clicksIgnored,
    // A stepped sequence detected with another datum view is a reason to detect again, too.
    redetect: isStepped ? (stepped.redetect ?? stepped.datumMoved) : core.redetect,
    steppedOverlay: stepped.overlay,
    loadPose: stepped.loadPose,
    generate,
    // The running model build's job, whichever route builds it.
    generateJob: isStepped ? stepped.generateJob : flat.job,
    generating: isStepped ? stepped.generating : flat.generating,
    generateError: isStepped ? stepped.generateError : flat.error,
    generated: !isStepped && flat.completed,
    datumAnchor: stepped.datumAnchor,
    stereoModel, modelReadError,
  };
}

export type StereoCalibration = ReturnType<typeof useStereoCalibration>;
