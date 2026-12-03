import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchJson, postJson, errorMessage } from '@/lib/api';
import { fetchBasePaths } from '@/lib/configBody';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { POLL_INTERVAL_MS, isStartRefusal, parseJobStart, parseWarnings } from '@/lib/applyJob';

/**
 * The calibration method the self-calibration routes act on: they read the board from the
 * source's settings file for it and find the stereo model of the pair.
 */
const SELF_CAL_METHOD = 'stereo';

/** One iteration of the self-calibration convergence history. */
export interface SC2IterationRecord {
  iteration: number;
  rms_disparity: number;
  delta_z: number;
  delta_tilt_x: number;
  delta_tilt_y: number;
  cumulative_z: number;
  cumulative_tilt_x: number;
  cumulative_tilt_y: number;
}

/** A completed self-calibration result (assembled from the job's flat fields). */
export interface SC2Result {
  converged: boolean;
  n_iterations: number;
  z_offset: number;
  tilt_x: number;
  tilt_y: number;
  tilt_x_deg: number;
  tilt_y_deg: number;
  final_rms_disparity: number;
  history: SC2IterationRecord[];
  figures: string[];
}

/** The saved self_cal block on the stereo record. */
export interface SC2Status {
  has_self_calibration: boolean;
  baked: boolean;
  z_offset: number;
  tilt_x: number;
  tilt_y: number;
  tilt_x_deg: number;
  tilt_y_deg: number;
  converged: boolean;
  n_iterations: number;
  final_rms_disparity: number;
  n_images: number;
  window_size: number;
  overlap: number;
  source?: string;
  /** Number of bakes the total sheet spans (null for a block that predates the counter). */
  n_bakes: number | null;
  figures?: string[];
}

/**
 * Stereo self-calibration (Wieneke 2005) on the calibration backend. Loads the saved
 * stereo model + recorded PIV particle frames from a base_path dataset, recovers the
 * laser sheet (z_offset, tilt_x, tilt_y), and **bakes** that correction into both
 * cameras' extrinsics (the DaVis convention) so 3C reconstruction sits on the true
 * sheet. Six diagnostic figures are saved into the calibration source folder. To undo
 * a baked correction, regenerate the stereo model and re-run.
 */
