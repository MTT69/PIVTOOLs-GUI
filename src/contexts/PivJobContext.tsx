"use client";

import React, { createContext, useContext, useState, useEffect, useRef, useCallback, ReactNode } from 'react';
import { fetchJson, postJson, errorMessage, ApiError } from '@/lib/api';
import { ANY_NUMBER, parseNumberField } from '@/lib/numberField';
import { ConfigPaths, DatasetPaths, jobPanelShown, launchedPaths } from '@/lib/jobPaths';

const POLL_INTERVAL_MS = 1000;
const IMAGE_INTERVAL_MS = 3000;
const STALE_JOB_HOURS = 24;
// The console panel only ever shows a tail. Requesting one keeps both the server-side
// read and the payload flat instead of growing with the length of the run.
const LOG_TAIL_LINES = 500;

/**
 * How get_uncalibrated_image's 404 begins when the frame's vector file is not on disk yet
 * (`load_piv_result` in `pivtools_gui/plotting/app/shared_utils.py`). The live preview skips that
 * frame until a later poll; every other 404 (a missing coordinates.mat, an unreadable vector
 * file) means a damaged result and is shown as the preview's error.
 */
const VECTOR_FILE_NOT_WRITTEN = 'PIV result file not found: ';

/** True when `e` is get_uncalibrated_image's answer that the frame's vector file is not written yet. */
function isVectorFileNotWritten(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404 && e.message.startsWith(VECTOR_FILE_NOT_WRITTEN);
}

/** `status` of the backend's 409 when an ensemble resume finds a different PIVTOOLs version (`pivtools_gui/app.py` run_piv). */
export const CODE_VERSION_CHANGED = 'code_version_changed';

// Storage keys for localStorage persistence
const STORAGE_KEY_INSTANTANEOUS = 'pivtools_instantaneous_job';
const STORAGE_KEY_ENSEMBLE = 'pivtools_ensemble_job';

interface StatusImage {
  src: string | null;
  error: string | null;
}

// The job's state as /backend/piv_status reports it.
type JobState = 'running' | 'completed' | 'failed' | 'cancelled';
const JOB_STATES: readonly JobState[] = ['running', 'completed', 'failed', 'cancelled'];

// One dataset unit (source path x camera) whose run manifest says failed.
export interface UnitFailure {
  pathIdx: number;
  camera: number;
  error: string | null;
}

function readJobState(status: { state?: unknown }): JobState {
  const state = status.state;
  if (typeof state === 'string' && (JOB_STATES as readonly string[]).includes(state)) {
    return state as JobState;
  }
  throw new Error(`piv_status returned no valid job state (got ${JSON.stringify(state)})`);
}

// One entry of get_uncalibrated_count's "units" list.
interface RawUnitStatus {
  path_idx: number;
  camera: number;
  status: 'running' | 'complete' | 'failed' | null;
  error: string | null;
}

function readUnitFailures(units: unknown): UnitFailure[] {
  if (!Array.isArray(units)) {
    throw new Error('get_uncalibrated_count returned no units list');
  }
  return (units as RawUnitStatus[])
    .filter(u => u.status === 'failed')
    .map(u => ({ pathIdx: u.path_idx, camera: u.camera, error: u.error ?? null }));
}

interface PivJobState {
  jobId: string | null;
  // null until a job has been started in this session.
  jobState: JobState | null;
  // The failed job's error line, from the run itself.
  jobError: string | null;
  // Dataset units the run marked failed; the other units still finish.
  failedUnits: UnitFailure[];
  isPolling: boolean;
  isLoading: boolean;
  progress: number;
  logs: string;
  statusImage: StatusImage;
  // Path pairs this job was launched with. Snapshotted at start so that ticking a
  // checkbox mid-run cannot change the denominator of a job already in flight.
  activePaths: number[];
  // The source and base path text of each of those datasets at launch. A finished job's
  // panel is shown only while the config still holds this text (`jobPanelShown`).
  launchedPaths: DatasetPaths[];
  // Dataset-unit progress. datasetNumber/datasetLabel are null once every dataset
  // is complete and the job is finalising.
  datasetNumber: number | null;
  datasetTotal: number;
  datasetLabel: string | null;
}

