import { useCallback, useEffect, useRef, useState } from 'react';
import { backendError, errorMessage, fetchJson, postJson } from '@/lib/api';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';
import { type FiguresUnwritten, readFiguresUnwritten } from '@/lib/figuresUnwritten';
import type { JointPoseDiversity } from '@/lib/jointCalibration';

/** How often a running joint solve's status is read. */
const POLL_MS = 700;

/**
 * Generate-job status. While running it carries progress/processed/total; on completion the
 * driver's result fields are merged in at the top level (job_manager.complete_job stores
 * **final_data flat), so per_camera_rms etc. read straight off the status payload.
 */
export interface JointJobStatus {
  status: 'starting' | 'running' | 'completed' | 'failed';
  progress?: number;
  processed?: number;
  total?: number;
  // Completion fields (pinhole + polynomial)
  model_type?: 'pinhole' | 'polynomial';
  cameras?: number[];
  per_camera_rms?: Record<string, number>;
  rms_units?: 'px' | 'mm';
  rms_px?: number;
  converged?: boolean;
  cross_camera_board_agreement_mm?: number;
  n_board_dots?: number;
  paths?: string[];
  /** Pinhole only; null for polynomial. */
  pose_diversity?: JointPoseDiversity | null;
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
  /** Why the job failed; every failed status carries it (the poll refuses one that does not). */
  error?: string;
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
 * shown; the saved model is read by the caller in `onComplete`.
 */
export function useJointSolve(selectionKey: string) {
  const calibrationFailure = useCalibrationFailure();
  const [jobStatus, setJobStatus] = useState<JointJobStatus | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => {
    stopPolling();
    setJobStatus(null);
  }, [selectionKey, stopPolling]);

  /**
   * Start the joint solve as a background job and poll until it ends. `onComplete` fires
   * once when it completes (use it to read the saved model). A new generate cancels any
   * in-flight poll so two runs never interleave.
   */
  const generate = useCallback(async (body: JointGenerateRequest, onComplete: () => void): Promise<void> => {
    stopPolling();
    setJobStatus({ status: 'starting', progress: 0 });
    let jobId: string;
    try {
      const start = await postJson('/backend/calibration/joint/generate', body);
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
    // Capture this interval's handle. A status fetch already in flight when the timer is
    // cleared (a newer generate, a selection change, unmount) still resolves; the handle check
    // discards those late writes.
    const handle = setInterval(async () => {
      let status: JointJobStatus;
      try {
        status = await fetchJson<JointJobStatus>(`/backend/calibration/joint/generate/status/${jobId}`);
        if (status.status === 'completed') readFiguresUnwritten(status.figures_unwritten, 'joint/generate/status');
        // A failed job names why; one that does not throws here and is shown as the failure.
        if (status.status === 'failed') backendError(status.error, 'joint/generate/status answered a failed job');
      } catch (e) {
        status = { status: 'failed', error: errorMessage(e) };
      }
      if (pollRef.current !== handle) return;
      setJobStatus(status);
      if (status.status === 'completed' || status.status === 'failed') {
        stopPolling();
        if (status.status === 'completed') onComplete();
      }
    }, POLL_MS);
    pollRef.current = handle;
  }, [stopPolling, calibrationFailure]);

  useEffect(() => () => stopPolling(), [stopPolling]);

  return {
    jobStatus,
    generating: jobStatus?.status === 'running' || jobStatus?.status === 'starting',
    generate,
  };
}
