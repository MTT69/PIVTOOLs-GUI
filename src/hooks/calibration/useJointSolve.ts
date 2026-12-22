import { useCallback, useEffect, useRef, useState } from 'react';
import { backendError, errorMessage, fetchJson, type postJson } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { JOB_STARTING, type JobStatus, readJobStatus } from '@/lib/detectJob';
import { type FiguresUnwritten, readFiguresUnwritten } from '@/lib/figuresUnwritten';
import { readJointCameraRms } from '@/lib/jointCalibration';

/** How often a running joint solve's status is read. */
const POLL_MS = 700;
/**
 * Status reads that may fail in a row before the job is given up as unreachable: a backend
 * restart or a dropped connection, not one slow answer. With the doubling wait below the GUI
 * keeps trying for about 15 s.
 */
const STATUS_RETRIES = 4;
/** The wait before the first retry of a failed status read, doubled for each later one. */
const RETRY_BASE_MS = 1000;
/** The units a completed job's RMS may be stated in. */
const RMS_UNITS = ['px', 'mm'] as const;

/**
 * Generate-job status. While running, its step, view count and times are read apart
 * (`readJobStatus`, the hook's `job`); on completion the driver's result fields are merged in at
 * the top level (job_manager.complete_job stores **final_data flat), so per_camera_rms etc. read
 * straight off the status payload.
 */
export interface JointJobStatus {
  status: 'starting' | 'running' | 'completed' | 'failed';
  // Completion fields (pinhole + polynomial)
  model_type?: 'pinhole' | 'polynomial';
  cameras?: number[];
  /** Camera number (as a string) -> RMS in `rms_units`; checked on completion (`readCompleted`). */
  per_camera_rms?: Record<string, number | null>;
  /** Required on completion (`readCompleted`). */
  rms_units?: (typeof RMS_UNITS)[number];
  rms_px?: number;
  converged?: boolean;
  cross_camera_board_agreement_mm?: number;
  n_board_dots?: number;
  paths?: string[];
  /** [camera, 1-based frame] views outside the solve (no detection, or not labelled). */
  excluded_views?: [number, number][];
  /**
   * On completion: camera number (as a string) -> "<Type>: <message>" for each camera whose
   * views could not be read again for the proof figures, so its detection overlay and dewarp
   * figures were not written; empty when every camera's were. The calibration is unaffected.
   */
  figures_skipped?: Record<string, string>;
  /**
   * On completion: figure file (or figure folder) -> "<Type>: <message>" for each proof figure
   * that could not be written; empty when every one was. Checked when the job completes.
   */
  figures_unwritten?: FiguresUnwritten;
  /**
   * On completion: why the detections the job made were not saved (a read-only source), null
   * when they were. Required on completion (`readCompleted`).
   */
  persist_skipped?: string | null;
  /** Why the job failed; every failed status carries it (the poll refuses one that does not). */
  error?: string;
}

const STATUS = 'joint/generate/status';

/**
 * Check a completed status's fields the progress card states as facts: the RMS units, each
 * camera's RMS, the figures not written and whether the detections were saved. A missing or
 * malformed one throws naming it.
 */
function readCompleted(status: JointJobStatus): void {
  if (!RMS_UNITS.includes(status.rms_units as (typeof RMS_UNITS)[number])) {
    throw new Error(`${STATUS}: rms_units is ${JSON.stringify(status.rms_units)}, not ${RMS_UNITS.join(' or ')}`);
  }
  readJointCameraRms(status.cameras, status.per_camera_rms, STATUS);
  readFiguresUnwritten(status.figures_unwritten, STATUS);
  const skipped = status.persist_skipped;
  if (skipped !== null && typeof skipped !== 'string') {
    throw new Error(`${STATUS}: persist_skipped is ${JSON.stringify(skipped)}, not a sentence or null`);
  }
}

/** The body of a joint generate: the source; the route reads everything else from the stored inputs and the settings. */
export interface JointGenerateRequest {
  method: string;
  source_path_idx: number;
}