export function useSelfCalibration(
  cam1: number,
  cam2: number,
  sourcePathIdx: number,
) {
  // Run parameters
  const [nImages, setNImages] = useState(20);
  const [windowSize, setWindowSize] = useState(64);
  const [overlap, setOverlap] = useState(50.0);
  const [applyFilters, setApplyFilters] = useState(true);
  const [basePathIdx, setBasePathIdx] = useState(0);
  const [basePaths, setBasePaths] = useState<string[]>([]);
  // Why the PIV dataset list could not be loaded, or null.
  const [basePathsError, setBasePathsError] = useState<string | null>(null);

  // Job
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<string | null>(null);
  const [jobProgress, setJobProgress] = useState(0);
  const [isRunning, setIsRunning] = useState(false);

  // Results + saved status
  const [result, setResult] = useState<SC2Result | null>(null);
  const [status, setStatus] = useState<SC2Status | null>(null);
  const [figures, setFigures] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The run's non-fatal warnings (particle frames not compared with the model's frame),
  // from the start response, then from each status poll; kept after the run settles.
  const [warnings, setWarnings] = useState<string[]>([]);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const calibrationFailure = useCalibrationFailure();

  const locator = useCallback(
    () => ({ method: SELF_CAL_METHOD, camera_pair: [cam1, cam2], source_path_idx: sourcePathIdx }),
    [cam1, cam2, sourcePathIdx],
  );

  // A served self-cal figure URL (cache-busted on result change via the figure list).
  const figureUrl = useCallback(
    (name: string) =>
      `/backend/calibration/self_cal/figure?name=${encodeURIComponent(name)}` +
      `&method=${SELF_CAL_METHOD}&camera_pair=${cam1},${cam2}&source_path_idx=${sourcePathIdx}`,
    [cam1, cam2, sourcePathIdx],
  );

  // Load the PIV datasets (config paths.base_paths) once so the user can pick the source
  // frames. A failure is shown in the panel: without the list the picker cannot be trusted.
  useEffect(() => {
    (async () => {
      try {
        setBasePaths(await fetchBasePaths());
        setBasePathsError(null);
      } catch (e) {
        setBasePathsError(`Could not load the PIV datasets: ${errorMessage(e)}`);
      }
    })();
  }, []);

  // Read the saved self_cal block + figure list for the current pair.
  const checkStatus = useCallback(async () => {
    setError(null);
    try {
      const q = `method=${SELF_CAL_METHOD}&camera_pair=${cam1},${cam2}&source_path_idx=${sourcePathIdx}`;
      const data = await fetchJson(`/backend/calibration/self_cal/result?${q}`);
      if (data.success === false) {
        // A stored block that cannot be read (e.g. stale) exists: show why, never "absent".
        setStatus(null);
        setFigures([]);
        setError(data.error || 'Saved self-calibration could not be read');
        return;
      }
      if (data.has_self_calibration) {
        setStatus(data);
        if (data.n_images) setNImages(data.n_images);
        if (data.window_size) setWindowSize(data.window_size);
        if (data.overlap) setOverlap(data.overlap);
      } else {
        setStatus(null);
      }
      setFigures(Array.isArray(data.figures) ? data.figures : []);
    } catch (e) {
      setError(`Failed to read saved self-calibration: ${calibrationFailure(sourcePathIdx, e)}`);
    }
  }, [cam1, cam2, sourcePathIdx, calibrationFailure]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  const pollJob = useCallback(
    async (id: string) => {
      try {
        const data = await fetchJson(`/backend/calibration/self_cal/status/${id}`);
        setWarnings(parseWarnings(data, 'self-calibration status'));
        setJobStatus(data.status);
        setJobProgress(data.progress ?? 0);
        if (data.status === 'completed') {
          setIsRunning(false);
          setResult({
            converged: !!data.converged,
            n_iterations: data.n_iterations ?? 0,
            z_offset: data.z_offset ?? 0,
            tilt_x: data.tilt_x ?? 0,
            tilt_y: data.tilt_y ?? 0,
            tilt_x_deg: data.tilt_x_deg ?? 0,
            tilt_y_deg: data.tilt_y_deg ?? 0,
            final_rms_disparity: data.final_rms_disparity ?? 0,
            history: data.history ?? [],
            figures: data.figures ?? [],
          });
          if (Array.isArray(data.figures)) setFigures(data.figures);
          checkStatus();
          if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
        } else if (data.status === 'failed') {
          setIsRunning(false);
          setError(data.error || 'Self-calibration failed');
          if (pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
        }
      } catch (e) {
        setIsRunning(false);
        setError(errorMessage(e));
        if (pollRef.current) {
          clearInterval(pollRef.current);
          pollRef.current = null;
        }
      }
    },
    [checkStatus],
  );

  const runSelfCalibration = useCallback(async () => {
    setError(null);
    setWarnings([]);
    setResult(null);
    setIsRunning(true);
    setJobProgress(0);
    setJobStatus('starting');
    try {
      const data = await postJson('/backend/calibration/self_cal/run', {
        ...locator(),
        base_path_idx: basePathIdx,
        n_images: nImages,
        window_size: windowSize,
        overlap,
        apply_filters: applyFilters,
      });
      const start = parseJobStart(data, 'self-calibration');
      if (start.kind === 'refused') {
        setError(`Self-calibration refused; no job started. ${start.error}`);
        setIsRunning(false);
        return;
      }
      setWarnings(start.warnings);
      setJobId(start.jobId);
      pollRef.current = setInterval(() => pollJob(start.jobId), POLL_INTERVAL_MS);
    } catch (e) {
      // A 400 is a refusal (a .pivraw run the reader refuses, particle images in another
      // frame than the model's); its text names the camera, the image and the field.
      const failure = calibrationFailure(sourcePathIdx, e);
      setError(isStartRefusal(e)
        ? `Self-calibration refused; no job started. ${failure}`
        : `Failed to start self-calibration: ${failure}`);
      setIsRunning(false);
    }
  }, [locator, basePathIdx, nImages, windowSize, overlap, applyFilters, pollJob, sourcePathIdx, calibrationFailure]);

  useEffect(
    () => () => {
      if (pollRef.current) clearInterval(pollRef.current);
    },
    [],
  );

  return {
    // Parameters
    nImages, setNImages,
    windowSize, setWindowSize,
    overlap, setOverlap,
    applyFilters, setApplyFilters,
    basePathIdx, setBasePathIdx, basePaths, basePathsError,

    // Job
    jobId, jobStatus, jobProgress, isRunning, runSelfCalibration,

    // Results + status
    result, status, figures, figureUrl,
    hasSelfCal: status?.has_self_calibration ?? false,

    // Error, warnings + actions
    error, warnings, checkStatus,
  };
}
