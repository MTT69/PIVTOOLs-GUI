import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, backendError, errorMessage, fetchJson, type postJson } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import {
  type Pixel, type SnapAnswer, type StoredClicks, type ViewClickAnswer, type ViewClickEntry, type ViewState,
  clicksBody, readClicksIgnored, readFitViewCounts, readPoseSummary, readReasonText, readSequenceDatum, readSequenceId,
  requireViewAnswers, steppedDatumMoved, viewAnswers,
} from '@/lib/calibrationClicks';
import type { ClickTarget } from './useViewClicks';
import type { FrameDetection, ModelData } from './shared';

/** Poll interval of a stepped detect or fit job. */
const JOB_POLL_MS = 500;
/** Debounce of the saved-sequence probe after an input change (as for the flat routes). */
const RESTORE_DEBOUNCE_MS = 400;
/** The stepped routes answer stale saved detections (another board, an older detector) with 409. */
const STALE_DETECTIONS_STATUS = 409;
/** Stepped poses are numbered from the first calibration image. */
const FIRST_POSE = 1;

/** A stepped job's status reply: `complete_job`'s fields at top level once completed. */
type JobReply = { status: 'starting' | 'running' | 'completed' | 'failed'; error?: string } & Record<string, unknown>;

/** A pose's overlay payload (`_detection_payload`): dots only when the pose is labelled. */
interface PosePayload {
  status: string;
  image_points?: [number, number][];
  grid_indices?: [number, number][];
}