interface PivJobSettings {
  sourcePathIdx: number;
  varType: string;
  cmap: string;
  lowerLimit: string;
  upperLimit: string;
  showStatusImage: boolean;
  activePaths: number[];
}

interface StoredJobData {
  jobId: string;
  timestamp: number;
  mode: 'instantaneous' | 'ensemble';
  // Persisted so a page refresh mid-run can resume polling with the same denominator.
  activePaths: number[];
  // Persisted so a resumed run is still named by the folders it was launched on.
  launchedPaths: DatasetPaths[];
}

interface PivJobContextType {
  /**
   * Each mode's job as its panel shows it: a running job always; a finished one only while
   * the config's paths match those it was launched on, else the empty state of no job.
   */
  instantaneousJob: PivJobState;
  ensembleJob: PivJobState;
  /** `allowCodeChange`: resume an ensemble run although PIVTOOLs' version changed since it started (the user confirmed). */
  startJob: (mode: 'instantaneous' | 'ensemble', settings: PivJobSettings, allowCodeChange?: boolean) => Promise<void>;
  cancelJob: (mode: 'instantaneous' | 'ensemble') => Promise<void>;
  resetJob: (mode: 'instantaneous' | 'ensemble') => void;
  updateSettings: (mode: 'instantaneous' | 'ensemble', settings: Partial<PivJobSettings>) => void;
  instantaneousSettings: PivJobSettings;
  ensembleSettings: PivJobSettings;
}

const defaultJobState: PivJobState = {
  jobId: null,
  jobState: null,
  jobError: null,
  failedUnits: [],
  isPolling: false,
  isLoading: false,
  progress: 0,
  logs: '',
  statusImage: { src: null, error: null },
  activePaths: [],
  launchedPaths: [],
  datasetNumber: null,
  datasetTotal: 0,
  datasetLabel: null,
};

const defaultSettings: PivJobSettings = {
  sourcePathIdx: 0,
  varType: 'ux',
  cmap: 'default',
  lowerLimit: '',
  upperLimit: '',
  showStatusImage: true,
  activePaths: [],
};

/**
 * Add the preview's typed colour limits to its image request. A blank box is left out
 * (the backend picks that limit); text that is not a number throws, naming the box, so
 * the preview says so rather than drawing without the limit the user typed.
 */
function appendPreviewLimits(params: URLSearchParams, settings: PivJobSettings) {
  const boxes = [
    ['lower_limit', 'Lower limit', settings.lowerLimit],
    ['upper_limit', 'Upper limit', settings.upperLimit],
  ] as const;
  for (const [field, label, text] of boxes) {
    if (text.trim() === '') continue;
    const typed = parseNumberField(text, ANY_NUMBER);
    if (!typed.ok) throw new Error(`${label}: ${typed.error}`);
    params.set(field, String(typed.value));
  }
}

const PivJobContext = createContext<PivJobContextType | null>(null);

export function usePivJobContext() {
  const context = useContext(PivJobContext);
  if (!context) {
    throw new Error('usePivJobContext must be used within a PivJobProvider');
  }
  return context;
}

interface PivJobProviderProps {
  children: ReactNode;
  config?: any;
  activeTab?: string;
  /**
   * Called once when a run finishes. A completed run can change num_images and the
   * base paths on the backend, and the app-level config was only ever fetched on
   * mount - so the Results tab read stale paths until the user reloaded the browser.
   */
  onJobComplete?: () => void;
}

