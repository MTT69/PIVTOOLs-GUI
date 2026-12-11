import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, backendError, errorMessage, fetchJson, type postJson } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import {
  type Pixel, type SnapAnswer, type StoredClicks, type ViewClickAnswer, type ViewClickEntry, type ViewState,
  clicksBody, readClicksIgnored, readFitViewCounts, readPoseSummary, readReasonText, readSequenceDatum, readSequenceId,
  readViewStatus, requireViewAnswers, steppedDatumMoved, viewAnswers,
} from '@/lib/calibrationClicks';
import type { LevelledDots } from '@/lib/steppedOverlay';
import type { ClickTarget } from './useViewClicks';
import type { ModelData } from './shared';

/** Poll interval of a stepped detect or fit job. */
const JOB_POLL_MS = 500;
/** Debounce of the saved-sequence probe after an input change (as for the flat routes). */
const RESTORE_DEBOUNCE_MS = 400;
/** The stepped routes answer stale saved detections (another board, an older detector) with 409. */
const STALE_DETECTIONS_STATUS = 409;
/** Stepped poses are numbered from the first calibration image. */
const FIRST_POSE = 1;

/** A stepped job's status reply: `complete_job`'s fields at top level once completed. */
type JobReply = {
  status: 'starting' | 'running' | 'completed' | 'failed';
  progress?: number;
  error?: string;
} & Record<string, unknown>;

/** How a camera's datum view was labelled for a fit: by the board's fiducials or by its clicks. */
export type DatumAnchor = 'fiducials' | 'clicks';

/** One pose's labelled dots: pixel, drawing index (i, j), lattice ("A" or "B") and level (0 near, 1 far). */
export type SteppedPose = LevelledDots;

/** One camera's datum pose: the dots on its near and far levels (`poses[].n_near`, `n_far`). */
export interface DatumLevels {
  camera: number;
  frame: number;
  nNear: number;
  nFar: number;
}

/** A pose payload (`_detection_payload`): its status, and its labelled dots when it is ok. */
interface PosePayload {
  status: unknown;
  reason?: unknown;
  image_points?: unknown;
  grid_indices?: unknown;
  lattice?: unknown;
  level?: unknown;
}

/** An ok pose's dots, checked: four arrays of one length. Throws naming what is wrong. */
function readPose(payload: PosePayload, where: string): SteppedPose {
  const { image_points: points, grid_indices: indices, lattice, level } = payload;
  if (!Array.isArray(points) || !Array.isArray(indices) || !Array.isArray(lattice) || !Array.isArray(level)) {
    throw new Error(`${where}: a labelled pose carries no dots, drawing indices, lattices or levels`);
  }
  const n = points.length;
  if (n === 0) throw new Error(`${where}: the pose is labelled but carries no dots`);
  if (indices.length !== n || lattice.length !== n || level.length !== n) {
    throw new Error(`${where}: the pose's dots, indices, lattices and levels differ in length`);
  }
  return { points: points as Pixel[], indices: indices as [number, number][], lattice: lattice as string[], level: level as number[] };
}

/** A job's `datum_anchor` (`{"<camera>": fiducials | clicks}`), checked. */
function readAnchors(value: unknown, cameras: readonly number[]): Record<number, DatumAnchor> {
  const raw = value as Record<string, unknown> | null | undefined;
  const out: Record<number, DatumAnchor> = {};
  for (const cam of cameras) {
    const a = raw?.[String(cam)];
    if (a !== 'fiducials' && a !== 'clicks') {
      throw new Error(`the fit's datum_anchor of camera ${cam} is ${JSON.stringify(a)}, not fiducials or clicks`);
    }
    out[cam] = a;
  }
  return out;
}