export interface SteppedPlanarOptions {
  /** False while the board is not stepped: the hook then does nothing and holds nothing. */
  enabled: boolean;
  camera: number | null;
  sourcePathIdx: number;
  datumFrame: number | null;
  /** The view count (null: every image from the first). */
  nViews: number | null;
  imageFormat: string;
  imageType: string;
  /** The tab's Δt text, numeric or null. */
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
 * One camera's stepped-board calibration through the stepped routes: detect the pose sequence
 * (a background job), read a saved one back, show each pose's status, snap and save clicks
 * against it, and fit the camera (a background job). Detections persist in the camera's
 * stepped model folder, so a reload restores them without detecting again.
 *
 * The clicks belong to the detection set they were made on: a save echoes the set's
 * `detection_stamp` and takes the stamp it answers (removing a pose's clicks re-detects that
 * pose, a new set), and a stale stamp or stale saved detections (made with another board)
 * ask the user to detect again (`redetect`).
 */
export function useSteppedPlanar({
  enabled, camera, sourcePathIdx, datumFrame, nViews, imageFormat, imageType, dt, refreshKey,
  beginGenerate, isGenerateCurrent, setGeneratedModel, post,
}: SteppedPlanarOptions) {
  const calibrationFailure = useCalibrationFailure();
  const [sequenceId, setSequenceId] = useState<string | null>(null);
  // The datum view the shown sequence was detected with: its datum snaps and its fit use this one.
  const [sequenceDatum, setSequenceDatum] = useState<number | null>(null);
  const [detectionStamp, setDetectionStamp] = useState<string | null>(null);
  const [views, setViews] = useState<ViewState[]>([]);
  const [overlay, setOverlay] = useState<Record<number, FrameDetection>>({});
  /** The poses a fit of the stored sequence fits, by camera (`n_fit_views`); null until one is read. */
  const [fitViewCounts, setFitViewCounts] = useState<Record<number, number> | null>(null);
  const [storedClicks, setStoredClicks] = useState<StoredClicks>({});
  const [detecting, setDetecting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Why the saved detections cannot be used and must be made again; null when they can. */
  const [redetect, setRedetect] = useState<string | null>(null);
  /** Why the last detection did not use the stored clicks (`clicks_ignored`); null when it did. */
  const [clicksIgnored, setClicksIgnored] = useState<string | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  // Bumped on every input change: replies issued before it are dropped.
  const gen = useRef(0);

  const clear = useCallback(() => {
    gen.current += 1;
    setSequenceId(null);
    setSequenceDatum(null);
    setDetectionStamp(null);
    setViews([]);
    setOverlay({});
    setFitViewCounts(null);
    setStoredClicks({});
    setRedetect(null);
    setClicksIgnored(null);
    setError(null);
    setGenerateError(null);
    setDetecting(false);
    setGenerating(false);
  }, []);

  /** Poll a job until it completes or fails; resolves null when an input change superseded it. */
  const pollJob = useCallback((statusUrl: string): Promise<JobReply | null> => {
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
        if (reply.status === 'completed' || reply.status === 'failed') resolve(reply);
        else setTimeout(() => { void tick(); }, JOB_POLL_MS);
      };
      void tick();
    });
  }, []);

  /**
   * Take a detected or restored sequence: its id, stamp, pose statuses, fitted-pose counts and the
   * datum overlay. Answers why the labelled datum view shows no dots, or null when it does (or is
   * not labelled).
   */
  const takeSequence = useCallback((data: Record<string, unknown>, cam: number, where: string): string | null => {
    const poses = (data.poses as Record<string, unknown> | undefined)?.[String(cam)];
    if (!Array.isArray(poses)) throw new Error(`${where}: the reply has no poses for camera ${cam}`);
    const nextViews: ViewState[] = poses.map((p) => readPoseSummary(p, cam, where).view);
    const counts = readFitViewCounts(data.n_fit_views, [cam], where);
    const stamp = data.detection_stamp;
    if (stamp !== null && typeof stamp !== 'string') {
      throw new Error(`${where}: detection_stamp is ${JSON.stringify(stamp)}, not a stamp or null`);
    }
    const datum = (data.datum_detection as Record<string, PosePayload> | undefined)?.[String(cam)];
    const datumIdx = readSequenceDatum(data.datum_frame_idx, where);
    const sequenceIdRead = readSequenceId(data.sequence_id, where);
    const datumDots = datum?.status === 'ok' && Array.isArray(datum.image_points) && datum.image_points.length > 0
      ? datum.image_points : null;
    setSequenceId(sequenceIdRead);
    setSequenceDatum(datumIdx);
    setDetectionStamp(stamp);
    setViews(nextViews);
    setFitViewCounts(counts);
    setOverlay(datumDots ? { [datumIdx]: { grid_points: datumDots, grid_indices: datum?.grid_indices } } : {});
    return datum?.status === 'ok' && !datumDots
      ? `The datum view (view ${datumIdx}) is labelled, but its dots did not come back from the backend, so none are drawn.`
      : null;
  }, []);

  /** Read the camera's saved sequence (detections and clicks), if any. */
  const restore = useCallback(async () => {
    if (!enabled || camera == null) return;
    const mine = gen.current;
    try {
      const data = await fetchJson<Record<string, unknown>>(
        `/backend/calibration/stepped/restore_sequence?method=planar&source_path_idx=${sourcePathIdx}&camera=${camera}`,
      );
      if (gen.current !== mine) return;
      if (!data.exists) {
        setSequenceId(null);
        setSequenceDatum(null);
        setDetectionStamp(null);
        setViews([]);
        setOverlay({});
        setFitViewCounts(null);
        setStoredClicks({});
        setRedetect(typeof data.stale_reason === 'string' ? data.stale_reason : null);
        return;
      }
      const dotsProblem = takeSequence(data, camera, 'restore_sequence');
      if (!data.clicks || typeof data.clicks !== 'object') throw new Error('restore_sequence: the reply carries no clicks');
      setStoredClicks(data.clicks as StoredClicks);
      setRedetect(null);
      setError(dotsProblem);
    } catch (e) {
      if (gen.current !== mine) return;
      setError(`Could not read the saved detections: ${calibrationFailure(sourcePathIdx, e)}`);
    }
  }, [enabled, camera, sourcePathIdx, takeSequence, calibrationFailure]);

  // A change of camera, source, images or board: drop what is shown and read the saved sequence.
  useEffect(() => {
    clear();
    if (!enabled || camera == null) return;
    const t = setTimeout(() => { void restore(); }, RESTORE_DEBOUNCE_MS);
    return () => clearTimeout(t);
    // restore reads the same inputs; listing them here is what re-reads on a change.
  }, [enabled, camera, sourcePathIdx, refreshKey, clear, restore]);

  /** Detect every pose of the camera (a background job), replacing the saved sequence. */
  const detect = useCallback(async () => {
    if (camera == null || datumFrame == null) return;
    setDetecting(true);
    setError(null);
    setRedetect(null);
    setClicksIgnored(null);
    const mine = gen.current;
    try {
      const start = await post('/backend/calibration/stepped/detect_sequence', {
        method: 'planar', camera, source_path_idx: sourcePathIdx, start_frame_idx: FIRST_POSE, datum_frame_idx: datumFrame,
        image_format: imageFormat, image_type: imageType,
        ...(nViews != null ? { num_frames: nViews } : {}),
      });
      const done = await pollJob(`/backend/calibration/stepped/detect_sequence/status/${start.job_id}`);
      if (done == null || gen.current !== mine) return;
      if (done.status === 'failed') {
        setError(`Detection failed: ${backendError(done.error, 'stepped/detect_sequence/status answered a failed job')}`);
        return;
      }
      if (typeof done.persisted !== 'boolean') {
        throw new Error(`the detect reply's persisted is ${JSON.stringify(done.persisted)}, not true or false`);
      }
      const notSaved = done.persisted ? null : readReasonText(done.persist_skipped, 'persist_skipped', 'detect_sequence');
      const dotsProblem = takeSequence(done, camera, 'detect_sequence');
      setClicksIgnored(readClicksIgnored(done.clicks_ignored, 'detect_sequence'));
      setStoredClicks({});
      if (notSaved !== null) {
        // The saved sequence is an older one: reading it back would show it as these detections
        // and clear this warning, so the fresh detections stay on screen with it.
        // The backend's clause says the detections were not saved and why.
        setError([`Detected, but Generate cannot use these detections: ${notSaved}.`, dotsProblem].filter(Boolean).join(' '));
        return;
      }
      setError(dotsProblem);
      // The saved clicks of the earlier set are read back where the stamp still matches.
      void restore();
    } catch (e) {
      if (gen.current !== mine) return;
      setError(`Detection failed: ${calibrationFailure(sourcePathIdx, e)}`);
    } finally {
      if (gen.current === mine) setDetecting(false);
    }
  }, [camera, datumFrame, sourcePathIdx, imageFormat, imageType, nViews, pollJob, takeSequence, restore,
      calibrationFailure, post]);

  /** Fetch one pose's dots for the overlay (the datum's come with the sequence). */
  const loadPose = useCallback(async (frame: number) => {
    if (camera == null || sequenceId == null || overlay[frame]) return;
    const view = views.find((v) => v.frame === frame);
    if (!view || view.status !== 'ok') return;
    const mine = gen.current;
    try {
      const d = await fetchJson<PosePayload>(
        `/backend/calibration/stepped/sequence_pose_detection?sequence_id=${sequenceId}&camera=${camera}&frame_idx=${frame}`,
      );
      if (gen.current !== mine) return;
      if (d.status !== 'ok' || !Array.isArray(d.image_points) || d.image_points.length === 0) {
        setError(`View ${frame} is labelled in the list, but its detection came back ${d.status === 'ok' ? 'with no dots' : `as ${JSON.stringify(d.status)}`}, so none are drawn.`);
        return;
      }
      const dots = d.image_points;
      setOverlay((prev) => ({ ...prev, [frame]: { grid_points: dots, grid_indices: d.grid_indices } }));
    } catch (e) {
      if (gen.current !== mine) return;
      setError(`Could not read view ${frame}'s dots: ${errorMessage(e)}`);
    }
  }, [camera, sequenceId, overlay, views]);

  /** Why the shown sequence's datum is not the form's Datum view (detect again), null when it is. */
  const datumMoved = sequenceId == null ? null : steppedDatumMoved(sequenceDatum, datumFrame);

  /**
   * Snap a click on the datum pose to its dot; other poses keep the clicked pixel. The route snaps
   * against the sequence's datum, so a sequence detected with another datum view is refused.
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
   * Save (or with null, remove) the clicks of poses of one camera; answers each pose's status, in
   * order. A save answers the stamp of the set it leaves saved, which the next save echoes. A save
   * that wrote nothing answers its refused poses when every pose was refused, and throws its
   * error otherwise.
   */
  const saveClicks = useCallback(async (entries: readonly ViewClickEntry[]): Promise<ViewClickAnswer[]> => {
    const cameras = new Set(entries.map((e) => e.camera));
    if (cameras.size !== 1) throw new Error(`a planar click save names one camera, not ${cameras.size}`);
    const mine = gen.current;
    const data = await post('/backend/calibration/stepped/inputs/save', {
      method: 'planar', camera: entries[0].camera, source_path_idx: sourcePathIdx, detection_stamp: detectionStamp,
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
  }, [sourcePathIdx, detectionStamp, restore, post]);

  /**
   * Fit the camera from its saved sequence and clicks (a background job). `originMm` is the
   * typed origin: [X, Y] mm, null to clear a stored one (the origin at world (0, 0)), or
   * undefined to send none (camera 1's datum clicks name the origin).
   */
  const generate = useCallback(async (originMm: Pixel | null | undefined) => {
    if (camera == null) return;
    const token = beginGenerate();
    const mine = gen.current;
    setGenerating(true);
    setGenerateError(null);
    try {
      const start = await post('/backend/calibration/stepped/generate_model', {
        method: 'planar', camera, source_path_idx: sourcePathIdx,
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
      setGeneratedModel(token, done, 'stepped/generate_model');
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
  }, [camera, sourcePathIdx, sequenceId, dt, beginGenerate, isGenerateCurrent, setGeneratedModel, pollJob,
      calibrationFailure, post]);

  return {
    sequenceId, views, overlay, fitViewCounts, storedClicks, detecting, generating, error, redetect, clicksIgnored,
    generateError, datumMoved,
    detect, loadPose, snap, saveClicks, generate,
  };
}

export type SteppedPlanar = ReturnType<typeof useSteppedPlanar>;