export function PivJobProvider({ children, config, activeTab, onJobComplete }: PivJobProviderProps) {
  const configPaths: ConfigPaths = config.paths;
  // Job state for both modes
  const [instantaneousJob, setInstantaneousJob] = useState<PivJobState>(defaultJobState);
  const [ensembleJob, setEnsembleJob] = useState<PivJobState>(defaultJobState);

  // Settings for both modes
  const [instantaneousSettings, setInstantaneousSettings] = useState<PivJobSettings>(defaultSettings);
  const [ensembleSettings, setEnsembleSettings] = useState<PivJobSettings>(defaultSettings);

  // Refs for polling to avoid stale closures
  // The live status image is the instantaneous run's alone: an ensemble run writes one
  // result per pass, which the per-frame image route cannot draw, and its Run panel shows
  // no image.
  const instantaneousSettingsRef = useRef(instantaneousSettings);
  const instantaneousLastImageUpdateRef = useRef<number>(0);
  const instantaneousAvailableFramesRef = useRef<number[]>([]);
  const activeTabRef = useRef(activeTab);

  // Track previous settings to detect changes and trigger immediate re-render
  const instantaneousPrevSettingsRef = useRef<string>('');

  // Job-settled notification.
  //
  // The completion condition (`shouldStopPolling`) is computed inside the
  // setInstantaneousJob / setEnsembleJob updaters below. Calling out from there would
  // be a side effect inside a state updater, which React may invoke twice under
  // StrictMode - so watch the isPolling true -> false transition here instead.
  //
  // A cancel also lands here, which is intended: a cancelled run still wrote results,
  // so the config is just as worth refetching as after a clean finish.
  const onJobCompleteRef = useRef(onJobComplete);
  useEffect(() => {
    onJobCompleteRef.current = onJobComplete;
  }, [onJobComplete]);

  const instantaneousWasPollingRef = useRef(false);
  useEffect(() => {
    if (instantaneousWasPollingRef.current && !instantaneousJob.isPolling) {
      onJobCompleteRef.current?.();
    }
    instantaneousWasPollingRef.current = instantaneousJob.isPolling;
  }, [instantaneousJob.isPolling]);

  const ensembleWasPollingRef = useRef(false);
  useEffect(() => {
    if (ensembleWasPollingRef.current && !ensembleJob.isPolling) {
      onJobCompleteRef.current?.();
    }
    ensembleWasPollingRef.current = ensembleJob.isPolling;
  }, [ensembleJob.isPolling]);

  // Keep refs updated
  useEffect(() => {
    instantaneousSettingsRef.current = instantaneousSettings;
    // Detect settings change → reset throttle timer for immediate image update
    const key = `${instantaneousSettings.varType}|${instantaneousSettings.cmap}|${instantaneousSettings.lowerLimit}|${instantaneousSettings.upperLimit}`;
    if (instantaneousPrevSettingsRef.current && instantaneousPrevSettingsRef.current !== key) {
      instantaneousLastImageUpdateRef.current = 0;
    }
    instantaneousPrevSettingsRef.current = key;
  }, [instantaneousSettings]);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  // Initialize active paths from config
  useEffect(() => {
    const sourcePaths = config.paths.source_paths;
    if (sourcePaths.length > 0) {
      const allPaths = sourcePaths.map((_: any, i: number) => i);
      setInstantaneousSettings(prev => ({ ...prev, activePaths: allPaths }));
      setEnsembleSettings(prev => ({ ...prev, activePaths: allPaths }));
    }
  }, [config?.paths?.source_paths]);

  // Check localStorage for persisted jobs on mount
  useEffect(() => {
    const checkStoredJob = async (storageKey: string, mode: 'instantaneous' | 'ensemble') => {
      try {
        const stored = localStorage.getItem(storageKey);
        if (!stored) return;

        const data: StoredJobData = JSON.parse(stored);

        // Check if job is stale (older than 24 hours)
        const hoursSinceStart = (Date.now() - data.timestamp) / (1000 * 60 * 60);
        if (hoursSinceStart > STALE_JOB_HOURS) {
          localStorage.removeItem(storageKey);
          return;
        }

        // Query backend to check if job is still running
        const status = await fetchJson(`/backend/piv_status?job_id=${data.jobId}`);
        if (readJobState(status) === 'running') {
          // Progress is reported against the path pairs the job was launched with.
          // A record without them (written by an older build) cannot be scored, so
          // drop it rather than resume with a denominator we would have to invent.
          if (!Array.isArray(data.activePaths) || data.activePaths.length === 0) {
            console.warn(`Stored ${mode} job ${data.jobId} has no activePaths; not resuming.`);
            localStorage.removeItem(storageKey);
            return;
          }
          // Likewise the folders it was launched on, which name it while it runs.
          if (!Array.isArray(data.launchedPaths) || data.launchedPaths.length !== data.activePaths.length) {
            console.warn(`Stored ${mode} job ${data.jobId} has no launchedPaths; not resuming.`);
            localStorage.removeItem(storageKey);
            return;
          }

          // Job is still running - resume polling
          const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;
          setJob(prev => ({
            ...prev,
            jobId: data.jobId,
            jobState: 'running',
            jobError: null,
            failedUnits: [],
            isPolling: true,
            activePaths: data.activePaths,
            launchedPaths: data.launchedPaths,
          }));
        } else {
          // Job ended while the page was closed - clean up storage
          localStorage.removeItem(storageKey);
        }
      } catch (e) {
        console.error(`Failed to check stored ${mode} job:`, errorMessage(e));
        localStorage.removeItem(storageKey);
      }
    };

    checkStoredJob(STORAGE_KEY_INSTANTANEOUS, 'instantaneous');
    checkStoredJob(STORAGE_KEY_ENSEMBLE, 'ensemble');
  }, []);

  // Polling effect for instantaneous mode
  useEffect(() => {
    if (!instantaneousJob.isPolling || !instantaneousJob.jobId) return;

    const jobId = instantaneousJob.jobId;
    const activePaths = instantaneousJob.activePaths;
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    // Committed on its own rather than behind a barrier with the directory scan:
    // the log fetch is cheap and must not inherit the scan's latency.
    const pollLogs = async () => {
      try {
        const data = await fetchJson(`/backend/piv_logs?job_id=${jobId}&lines=${LOG_TAIL_LINES}`);
        if (cancelled) return;
        const newLogs = data.logs || '';
        // Bail out of the re-render (and the auto-scroll effect) when unchanged.
        setInstantaneousJob(prev => (prev.logs === newLogs ? prev : { ...prev, logs: newLogs }));
      } catch (error) {
        console.error('Failed to fetch PIV logs:', errorMessage(error));
      }
    };

    const pollStatus = async () => {
      const settings = instantaneousSettingsRef.current;
      const currentTab = activeTabRef.current;
      const isOnPivTab = currentTab === 'instantaneous' || currentTab === 'ensemble';

      try {
        const params = new URLSearchParams({
          active_paths: activePaths.join(','),
          var: settings.varType,
          is_uncalibrated: '1',
        });
        if (settings.cmap !== 'default') params.set('cmap', settings.cmap);
        params.set('job_id', jobId);

        const [statusResult, jobStatusResult] = await Promise.allSettled([
          fetchJson(`/backend/get_uncalibrated_count?${params.toString()}`),
          fetchJson(`/backend/piv_status?job_id=${jobId}`),
        ]);
        // One endpoint failing is tolerated (the other's data still lands); both
        // failing means the backend is unreachable — surface it via the catch below.
        if (statusResult.status === 'rejected' && jobStatusResult.status === 'rejected') {
          throw statusResult.reason;
        }

        // The effect can tear down while these are in flight (cancel, or a new job
        // started straight after this one). Anything below would be this job's
        // result written over a different job's state.
        if (cancelled) return;

        // null means "this poll told us nothing": keep polling and keep the last state.
        let jobState: JobState | null = null;
        let jobError: string | null = null;
        if (jobStatusResult.status === 'fulfilled') {
          jobState = readJobState(jobStatusResult.value);
          jobError = jobStatusResult.value.error ?? null;
        } else {
          console.error(`PIV job status poll failed: ${errorMessage(jobStatusResult.reason)}`);
        }

        // null means "this poll told us nothing" — keep the previous value instead
        // of dropping the bar to zero on a transient failure.
        let currentProgress: number | null = null;
        let datasetInfo: { number: number | null; total: number; label: string | null } | null = null;
        let currentDatasetIdx: number | null = null;
        let availableFrames: number[] = [];
        let failedUnits: UnitFailure[] | null = null;

        if (statusResult.status === 'fulfilled') {
          const data = statusResult.value;
          currentProgress = Math.round(data.percent ?? 0);
          failedUnits = readUnitFailures(data.units);
          datasetInfo = {
            number: data.dataset_number ?? null,
            total: data.total ?? 0,
            label: data.current_dataset_label ?? null,
          };
          currentDatasetIdx = data.current_dataset_idx ?? null;

          if (data.files && Array.isArray(data.files)) {
            availableFrames = data.files.map((f: string) => {
              const match = f.match(/(\d+)\.mat$/);
              return match ? parseInt(match[1], 10) : null;
            }).filter((n: number | null) => n !== null) as number[];
            availableFrames.sort((a, b) => a - b);
            instantaneousAvailableFramesRef.current = availableFrames;
          }
        } else {
          console.error(`PIV progress poll failed: ${errorMessage(statusResult.reason)}`);
        }

        // Update status image — only when on PIV tab and interval elapsed
        let newStatusImage: StatusImage | null = null; // null means "keep existing"
        const now = Date.now();
        const timeSinceLastUpdate = now - instantaneousLastImageUpdateRef.current;

        if (isOnPivTab && settings.showStatusImage && availableFrames.length > 0 && currentDatasetIdx !== null) {
          if (instantaneousLastImageUpdateRef.current === 0 || timeSinceLastUpdate >= IMAGE_INTERVAL_MS) {
            // Pick a random frame from the available set
            const randomIdx = Math.floor(Math.random() * availableFrames.length);
            const frameToShow = availableFrames[randomIdx];

            // The image route reads only the fields of the drawing it makes and
            // refuses any other by name, so the count's active_paths and job_id stay
            // off it. The preview follows the dataset being written rather than
            // always showing the first one, which is finished for most of a multi-run.
            const imageParams = new URLSearchParams(params);
            imageParams.delete('active_paths');
            imageParams.delete('job_id');
            imageParams.set('base_path_idx', String(currentDatasetIdx));
            imageParams.set('index', String(frameToShow));
            try {
              appendPreviewLimits(imageParams, settings);
              const data = await fetchJson(`/backend/plot/get_uncalibrated_image?${imageParams.toString()}`);
              if (data.image) {
                newStatusImage = { src: data.image, error: null };
                instantaneousLastImageUpdateRef.current = now;
              }
            } catch (imageErr) {
              if (!isVectorFileNotWritten(imageErr)) {
                newStatusImage = { src: null, error: `Image Error: ${errorMessage(imageErr)}` };
              }
            }
          }
        }

        // Re-checked: the status-image fetch above is another await point.
        if (cancelled) return;

        setInstantaneousJob(prev => {
          const newProgress = currentProgress ?? prev.progress;
          // The job's own state decides the end, never the progress figure: a failed
          // run can stop short of 100 % and must still end the poll and say so.
          const shouldStopPolling = jobState !== null && jobState !== 'running';

          if (shouldStopPolling) {
            localStorage.removeItem(STORAGE_KEY_INSTANTANEOUS);
          }

          return {
            ...prev,
            progress: newProgress,
            jobState: jobState ?? prev.jobState,
            jobError: jobState !== null ? jobError : prev.jobError,
            failedUnits: failedUnits ?? prev.failedUnits,
            ...(datasetInfo
              ? {
                  datasetNumber: datasetInfo.number,
                  datasetTotal: datasetInfo.total,
                  datasetLabel: datasetInfo.label,
                }
              : {}),
            // Only update statusImage if we fetched a new one (newStatusImage !== null)
            statusImage: newStatusImage !== null ? newStatusImage : prev.statusImage,
            isPolling: !shouldStopPolling,
          };
        });
      } catch (error) {
        console.error('PIV status poll failed:', errorMessage(error));
        if (cancelled) return;
        setInstantaneousJob(prev => ({
          ...prev,
          statusImage: { src: null, error: 'Polling failed. Check connection.' },
        }));
      }
    };

    // Self-scheduling: a tick slower than the interval cannot stack on the next one.
    const tick = async () => {
      await Promise.all([pollStatus(), pollLogs()]);
      if (!cancelled) timeoutId = setTimeout(tick, POLL_INTERVAL_MS);
    };
    tick();

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [instantaneousJob.isPolling, instantaneousJob.jobId, instantaneousJob.activePaths]);

  // Polling effect for ensemble mode.
  // Ensemble progress is counted from the run manifests (passes saved per unit),
  // not from vector files, so its percentage is taken as reported. The job state,
  // failed units, log handling and the active_paths parameter work as in
  // instantaneous.
  useEffect(() => {
    if (!ensembleJob.isPolling || !ensembleJob.jobId) return;

    const jobId = ensembleJob.jobId;
    const activePaths = ensembleJob.activePaths;
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const pollLogs = async () => {
      try {
        const data = await fetchJson(`/backend/piv_logs?job_id=${jobId}&lines=${LOG_TAIL_LINES}`);
        if (cancelled) return;
        const newLogs = data.logs || '';
        setEnsembleJob(prev => (prev.logs === newLogs ? prev : { ...prev, logs: newLogs }));
      } catch (error) {
        console.error('Failed to fetch ensemble logs:', errorMessage(error));
      }
    };

    const pollStatus = async () => {
      try {
        const params = new URLSearchParams({
          active_paths: activePaths.join(','),
          job_id: jobId,
        });

        const [statusResult, jobStatusResult] = await Promise.allSettled([
          fetchJson(`/backend/get_uncalibrated_count?${params.toString()}`),
          fetchJson(`/backend/piv_status?job_id=${jobId}`),
        ]);
        // One endpoint failing is tolerated (the other's data still lands); both
        // failing means the backend is unreachable — surface it via the catch below.
        if (statusResult.status === 'rejected' && jobStatusResult.status === 'rejected') {
          throw statusResult.reason;
        }

        // See the instantaneous effect: a late commit would land on another job.
        if (cancelled) return;

        let jobState: JobState | null = null;
        let jobError: string | null = null;
        if (jobStatusResult.status === 'fulfilled') {
          jobState = readJobState(jobStatusResult.value);
          jobError = jobStatusResult.value.error ?? null;
        } else {
          console.error(`Ensemble job status poll failed: ${errorMessage(jobStatusResult.reason)}`);
        }

        let currentProgress = 0;
        let failedUnits: UnitFailure[] | null = null;
        if (statusResult.status === 'fulfilled') {
          const data = statusResult.value;
          currentProgress = Math.round(data.percent ?? 0);
          failedUnits = readUnitFailures(data.units);
        } else {
          console.error(`Ensemble progress poll failed: ${errorMessage(statusResult.reason)}`);
        }

        setEnsembleJob(prev => {
          const newProgress = Math.max(prev.progress, currentProgress);
          // As in instantaneous: the job's own state ends the poll, not the progress.
          const shouldStopPolling = jobState !== null && jobState !== 'running';

          if (shouldStopPolling) {
            localStorage.removeItem(STORAGE_KEY_ENSEMBLE);
          }

          return {
            ...prev,
            progress: newProgress,
            jobState: jobState ?? prev.jobState,
            jobError: jobState !== null ? jobError : prev.jobError,
            failedUnits: failedUnits ?? prev.failedUnits,
            isPolling: !shouldStopPolling,
          };
        });
      } catch (error) {
        console.error('Ensemble status poll failed:', errorMessage(error));
        if (cancelled) return;
        setEnsembleJob(prev => ({
          ...prev,
          statusImage: { src: null, error: 'Polling failed. Check connection.' },
        }));
      }
    };

    const tick = async () => {
      await Promise.all([pollStatus(), pollLogs()]);
      if (!cancelled) timeoutId = setTimeout(tick, POLL_INTERVAL_MS);
    };
    tick();

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [ensembleJob.isPolling, ensembleJob.jobId, ensembleJob.activePaths]);

  const startJob = useCallback(async (mode: 'instantaneous' | 'ensemble', settings: PivJobSettings, allowCodeChange = false) => {
    const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;
    const storageKey = mode === 'instantaneous' ? STORAGE_KEY_INSTANTANEOUS : STORAGE_KEY_ENSEMBLE;
    // The folder text the run is launched on, as saved now (the backend reads the same file).
    const launched = launchedPaths(settings.activePaths, configPaths);

    setJob(prev => ({
      ...prev,
      launchedPaths: launched,
      isLoading: true,
      statusImage: { src: null, error: null },
      progress: 0,
      logs: '',
      jobState: null,
      jobError: null,
      failedUnits: [],
      datasetNumber: null,
      datasetTotal: 0,
      datasetLabel: null,
    }));

    // Reset the status image's refs
    if (mode === 'instantaneous') {
      instantaneousLastImageUpdateRef.current = 0;
      instantaneousAvailableFramesRef.current = [];
    }

    try {
      const data = await postJson('/backend/run_piv', {
        sourcePathIdx: settings.sourcePathIdx,
        active_paths: settings.activePaths,
        mode: mode,
        allow_code_change: allowCodeChange,
      });
      const jobId = data.job_id;

      // Store job ID in localStorage for persistence across page refresh
      const storedData: StoredJobData = {
        jobId,
        timestamp: Date.now(),
        mode,
        activePaths: settings.activePaths,
        launchedPaths: launched,
      };
      localStorage.setItem(storageKey, JSON.stringify(storedData));

      setJob(prev => ({
        ...prev,
        jobId,
        jobState: 'running',
        isLoading: false,
        isPolling: true,
        // Snapshot: the job's denominator must not follow later checkbox changes.
        activePaths: settings.activePaths,
      }));
    } catch (error) {
      // A version change on resume is a question for the user (RunPIV asks it), not a failure.
      const versionChanged = error instanceof ApiError && error.body?.status === CODE_VERSION_CHANGED;
      setJob(prev => ({
        ...prev,
        isLoading: false,
        statusImage: { src: null, error: versionChanged ? null : `Failed to start PIV: ${errorMessage(error)}` },
      }));
      throw error;
    }
  }, [configPaths]);

  const cancelJob = useCallback(async (mode: 'instantaneous' | 'ensemble') => {
    const job = mode === 'instantaneous' ? instantaneousJob : ensembleJob;
    const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;
    const storageKey = mode === 'instantaneous' ? STORAGE_KEY_INSTANTANEOUS : STORAGE_KEY_ENSEMBLE;

    if (!job.jobId) return;

    setJob(prev => ({ ...prev, isLoading: true }));

    try {
      await postJson('/backend/cancel_run', { job_id: job.jobId });

      localStorage.removeItem(storageKey);

      setJob(prev => ({
        ...prev,
        isPolling: false,
        isLoading: false,
        progress: 0,
        jobState: 'cancelled',
        jobError: null,
        jobId: null,
        datasetNumber: null,
        datasetTotal: 0,
        datasetLabel: null,
      }));
    } catch (error) {
      setJob(prev => ({ ...prev, isLoading: false }));
      throw error;
    }
  }, [instantaneousJob.jobId, ensembleJob.jobId]);

  const updateSettings = useCallback((mode: 'instantaneous' | 'ensemble', newSettings: Partial<PivJobSettings>) => {
    const setSettings = mode === 'instantaneous' ? setInstantaneousSettings : setEnsembleSettings;
    setSettings(prev => ({ ...prev, ...newSettings }));
  }, []);

  const resetJob = useCallback((mode: 'instantaneous' | 'ensemble') => {
    const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;

    // Reset the status image's refs
    if (mode === 'instantaneous') {
      instantaneousLastImageUpdateRef.current = 0;
      instantaneousAvailableFramesRef.current = [];
    }

    // Reset job state to default (but keep jobId null since we're just clearing the display)
    setJob({ ...defaultJobState });
  }, []);

  // A finished job of other folders shows as no job; its state stays, so setting the folders
  // back shows it again. A starting or running job always shows.
  const visible = (job: PivJobState): PivJobState => (
    jobPanelShown(job.isPolling || job.isLoading, job.launchedPaths, configPaths) ? job : defaultJobState
  );

  const value: PivJobContextType = {
    instantaneousJob: visible(instantaneousJob),
    ensembleJob: visible(ensembleJob),
    startJob,
    cancelJob,
    resetJob,
    updateSettings,
    instantaneousSettings,
    ensembleSettings,
  };

  return (
    <PivJobContext.Provider value={value}>
      {children}
    </PivJobContext.Provider>
  );
}