export interface SteppedStereoOptions {
  /** False while the board is not stepped: the hook then does nothing and holds nothing. */
  enabled: boolean;
  /** The camera pair, camera 1 first; null until the settings load. Memoised: a new array re-reads. */
  pair: readonly [number, number] | null;
  sourcePathIdx: number;
  datumFrame: number | null;
  /** The view count (null: every image from the first). */
  nViews: number | null;
  imageFormat: string;
  imageType: string;
  /** The tab's Δt, numeric or null. */
  dt: number | null;
  /** Changes whenever the images or the saved board change: the saved sequence is read again. */
  refreshKey: string;
  /** Show a fit's answer at once and reload the saved model (the core's generate hand-off). */
  beginGenerate: () => number;
  isGenerateCurrent: (token: number) => boolean;
  setGeneratedModel: (token: number, data: ModelData, route: string) => boolean;
  /**
   * POST to a stepped route once the source's settings file holds the tab's form (the core's
   * `postSettled`): the routes read the board and the stereo configuration from that file.
   */
  post: typeof postJson;
}

/**
 * A camera pair's stepped-board calibration through the stepped routes: detect one pose
 * sequence for both cameras (a background job), read a saved one back, show each pose's status
 * per camera, snap and save clicks against it, and fit the stereo pinhole model (a background
 * job). Detections persist in the pair's stepped model folder, so a reload restores them
 * without detecting again.
 *
 * The clicks belong to the detection set they were made on: a save echoes the set's
 * `detection_stamp` and takes the stamp it answers (removing a pose's clicks re-detects that
 * pose, a new set), and a stale stamp or stale saved detections (made with another board)
 * ask the user to detect again (`redetect`). The stereo configuration and the model come from
 * the source's settings file, never from a request.
 */
