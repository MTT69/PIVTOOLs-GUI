import { useCallback, useEffect, useRef, useState } from 'react';
import type { postJson } from '@/lib/api';
import { parseJobStart } from '@/lib/applyJob';
import { JOB_STARTING, type JobStatus, pollJob } from '@/lib/detectJob';
import { useCalibrationFailure } from '@/contexts/SettingsRefusalContext';

/** A generate's progress and outcome for the Calibrate section. */
export type GenerateState =
  | { status: 'running'; job: JobStatus }
  | { status: 'completed' }
  | { status: 'failed'; error: string };

const ROUTE = 'generate_model';

export interface FlatGenerateOptions {
  /** Changes with the source, cameras, board, datum view or images: a finished outcome then goes. */
  selectionKey: string;
  sourcePathIdx: number;
  /** The core's generate tokens: a generate whose selection changed is dropped. */
  beginGenerate: () => number;
  isGenerateCurrent: (token: number) => boolean;
  /** The core's `postSettled`: the route reads the settings file, so the form lands there first. */
  post: typeof postJson;
}

/**
 * Build a model from a dot or ChArUco board, one camera or a stereo pair (`generate_model`): start
 * the job, poll it to its end and hand its answer to `onModel`. The Planar and Stereo tabs share it.
 *
 * As with a stepped board, the poll belongs to the open tab: a page reload, another calibration
 * tab or a change of source, camera or board stops it. The server's job runs on and saves its
 * model, which the tab reads the next time it loads that selection; a generate pressed meanwhile
 * is refused by the server, and its sentence is shown.
 */
export function useFlatGenerate({ selectionKey, sourcePathIdx, beginGenerate, isGenerateCurrent, post }: FlatGenerateOptions) {
  const calibrationFailure = useCalibrationFailure();
  const [state, setState] = useState<GenerateState | null>(null);
  // An outcome belongs to the selection it was made on. A running one stays shown: its poll ends
  // itself once the selection it belongs to is gone.
  useEffect(() => { setState((s) => (s?.status === 'running' ? s : null)); }, [selectionKey]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  /** `onModel` takes the completed job's answer; what it throws (a malformed answer) is shown as the failure. */
  const run = useCallback(async (
    body: Record<string, unknown>, onModel: (token: number, answer: Record<string, unknown>) => void,
  ): Promise<void> => {
    const token = beginGenerate();
    const isCurrent = () => mounted.current && isGenerateCurrent(token);
    setState({ status: 'running', job: JOB_STARTING });
    try {
      const start = parseJobStart(await post(`/backend/calibration/${ROUTE}`, body), ROUTE);
      if (start.kind === 'refused') {
        setState(isCurrent() ? { status: 'failed', error: start.error } : null);
        return;
      }
      const job = await pollJob(`/backend/calibration/${ROUTE}/status/${start.jobId}`, `${ROUTE}/status`, {
        isCurrent, onStatus: (status) => setState({ status: 'running', job: status }),
      });
      if (job === null) { setState(null); return; }
      if (job.error !== null) { setState({ status: 'failed', error: job.error }); return; }
      onModel(token, job.body);
      setState({ status: 'completed' });
    } catch (e) {
      setState(isCurrent() ? { status: 'failed', error: calibrationFailure(sourcePathIdx, e) } : null);
    }
  }, [beginGenerate, isGenerateCurrent, post, sourcePathIdx, calibrationFailure]);

  return {
    run,
    /** The running job's last status, null when none runs. */
    job: state?.status === 'running' ? state.job : null,
    generating: state?.status === 'running',
    error: state?.status === 'failed' ? state.error : null,
    completed: state?.status === 'completed',
  };
}
