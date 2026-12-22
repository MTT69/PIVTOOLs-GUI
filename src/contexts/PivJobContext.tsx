"use client";

import React, { createContext, useContext, useState, useEffect, useRef, useCallback, Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react';
import { fetchJson, postJson, errorMessage, refusedFileOf, ApiError } from '@/lib/api';
import { ConfigPaths, jobPanelShown, launchedPaths } from '@/lib/jobPaths';
import {
  CodeChange, JobLaunch, PivMode, StoredJob, codeChangeOf, listedPairs, readStoredJob, startFailureText,
} from '@/lib/pivJob';
import { PreviewSource, PreviewStyle, fetchPreview } from '@/lib/pivPreview';
import { RunProgress, readRunProgress } from '@/lib/runProgress';
import type { TestRun } from '@/lib/testRun';

const POLL_INTERVAL_MS = 1000;
const IMAGE_INTERVAL_MS = 3000;
// The console panel only ever shows a tail. Requesting one keeps both the server-side
// read and the payload flat instead of growing with the length of the run.
const LOG_TAIL_LINES = 500;

/** Where each mode's job is kept in the browser, so that a reloaded page finds it. */
const STORAGE_KEYS: Record<PivMode, string> = {
  instantaneous: 'pivtools_instantaneous_job',
  ensemble: 'pivtools_ensemble_job',
};

/** What a run says when the server no longer has it. */
const JOB_LOST = 'the server no longer has this run (it may have restarted), so its progress cannot be followed; see the output folder';

/** The live picture: what it shows (null when there is none) and why it could not be drawn. */
interface StatusImage {
  src: string | null;
  source: PreviewSource | null;
  error: string | null;
}
const NO_IMAGE: StatusImage = { src: null, source: null, error: null };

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

export interface PivJobState extends JobLaunch {
  jobId: string | null;
  // null until a job has been started in this session.
  jobState: JobState | null;
  // The failed job's error line, from the run itself.
  jobError: string | null;
  // Why the job did not start, in the backend's words.
  startError: string | null;
  // Why the last cancel did not work.
  cancelError: string | null;
  // Which processes of the cancelled run are still running, in the backend's words.
  cancelWarning: string | null;
  // What the last poll could not read; the run itself may be fine.
  pollError: string | null;
  // Dataset units the run marked failed; the other units still finish.
  failedUnits: UnitFailure[];
  isPolling: boolean;
  isLoading: boolean;
  isCancelling: boolean;
  // null until the first report.
  progress: RunProgress | null;
  logs: string;
  statusImage: StatusImage;
}

export interface PivJobSettings extends PreviewStyle {
  showStatusImage: boolean;
  activePaths: number[];
}

interface StartOptions {
  /** Resume an ensemble run although PIVTOOLs' version changed since it started (the user confirmed). */
  allowCodeChange?: boolean;
  /** Start this test run instead of the full run. */
  test?: TestRun;
}

interface PivJobContextType {
  /**
   * Each mode's job as its panel shows it: a running job always; a finished one only while
   * the config's paths match those it was launched on, else the empty state of no job.
   */
  instantaneousJob: PivJobState;
  ensembleJob: PivJobState;
  /**
   * Start a run. Never throws: a refusal lands in the job's `startError`, except a changed code
   * version on an ensemble resume, which is answered for the page to ask the user about.
   */
  startJob: (mode: PivMode, settings: PivJobSettings, options?: StartOptions) => Promise<CodeChange | null>;
  /** Ask the backend to stop the job. The job's own state then ends it on the page. */
  cancelJob: (mode: PivMode) => Promise<void>;
  resetJob: (mode: PivMode) => void;
  updateSettings: (mode: PivMode, settings: Partial<PivJobSettings>) => void;
  instantaneousSettings: PivJobSettings;
  ensembleSettings: PivJobSettings;
}

const defaultJobState: PivJobState = {
  jobId: null,
  jobState: null,
  jobError: null,
  startError: null,
  cancelError: null,
  cancelWarning: null,
  pollError: null,
  failedUnits: [],
  isPolling: false,
  isLoading: false,
  isCancelling: false,
  progress: null,
  logs: '',
  statusImage: NO_IMAGE,
  activePaths: [],
  launchedPaths: [],
  cameras: [],
  test: null,
};

const defaultSettings: PivJobSettings = {
  varType: 'ux',
  cmap: 'default',
  lowerLimit: '',
  upperLimit: '',
  showStatusImage: true,
  activePaths: [],
};

const PivJobContext = createContext<PivJobContextType | null>(null);

export function usePivJobContext() {
  const context = useContext(PivJobContext);
  if (!context) {
    throw new Error('usePivJobContext must be used within a PivJobProvider');
  }
  return context;
}

/** Keep `value` readable from a poll loop that outlives the render it started in. */
function useLatest<T>(value: T): MutableRefObject<T> {
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref;
}

/**
 * Follow one mode's running job: its state, progress, log and failed datasets once a second and,
 * for an instantaneous job while its tab is open, a picture of its vectors every few seconds. (An
 * ensemble run writes one result per pass, which is not readable until the run is complete.)
 */
function useJobPolling(
  mode: PivMode,
  job: PivJobState,
  setJob: Dispatch<SetStateAction<PivJobState>>,
  settings: PivJobSettings,
  activeTab: string | undefined,
) {
  const settingsRef = useLatest(settings);
  const activeTabRef = useLatest(activeTab);
  const { isPolling, jobId, activePaths, cameras, test } = job;

  useEffect(() => {
    if (!isPolling || !jobId) return;

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let camera = cameras[0];
    // When the picture was last drawn, and with what settings: a change redraws it at once.
    let drawnAt = 0;
    let drawnStyle = '';

    // What a failed request says on the page. A refused config.yaml is shown by the page itself.
    const failure = (what: string, e: unknown): string | null => {
      console.error(`${what}: ${errorMessage(e)}`);
      return refusedFileOf(e) ? null : `${what}: ${errorMessage(e)}`;
    };

    // Committed on its own, so that the log does not wait for the directory scan.
    const pollLogs = async () => {
      try {
        const data = await fetchJson(`/backend/piv_logs?job_id=${jobId}&lines=${LOG_TAIL_LINES}`);
        if (cancelled) return;
        const newLogs = data.logs || '';
        // Bail out of the re-render (and the auto-scroll effect) when unchanged.
        setJob(prev => (prev.logs === newLogs ? prev : { ...prev, logs: newLogs }));
      } catch (error) {
        console.error('Failed to fetch PIV logs:', errorMessage(error));
      }
    };

    const drawPreview = async (dataset: number, pairs: number[]): Promise<StatusImage | null> => {
      const { showStatusImage, varType, cmap, lowerLimit, upperLimit } = settingsRef.current;
      if (!showStatusImage || activeTabRef.current !== 'instantaneous' || pairs.length === 0) return null;
      const style: PreviewStyle = { varType, cmap, lowerLimit, upperLimit };
      const styleKey = JSON.stringify(style);
      if (styleKey === drawnStyle && Date.now() - drawnAt < IMAGE_INTERVAL_MS) return null;
      const source = { dataset, camera, pair: pairs[Math.floor(Math.random() * pairs.length)] };
      try {
        const src = await fetchPreview(source, style, test?.end ?? null);
        if (src === null) return null;
        drawnAt = Date.now();
        drawnStyle = styleKey;
        return { src, source, error: null };
      } catch (e) {
        return { src: null, source: null, error: `Image Error: ${errorMessage(e)}` };
      }
    };

    const pollJob = async () => {
      let pollError: string | null = null;
      // Asked first, so that an ended job's counts are read after its last pair.
      let jobState: JobState | null = null; // null: this poll could not tell
      let jobError: string | null = null;
      try {
        const status = await fetchJson(`/backend/piv_status?job_id=${jobId}`);
        jobState = readJobState(status);
        jobError = status.error ?? null;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          jobState = 'failed';
          jobError = JOB_LOST;
        } else {
          pollError = failure('The state of the run could not be read', e);
        }
      }

      let progress: RunProgress | null = null;
      if (jobError !== JOB_LOST) {
        try {
          progress = readRunProgress(await fetchJson(`/backend/piv_progress?job_id=${jobId}`));
          camera = progress.camera ?? camera;
        } catch (e) {
          pollError ??= failure('The progress of the run could not be read', e);
        }
      }

      let failedUnits: UnitFailure[] | null = null;
      let image: StatusImage | null = null;
      try {
        const params = new URLSearchParams({ active_paths: activePaths.join(','), camera: String(camera), job_id: jobId });
        if (test) params.set('test', test.end);
        const count = await fetchJson(`/backend/get_uncalibrated_count?${params.toString()}`);
        // The route answers for the mode config.yaml holds now, which follows the open tab. An
        // answer about the other mode's folders says nothing about this job.
        if ((count.mode === 'ensemble') === (mode === 'ensemble')) {
          failedUnits = readUnitFailures(count.units);
          if (mode === 'instantaneous' && !cancelled && count.current_dataset_idx !== null) {
            image = await drawPreview(count.current_dataset_idx, listedPairs(count.files));
          }
        }
      } catch (e) {
        pollError ??= failure('The output folder of the run could not be read', e);
      }

      // The effect can tear down while these are in flight (a new job started straight after
      // this one), and this job's result must not land on another job's state.
      if (cancelled) return;

      // The job's own state decides the end, never its progress: a failed run stops short of
      // 100 % and must still end the poll and say so.
      const ended = jobState !== null && jobState !== 'running';
      // A test's result is shown only here, so a later reload must still find it.
      if (ended && test === null) localStorage.removeItem(STORAGE_KEYS[mode]);

      setJob(prev => ({
        ...prev,
        jobState: jobState ?? prev.jobState,
        jobError: jobState !== null ? jobError : prev.jobError,
        pollError,
        progress: progress ?? prev.progress,
        failedUnits: failedUnits ?? prev.failedUnits,
        statusImage: image ?? prev.statusImage,
        isPolling: !ended,
        isCancelling: prev.isCancelling && !ended,
      }));
    };

    // Self-scheduling: a tick slower than the interval cannot stack on the next one.
    const tick = async () => {
      await Promise.all([pollJob(), pollLogs()]);
      if (!cancelled) timeoutId = setTimeout(tick, POLL_INTERVAL_MS);
    };
    void tick();

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [mode, setJob, settingsRef, activeTabRef, isPolling, jobId, activePaths, cameras, test]);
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
  const configPaths: ConfigPaths & { camera_numbers: number[] } = config.paths;
  // Job state for both modes
  const [instantaneousJob, setInstantaneousJob] = useState<PivJobState>(defaultJobState);
  const [ensembleJob, setEnsembleJob] = useState<PivJobState>(defaultJobState);

  // Settings for both modes
  const [instantaneousSettings, setInstantaneousSettings] = useState<PivJobSettings>(defaultSettings);
  const [ensembleSettings, setEnsembleSettings] = useState<PivJobSettings>(defaultSettings);

  // Job-settled notification.
  //
  // Calling out from inside a state updater would be a side effect there, which React may
  // invoke twice under StrictMode, so the isPolling true -> false transition is watched here
  // instead.
  //
  // A cancel also lands here, which is intended: a cancelled run still wrote results,
  // so the config is just as worth refetching as after a clean finish.
  const onJobCompleteRef = useLatest(onJobComplete);

  const instantaneousWasPollingRef = useRef(false);
  useEffect(() => {
    if (instantaneousWasPollingRef.current && !instantaneousJob.isPolling) {
      onJobCompleteRef.current?.();
    }
    instantaneousWasPollingRef.current = instantaneousJob.isPolling;
  }, [instantaneousJob.isPolling, onJobCompleteRef]);

  const ensembleWasPollingRef = useRef(false);
  useEffect(() => {
    if (ensembleWasPollingRef.current && !ensembleJob.isPolling) {
      onJobCompleteRef.current?.();
    }
    ensembleWasPollingRef.current = ensembleJob.isPolling;
  }, [ensembleJob.isPolling, onJobCompleteRef]);

  // Select every dataset when the list of sources changes. Its text is compared, since the config
  // is read again after every run: a selection made for a test must still stand for the run after it.
  const sourcesText = JSON.stringify(configPaths.source_paths);
  useEffect(() => {
    const sourcePaths: string[] = JSON.parse(sourcesText);
    if (sourcePaths.length > 0) {
      const allPaths = sourcePaths.map((_, i) => i);
      setInstantaneousSettings(prev => ({ ...prev, activePaths: allPaths }));
      setEnsembleSettings(prev => ({ ...prev, activePaths: allPaths }));
    }
  }, [sourcesText]);

  // Find the jobs a page before this one started. One that ended meanwhile is followed too: the
  // first poll ends it, with its outcome.
  useEffect(() => {
    const findStoredJob = async (mode: PivMode) => {
      const key = STORAGE_KEYS[mode];
      const text = localStorage.getItem(key);
      if (text === null) return;
      const stored = readStoredJob(text, Date.now());
      if (stored === null) {
        localStorage.removeItem(key);
        return;
      }
      try {
        await fetchJson(`/backend/piv_status?job_id=${stored.jobId}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          localStorage.removeItem(key); // the server has restarted since
          return;
        }
        // Any other failure may pass: the poll shows it and keeps asking.
        console.error(`Failed to check the stored ${mode} job:`, errorMessage(e));
      }
      const { jobId, activePaths, launchedPaths: launched, cameras, test } = stored;
      const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;
      // A job started on this page while the question was out is the newer one.
      setJob(prev => (prev.isPolling || prev.isLoading ? prev : {
        ...defaultJobState, jobId, activePaths, launchedPaths: launched, cameras, test, jobState: 'running', isPolling: true,
      }));
    };
    void findStoredJob('instantaneous');
    void findStoredJob('ensemble');
  }, []);

  useJobPolling('instantaneous', instantaneousJob, setInstantaneousJob, instantaneousSettings, activeTab);
  useJobPolling('ensemble', ensembleJob, setEnsembleJob, ensembleSettings, activeTab);

  const startJob = useCallback(async (mode: PivMode, settings: PivJobSettings, options: StartOptions = {}) => {
    const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;
    // What the run is launched on, as saved now (the backend reads the same file). Later
    // changes on the page must not change what this job is said to run on.
    const launch: JobLaunch = {
      activePaths: settings.activePaths,
      launchedPaths: launchedPaths(settings.activePaths, configPaths),
      cameras: configPaths.camera_numbers,
      test: options.test ?? null,
    };
    setJob({ ...defaultJobState, ...launch, isLoading: true });

    try {
      const { job_id: jobId } = await postJson('/backend/run_piv', {
        active_paths: settings.activePaths,
        mode,
        allow_code_change: options.allowCodeChange ?? false,
        ...(launch.test ? { test: launch.test.end } : {}),
      });
      const stored: StoredJob = { ...launch, jobId, timestamp: Date.now() };
      localStorage.setItem(STORAGE_KEYS[mode], JSON.stringify(stored));
      setJob(prev => ({ ...prev, jobId, jobState: 'running', isLoading: false, isPolling: true }));
      return null;
    } catch (error) {
      const codeChange = codeChangeOf(error);
      setJob(prev => ({
        ...prev,
        isLoading: false,
        startError: codeChange ? null : startFailureText(error),
      }));
      return codeChange;
    }
  }, [configPaths]);

  const cancelJob = useCallback(async (mode: PivMode) => {
    const jobId = mode === 'instantaneous' ? instantaneousJob.jobId : ensembleJob.jobId;
    const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;
    if (!jobId) return;

    setJob(prev => ({ ...prev, isCancelling: true, cancelError: null }));
    try {
      // Answers once every process of the run has ended, which can take some seconds. The next
      // poll then ends the job, with its counts where they stopped.
      const { warning } = await postJson<{ warning: string | null }>('/backend/cancel_run', { job_id: jobId });
      setJob(prev => (prev.jobId === jobId ? { ...prev, cancelWarning: warning } : prev));
    } catch (error) {
      setJob(prev => (prev.jobId === jobId
        ? { ...prev, isCancelling: false, cancelError: errorMessage(error) }
        : prev));
    }
  }, [instantaneousJob.jobId, ensembleJob.jobId]);

  const updateSettings = useCallback((mode: PivMode, newSettings: Partial<PivJobSettings>) => {
    const setSettings = mode === 'instantaneous' ? setInstantaneousSettings : setEnsembleSettings;
    setSettings(prev => ({ ...prev, ...newSettings }));
  }, []);

  const resetJob = useCallback((mode: PivMode) => {
    const setJob = mode === 'instantaneous' ? setInstantaneousJob : setEnsembleJob;
    localStorage.removeItem(STORAGE_KEYS[mode]);
    setJob(defaultJobState);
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