export function useSteppedStereo({
  enabled, pair, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dt, refreshKey,
  beginGenerate, isGenerateCurrent, setGeneratedModel, post,
}: SteppedStereoOptions) {
  const calibrationFailure = useCalibrationFailure();
  const [sequenceId, setSequenceId] = useState<string | null>(null);
  // The datum view the shown sequence was detected with: its datum snaps and its fit use this one.
  const [sequenceDatum, setSequenceDatum] = useState<number | null>(null);
  const [detectionStamp, setDetectionStamp] = useState<string | null>(null);
  const [views, setViews] = useState<ViewState[]>([]);
  const [datumLevels, setDatumLevels] = useState<DatumLevels[]>([]);
  // Labelled dots by camera, then pose; the datum's come with the sequence, the rest on demand.
  const [overlay, setOverlay] = useState<Record<number, Record<number, SteppedPose>>>({});
  /** The poses a fit of the stored sequence fits, by camera (`n_fit_views`); null until one is read. */
  const [fitViewCounts, setFitViewCounts] = useState<Record<number, number> | null>(null);
  const [storedClicks, setStoredClicks] = useState<StoredClicks>({});
  const [detecting, setDetecting] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Why the saved detections cannot be used and must be made again; null when they can. */
  const [redetect, setRedetect] = useState<string | null>(null);
  /** Why the last detection did not use the stored clicks (`clicks_ignored`); null when it did. */
  const [clicksIgnored, setClicksIgnored] = useState<string | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  /** How each camera's datum was labelled in the last fit of this session. */
  const [datumAnchor, setDatumAnchor] = useState<Record<number, DatumAnchor> | null>(null);
  // Bumped on every input change: replies issued before it are dropped.
  const gen = useRef(0);

  const clear = useCallback(() => {
    gen.current += 1;
    setSequenceId(null);
    setSequenceDatum(null);
    setDetectionStamp(null);
    setViews([]);
    setDatumLevels([]);
    setOverlay({});
    setFitViewCounts(null);
    setStoredClicks({});
    setRedetect(null);
    setClicksIgnored(null);
    setError(null);
    setGenerateError(null);
    setDatumAnchor(null);
    setDetecting(false);
    setProgress(null);
    setGenerating(false);
  }, []);

  /** Poll a job until it completes or fails; resolves null when an input change superseded it. */
  const pollJob = useCallback((statusUrl: string, onProgress?: (p: number) => void): Promise<JobReply | null> => {
    const mine = gen.current;
    return new Promise((resolve) => {
      const tick = async () => {
        if (gen.current !== mine) { resolve(null); return; }
        let reply: JobReply;
        try {
          reply = await fetchJson<JobReply>(statusUrl);
        } catch (e) {
          resolve({ status: 'failed', error: errorMessage(e) });
          return;
        }
        if (gen.current !== mine) { resolve(null); return; }
        if (typeof reply.progress === 'number') onProgress?.(reply.progress);
        if (reply.status === 'completed' || reply.status === 'failed') resolve(reply);
        else setTimeout(() => { void tick(); }, JOB_POLL_MS);
      };
      void tick();
    });
  }, []);

  /** Take a detected or restored sequence: its id, stamp, both cameras' pose statuses and datum dots. */
  const takeSequence = useCallback((data: Record<string, unknown>, cams: readonly [number, number], where: string) => {
    const poses = data.poses as Record<string, unknown> | undefined;
    const datum = data.datum_detection as Record<string, PosePayload> | undefined;
    const datumIdx = readSequenceDatum(data.datum_frame_idx, where);
    const sequenceIdRead = readSequenceId(data.sequence_id, where);
    const nextViews: ViewState[] = [];
    const nextLevels: DatumLevels[] = [];
    const nextOverlay: Record<number, Record<number, SteppedPose>> = {};
    for (const cam of cams) {
      const list = poses?.[String(cam)];
      if (!Array.isArray(list)) throw new Error(`${where}: the reply has no poses for camera ${cam}`);
      for (const raw of list) {
        const p = readPoseSummary(raw, cam, where);
        nextViews.push(p.view);
        if (p.view.frame === datumIdx) nextLevels.push({ camera: cam, frame: datumIdx, nNear: p.nNear, nFar: p.nFar });
      }
      const d = datum?.[String(cam)];
      if (!d) throw new Error(`${where}: the reply has no datum detection for camera ${cam}`);
      const status = readViewStatus(d.status, `${where}: camera ${cam}'s datum view`);
      nextOverlay[cam] = status === 'ok' ? { [datumIdx]: readPose(d, `${where}: camera ${cam}'s datum view`) } : {};
    }
    const counts = readFitViewCounts(data.n_fit_views, cams, where);
    const stamp = data.detection_stamp;
    if (stamp !== null && typeof stamp !== 'string') {
      throw new Error(`${where}: detection_stamp is ${JSON.stringify(stamp)}, not a stamp or null`);
    }
    setSequenceId(sequenceIdRead);
    setSequenceDatum(datumIdx);
    setDetectionStamp(stamp);
    setFitViewCounts(counts);
    setViews(nextViews);
    setDatumLevels(nextLevels);
    setOverlay(nextOverlay);
  }, []);

  /** Read the pair's saved sequence (detections and clicks), if any. */
  const restore = useCallback(async () => {
    if (!enabled || pair == null) return;
    const mine = gen.current;
    try {
      const data = await fetchJson<Record<string, unknown>>(
        `/backend/calibration/stepped/restore_sequence?method=stereo&source_path_idx=${sourcePathIdx}&camera_pair=${pair.join(',')}`,
      );
      if (gen.current !== mine) return;
      if (!data.exists) {
        setSequenceId(null);
        setSequenceDatum(null);
        setDetectionStamp(null);
        setViews([]);
        setDatumLevels([]);
        setOverlay({});
        setFitViewCounts(null);
        setStoredClicks({});
        setRedetect(typeof data.stale_reason === 'string' ? data.stale_reason : null);
        return;
      }
      takeSequence(data, pair, 'restore_sequence');
      if (!data.clicks || typeof data.clicks !== 'object') throw new Error('restore_sequence: the reply carries no clicks');
      setStoredClicks(data.clicks as StoredClicks);
      setRedetect(null);
      setError(null);
    } catch (e) {
      if (gen.current !== mine) return;
      setError(`Could not read the saved detections: ${calibrationFailure(sourcePathIdx, e)}`);
    }
  }, [enabled, pair, sourcePathIdx, takeSequence, calibrationFailure]);

  // A change of pair, source, images or board: drop what is shown and read the saved sequence.
  useEffect(() => {
    clear();
    if (!enabled || pair == null) return;
    const t = setTimeout(() => { void restore(); }, RESTORE_DEBOUNCE_MS);
    return () => clearTimeout(t);
    // restore reads the same inputs; listing them here is what re-reads on a change.
  }, [enabled, pair, sourcePathIdx, refreshKey, clear, restore]);

  /** Detect every pose of both cameras (a background job), replacing the saved sequence. */
  const detect = useCallback(async () => {
    if (pair == null || datumFrame == null) return;
    setDetecting(true);
    setProgress(0);
    setError(null);
    setRedetect(null);
    setClicksIgnored(null);
    const mine = gen.current;
    try {
      const start = await post('/backend/calibration/stepped/detect_sequence', {
        method: 'stereo', camera_pair: pair, source_path_idx: sourcePathIdx,
        start_frame_idx: FIRST_POSE, datum_frame_idx: datumFrame,
        image_format: imageFormat, image_type: imageType,
        ...(nViews != null ? { num_frames: nViews } : {}),
      });
      const done = await pollJob(`/backend/calibration/stepped/detect_sequence/status/${start.job_id}`, setProgress);
      if (done == null || gen.current !== mine) return;
      if (done.status === 'failed') {
        setError(`Detection failed: ${backendError(done.error, 'stepped/detect_sequence/status answered a failed job')}`);
        return;
      }
      if (typeof done.persisted !== 'boolean') {
        throw new Error(`the detect reply's persisted is ${JSON.stringify(done.persisted)}, not true or false`);
      }
      const notSaved = done.persisted ? null : readReasonText(done.persist_skipped, 'persist_skipped', 'detect_sequence');
      takeSequence(done, pair, 'detect_sequence');
      setClicksIgnored(readClicksIgnored(done.clicks_ignored, 'detect_sequence'));
      setStoredClicks({});
      if (notSaved !== null) {
        // The saved sequence is an older one: reading it back would show it as these detections
        // and clear this warning, so the fresh detections stay on screen with it.
        // The backend's clause says the detections were not saved and why.
        setError(`Detected, but Generate cannot use these detections: ${notSaved}.`);
        return;
      }
      // The saved clicks of the earlier set are read back where the stamp still matches.
      void restore();
    } catch (e) {
      if (gen.current !== mine) return;
      setError(`Detection failed: ${calibrationFailure(sourcePathIdx, e)}`);
    } finally {
      if (gen.current === mine) {
        setDetecting(false);
        setProgress(null);
      }
    }
  }, [pair, datumFrame, sourcePathIdx, imageFormat, imageType, nViews, pollJob, takeSequence, restore,
      calibrationFailure, post]);

  /** Fetch one ok pose's dots for the overlay (each datum's come with the sequence). */
  const loadPose = useCallback(async (camera: number, frame: number) => {
    if (sequenceId == null || overlay[camera]?.[frame]) return;
    const view = views.find((v) => v.camera === camera && v.frame === frame);
    if (!view || view.status !== 'ok') return;
    const mine = gen.current;
    try {
      const d = await fetchJson<PosePayload>(
        `/backend/calibration/stepped/sequence_pose_detection?sequence_id=${sequenceId}&camera=${camera}&frame_idx=${frame}`,
      );
      if (gen.current !== mine) return;
      const where = `camera ${camera}, view ${frame}`;
      if (readViewStatus(d.status, where) !== 'ok') return;
      const pose = readPose(d, where);
      setOverlay((prev) => ({ ...prev, [camera]: { ...(prev[camera] ?? {}), [frame]: pose } }));
    } catch (e) {
      if (gen.current !== mine) return;
      setError(`Could not read camera ${camera}, view ${frame}'s dots: ${errorMessage(e)}`);
    }
  }, [sequenceId, overlay, views]);

  /** Why the shown sequence's datum is not the form's Datum view (detect again), null when it is. */
  const datumMoved = sequenceId == null ? null : steppedDatumMoved(sequenceDatum, datumFrame);

  /**
   * Snap a click on a camera's datum pose to its dot; other poses keep the clicked pixel. The
   * route snaps against the sequence's datum, so a sequence detected with another datum view is refused.
   */
  const snap = useCallback(async (target: ClickTarget, px: number, py: number): Promise<SnapAnswer | null> => {
    if (target.frame !== datumFrame) return null;
    if (sequenceId == null) throw new Error('detect the board first');
    if (datumMoved !== null) throw new Error(datumMoved);
    return post('/backend/calibration/stepped/snap_fiducial', {
      sequence_id: sequenceId, camera: target.camera, click_x: px, click_y: py,
    });
  }, [datumFrame, sequenceId, datumMoved, post]);

  /**
   * Save (or with null, remove) the clicks of poses, one or both cameras' in one request; answers
   * each pose's status, in order. A save answers the stamp of the set it leaves saved, which the
   * next save echoes. A save that wrote nothing answers its refused poses when every pose was
   * refused, and throws its error otherwise.
   */
  const saveClicks = useCallback(async (entries: readonly ViewClickEntry[]): Promise<ViewClickAnswer[]> => {
    if (pair == null) throw new Error('the camera pair is not loaded');
    const mine = gen.current;
    const data = await post('/backend/calibration/stepped/inputs/save', {
      method: 'stereo', camera_pair: pair, source_path_idx: sourcePathIdx, detection_stamp: detectionStamp,
      clicks: clicksBody(entries),
    });
    const answers = viewAnswers(data.views, entries);
    if (!data.success) {
      const error = backendError(data.error, 'stepped/inputs/save answered success false');
      if (data.stale) setRedetect(error);
      if (answers.every((a) => a?.status === 'refused')) return answers as ViewClickAnswer[];
      throw new Error(error);
    }
    if (typeof data.detection_stamp !== 'string') {
      throw new Error(`the save answered detection_stamp ${JSON.stringify(data.detection_stamp)}, not a stamp`);
    }
    if (gen.current === mine) setDetectionStamp(data.detection_stamp);
    const read = requireViewAnswers(answers, entries, 'stepped/inputs/save');
    void restore();
    return read;
  }, [pair, sourcePathIdx, detectionStamp, restore, post]);

  /**
   * Fit the stereo model. `originMm` is the typed origin: [X, Y] mm, null to clear a stored one
   * (the origin at world (0, 0)), or undefined to send none (camera 1's datum clicks name it).
   */
  const generate = useCallback(async (originMm: Pixel | null | undefined) => {
    if (pair == null) return;
    const token = beginGenerate();
    const mine = gen.current;
    setGenerating(true);
    setGenerateError(null);
    setDatumAnchor(null);
    try {
      const start = await post('/backend/calibration/stepped/generate_model', {
        method: 'stereo', camera_pair: pair, source_path_idx: sourcePathIdx,
        ...(sequenceId != null ? { sequence_id: sequenceId } : {}),
        ...(dt != null ? { dt } : {}),
        ...(originMm !== undefined ? { origin_mm: originMm } : {}),
      });
      const done = await pollJob(`/backend/calibration/stepped/generate_model/status/${start.job_id}`);
      if (done == null || gen.current !== mine || !isGenerateCurrent(token)) return;
      if (done.status === 'failed') {
        setGenerateError(backendError(done.error, 'stepped/generate_model/status answered a failed job'));
        return;
      }
      const anchors = readAnchors(done.datum_anchor, pair);
      // The fit is in the pair's order and names its angle relative_angle_deg.
      setGeneratedModel(
        token, { ...done, stereo_angle_deg: done.relative_angle_deg, cam1: pair[0], cam2: pair[1] }, 'stepped/generate_model',
      );
      setDatumAnchor(anchors);
    } catch (e) {
      if (gen.current !== mine) return;
      if (e instanceof ApiError && e.status === STALE_DETECTIONS_STATUS) {
        setRedetect(errorMessage(e));
        return;
      }
      setGenerateError(calibrationFailure(sourcePathIdx, e));
    } finally {
      if (gen.current === mine) setGenerating(false);
    }
  }, [pair, sourcePathIdx, sequenceId, dt, beginGenerate, isGenerateCurrent, setGeneratedModel, pollJob,
      calibrationFailure, post]);

  return {
    sequenceId, views, datumLevels, overlay, fitViewCounts, storedClicks, detecting, progress, generating, error, redetect,
    clicksIgnored, generateError, datumAnchor, datumMoved,
    detect, loadPose, snap, saveClicks, generate,
  };
}

export type SteppedStereo = ReturnType<typeof useSteppedStereo>;
