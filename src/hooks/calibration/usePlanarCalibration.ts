import { useCallback, useEffect, useMemo, useState } from 'react';
import { backendError } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { boardBackend } from '@/lib/calibrationBoard';
import { STEPPED_JOINT_PINHOLE_ONLY } from '@/lib/jointCalibration';
import type { ViewOverlay } from '@/lib/boardOverlay';
import { type ModelData, type SidecarSettings, numOrNull } from './shared';
import { type MethodAdapter, useCalibrationCore } from './useCalibrationCore';
import { useBoardClicks } from './useBoardClicks';
import { useSteppedPlanar } from './useSteppedPlanar';
import { useJointSolve } from './useJointSolve';
import { useJointTies } from './useJointTies';

/** The Planar tab's two models (`methods.planar.model_type`); a stepped board fits polynomial as a 3D polynomial. */
export const PLANAR_MODEL_TYPES = ['polynomial', 'pinhole'] as const;
export type PlanarModelType = (typeof PLANAR_MODEL_TYPES)[number];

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
 * The Planar tab: one camera's model from views of a board, or a multi-camera rig's joint model,
 * on the shared core (mono).
 *
 * The rig and the board decide the route. A multi-camera rig uses the joint routes on any board
 * (`core.multiCamera`: the core then holds every rig camera; on a stepped board each origin click
 * names its level and the fit is the pinhole). A single camera uses the flat routes on a dot or
 * ChArUco board and the stepped routes on a stepped board. Every view is detected and shown with its status;
 * the frame camera's datum view (the single camera, or the rig's lowest-numbered camera) may be
 * clicked to set the frame. Single camera: the views that need
 * clicks are clicked or skipped. Multi-camera: an image the board does not label is tied to a
 * labelled one, placed by its board index, or skipped (`ties`).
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
  const {
    camera, sourcePathIdx, datumFrame, imageFormat, imageType, nViews, board, viewerRefreshKey, method, multiCamera,
  } = core;
  const {
    beginGenerate, isGenerateCurrent, setGeneratedModel, noteGenerateReply, detectAllViews, postSettled, loadModel,
    restoreDetections,
  } = core;
  const backend = board ? boardBackend(board) : null;
  const isStepped = backend === 'stepped';
  /** Whether the single-camera stepped routes serve the tab: a stepped board on one camera. */
  const steppedRoutes = isStepped && !multiCamera;
  /** Why Calibrate cannot run on this model choice, null when it can: a stepped rig's joint solve is pinhole only. */
  const modelRefused = multiCamera && isStepped && modelType === 'polynomial' ? STEPPED_JOINT_PINHOLE_ONLY : null;
  const dtValue = numOrNull(core.dt);

  const stepped = useSteppedPlanar({
    enabled: steppedRoutes, camera, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dt: dtValue,
    refreshKey: `${viewerRefreshKey}|${core.sourceEpoch}`,
    beginGenerate, isGenerateCurrent, setGeneratedModel, post: postSettled,
  });
  const { generate: steppedGenerate, detect: steppedDetect } = stepped;

  // The clicks, skips, typed origin, Calibrate gate and fix_k2 box, shared with the Stereo tab.
  const boardClicks = useBoardClicks({ core, isStepped, stepped, pinholeFit: modelType === 'pinhole' });
  const { generateOrigin, selectionKey } = boardClicks;
  const generateBlocked = modelRefused ?? boardClicks.generateBlocked;
  const ties = useJointTies({ core, snap: boardClicks.snap, stepped: isStepped, selectionKey });

  const overlay: Record<number, ViewOverlay> = steppedRoutes
    ? stepped.overlay
    : (camera != null ? core.detections[camera] ?? {} : {});

  // ---------- Generate ----------
  const [generateState, setGenerateState] = useState<GenerateState | null>(null);
  useEffect(() => { setGenerateState(null); }, [selectionKey]);
  const jointSolve = useJointSolve(selectionKey, postSettled);
  const { generate: jointGenerate } = jointSolve;

  const generate = useCallback(async () => {
    if (camera == null || generateBlocked !== null) return;
    if (multiCamera) {
      const token = beginGenerate();
      await jointGenerate({ method, source_path_idx: sourcePathIdx }, () => {
        if (!isGenerateCurrent(token)) return;
        void loadModel();
        void restoreDetections();
      });
      return;
    }
    if (steppedRoutes) {
      setGenerateState({ status: 'running' });
      await steppedGenerate(generateOrigin);
      setGenerateState(null);
      return;
    }
    const token = beginGenerate();
    setGenerateState({ status: 'running' });
    try {
      const data = await postSettled('/backend/calibration/generate_model', {
        method, camera, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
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
      setGeneratedModel(token, data, 'generate_model');
      noteGenerateReply(data);
      setGenerateState({ status: 'completed' });
    } catch (e) {
      if (!isGenerateCurrent(token)) { setGenerateState(null); return; }
      setGenerateState({ status: 'failed', error: calibrationFailure(sourcePathIdx, e) });
    }
  }, [camera, generateBlocked, multiCamera, postSettled, jointGenerate, loadModel, restoreDetections,
      generateOrigin, steppedRoutes, steppedGenerate, method, beginGenerate, isGenerateCurrent,
      setGeneratedModel, noteGenerateReply, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dtValue,
      calibrationFailure]);

  /** Detect every view again, with the route the board uses. */
  const detect = useCallback(async () => {
    if (steppedRoutes) await steppedDetect();
    else await detectAllViews();
  }, [steppedRoutes, steppedDetect, detectAllViews]);

  return {
    core, backend, isStepped, steppedRoutes, multiCamera,
    modelType, setModelType, minCorners, setMinCorners, modelRefused,
    ...boardClicks, generateBlocked, overlay, ties,
    detect, detecting: steppedRoutes ? stepped.detecting : core.detecting,
    // The single-camera Detect's job (views detected of how many); a multi-camera Detect is one request.
    detectJob: steppedRoutes ? stepped.detectJob : core.detectJob,
    detectError: steppedRoutes ? stepped.error : core.detectError,
    clicksIgnored: steppedRoutes ? stepped.clicksIgnored : core.clicksIgnored,
    // A stepped sequence detected with another datum view is a reason to detect again, too.
    redetect: steppedRoutes ? (stepped.redetect ?? stepped.datumMoved) : core.redetect,
    loadPose: stepped.loadPose,
    generate,
    // A multi-camera solve's progress, completion and failure are its job's (`jointJob`).
    jointJob: jointSolve.jobStatus,
    generating: multiCamera ? jointSolve.generating
      : steppedRoutes ? stepped.generating : generateState?.status === 'running',
    generateError: steppedRoutes ? stepped.generateError : (generateState?.status === 'failed' ? generateState.error : null),
    generated: !steppedRoutes && generateState?.status === 'completed',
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
