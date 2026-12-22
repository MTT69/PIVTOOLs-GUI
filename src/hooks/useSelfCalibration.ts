import { useState, useEffect, useCallback, useRef } from 'react';
import { fetchJson, postJson, errorMessage } from '@/lib/api';
import { fetchBasePaths } from '@/lib/configBody';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { POLL_INTERVAL_MS, isStartRefusal, parseJobStart } from '@/lib/applyJob';
import { type SC2Result, type SC2Status, readSelfCalResult, readSelfCalStatus } from '@/lib/selfCalibration';

/**
 * The calibration method the self-calibration routes act on: they read the board from the
 * source's settings file for it and find the stereo model of the pair.
 */
const SELF_CAL_METHOD = 'stereo';

/**
 * Stereo self-calibration (Wieneke 2005) on the calibration backend. Loads the saved
 * stereo model + recorded PIV particle frames from a base_path dataset, recovers the
 * laser sheet (z_offset, tilt_x, tilt_y), and **bakes** that correction into both
 * cameras' extrinsics (the DaVis convention) so 3C reconstruction sits on the true
 * sheet. Seven diagnostic figures are saved into the calibration source folder. To undo
 * a baked correction, regenerate the stereo model and re-run.
 *
 * `settingsNImages` is the source settings' `fit.self_cal_n_images` (null until they load).
 * `onBaked` runs when a run completes: the saved model has changed, and only reading it again
 * shows its new image scales.
 */
export function useSelfCalibration(
  cam1: number,
  cam2: number,
  sourcePathIdx: number,
  settingsNImages: number | null,
  onBaked: () => unknown,
) {
  // Run parameters. The image count is the user's entry, else the saved run's, else the
  // settings' fit.self_cal_n_images; reading a saved run clears the entry, so it shows.
  const [enteredNImages, setNImages] = useState<number | null>(null);
  const [savedNImages, setSavedNImages] = useState<number | null>(null);
  const nImages = enteredNImages ?? savedNImages ?? settingsNImages;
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

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // The poll timer outlives a change of pair or source, so it calls the latest `onBaked`: the one
  // it started with would load the earlier pair's model over the one now shown.
  const onBakedRef = useRef(onBaked);
  useEffect(() => { onBakedRef.current = onBaked; }, [onBaked]);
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
        setSavedNImages(null);
        setFigures([]);
        setError(data.error || 'Saved self-calibration could not be read');
        return;
      }
      if (typeof data.has_self_calibration !== 'boolean') {
        throw new Error(`self_cal/result: has_self_calibration is ${JSON.stringify(data.has_self_calibration)}, not true or false`);
      }
      if (data.has_self_calibration) {
        const saved = readSelfCalStatus(data);
        setStatus(saved);
        setSavedNImages(saved.n_images);
        setNImages(null);
        setWindowSize(saved.window_size);
        if (saved.overlap !== null) setOverlap(saved.overlap);
      } else {
        setStatus(null);
        setSavedNImages(null);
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
        setJobStatus(data.status);
        setJobProgress(data.progress ?? 0);
        if (data.status === 'completed') {
          setIsRunning(false);
          onBakedRef.current();
          const completed = readSelfCalResult(data);
          setResult(completed);
          setFigures(completed.figures);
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
    if (nImages === null) {
      setError('Self-calibration not started: the calibration settings have not loaded its image count (fit.self_cal_n_images).');
      return;
    }
    setError(null);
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
      setJobId(start.jobId);
      pollRef.current = setInterval(() => pollJob(start.jobId), POLL_INTERVAL_MS);
    } catch (e) {
      // A 400 is a refusal (e.g. a .pivraw run the reader refuses, a base path with no PIV
      // source, an unset calibration source); its text says why.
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
    hasSelfCal: status !== null,

    // Error + actions
    error, checkStatus,
  };
}