/**
 * The joint solve of a multi-camera rig as a background job: start it (`joint/generate`) and
 * poll its status until it ends. A new generate, a change of `selectionKey` (another source,
 * cameras or board) and unmount each stop the poll, so a status from another selection is never
 * shown; the saved model is read by the caller in `readSaved`. A status read that fails is
 * retried with a doubling wait; when the job stays unreachable the solve is shown as having lost
 * its connection, and the saved model is read again, since the job may have saved it. The
 * start goes through `post`, the core's `postSettled`: the solve reads the settings file, so a
 * pending edit lands first, and a form the file does not hold is shown as the solve's failure.
 */
export function useJointSolve(selectionKey: string, post: typeof postJson) {
  const calibrationFailure = useCalibrationFailure();
  const [jobStatus, setJobStatus] = useState<JointJobStatus | null>(null);
  // The running solve's last status (its step, view count and times); read only while it runs.
  const [job, setJob] = useState<JobStatus>(JOB_STARTING);
  // The pending status read's timer, and the poll it belongs to: a read that resolves after its
  // poll was stopped (a newer generate, a selection change, unmount) finds another poll id and is dropped.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollIdRef = useRef(0);

  const stopPolling = useCallback(() => {
    pollIdRef.current += 1;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    stopPolling();
    setJobStatus(null);
  }, [selectionKey, stopPolling]);

  /**
   * Start the joint solve as a background job and poll until it ends. `readSaved` fires once
   * when it completes, or when the job is lost (it may have saved the model): use it to read
   * the saved model. A new generate cancels any in-flight poll so two runs never interleave.
   */
  const generate = useCallback(async (body: JointGenerateRequest, readSaved: () => void): Promise<void> => {
    stopPolling();
    const pollId = pollIdRef.current;
    setJobStatus({ status: 'starting' });
    setJob(JOB_STARTING);
    let jobId: string;
    try {
      const start = await post('/backend/calibration/joint/generate', body);
      if (start.success !== true) {
        if (start.success !== false) {
          throw new Error(`joint/generate's success is ${JSON.stringify(start.success)}, not true or false`);
        }
        setJobStatus({ status: 'failed', error: backendError(start.error, 'joint/generate answered success false') });
        return;
      }
      if (typeof start.job_id !== 'string' || start.job_id === '') {
        throw new Error(`joint/generate answered success with job_id ${JSON.stringify(start.job_id)}, not a job`);
      }
      jobId = start.job_id;
    } catch (e) {
      setJobStatus({ status: 'failed', error: calibrationFailure(body.source_path_idx, e) });
      return;
    }
    if (pollIdRef.current !== pollId) return;

    /** Read the status once, after `waitMs`; `failures` is how many reads in a row have failed. */
    const poll = (waitMs: number, failures: number) => {
      timerRef.current = setTimeout(async () => {
        let status: JointJobStatus;
        try {
          status = await fetchJson<JointJobStatus>(`/backend/calibration/joint/generate/status/${jobId}`);
        } catch (e) {
          if (pollIdRef.current !== pollId) return;
          if (failures < STATUS_RETRIES) {
            poll(RETRY_BASE_MS * 2 ** failures, failures + 1);
            return;
          }
          setJobStatus({
            status: 'failed',
            error: `lost the connection to the solve job (${errorMessage(e)}); the saved model is read again, `
              + 'as the job may have saved it',
          });
          readSaved();
          return;
        }
        if (pollIdRef.current !== pollId) return;
        // A completed job saved the model, even when its status answer is malformed (shown as the failure).
        const completed = status.status === 'completed';
        try {
          // A failed job names why; one that does not throws here and is shown as the failure.
          setJob(readJobStatus(status, STATUS));
          if (completed) readCompleted(status);
        } catch (e) {
          status = { status: 'failed', error: errorMessage(e) };
        }
        setJobStatus(status);
        if (completed) readSaved();
        else if (status.status !== 'failed') poll(POLL_MS, 0);
      }, waitMs);
    };
    poll(POLL_MS, 0);
  }, [stopPolling, calibrationFailure, post]);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const generating = jobStatus?.status === 'running' || jobStatus?.status === 'starting';
  return {
    jobStatus,
    generating,
    /** The running solve's step, view count and times; null when none runs. */
    job: generating ? job : null,
    generate,
  };
}
