'use client';

import type { Interpolator } from '@/hooks/calibration/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, errorMessage, fetchJson, postJson } from '@/lib/api';
import { parseJobStart, POLL_INTERVAL_MS } from '@/lib/applyJob';
import { JOB_LOST } from '@/lib/detectJob';
import { newlyEnded, readSheetJob, type SheetJob } from '@/lib/selfCalibration';
import { useRunFacts } from '@/contexts/RunFactsContext';

const NOT_FOUND = 404;

export interface FindSheetRequest {
  source_path_idx: number;
  camera_pair: readonly [number, number];
  runs: readonly number[];
  n_images: number;
  window_size: number;
  interpolator: Interpolator;
}

interface SelfCalibrationState {
  /** The last job of this session, running or ended; null before the first. */
  job: SheetJob | null;
  running: boolean;
  /** Why the last job could not be started or followed; null otherwise. */
  error: string | null;
  start: (request: FindSheetRequest) => Promise<void>;
}

const SelfCalibrationContext = createContext<SelfCalibrationState | null>(null);

/**
 * The self-calibration job, followed above the tabs so it goes on while another tab is open.
 * Each run's sheet is read again as that run ends.
 */
export function SelfCalibrationProvider({ children }: { children: ReactNode }) {
  const { reload } = useRunFacts();
  const [job, setJob] = useState<SheetJob | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useRef<SheetJob | null>(null);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useEffect(() => {
    if (jobId === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = readSheetJob(await fetchJson(`/backend/self_calibration/status/${jobId}`));
        if (stopped) return;
        const ended = newlyEnded(shown.current, next);
        shown.current = next;
        setJob(next);
        if (ended.length > 0) void reloadRef.current();
        if (next.status === 'starting' || next.status === 'running') timer = setTimeout(() => void poll(), POLL_INTERVAL_MS);
        else {
          setError(next.error);
          setJobId(null);
        }
      } catch (e) {
        if (stopped) return;
        setError(e instanceof ApiError && e.status === NOT_FOUND ? JOB_LOST : errorMessage(e));
        setJobId(null);
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [jobId]);

  const start = useCallback(async (request: FindSheetRequest) => {
    setStarting(true);
    setError(null);
    setJob(null);
    shown.current = null;
    try {
      const answer = parseJobStart(await postJson('/backend/self_calibration/run', request), 'self_calibration/run');
      if (answer.kind === 'refused') setError(answer.error);
      else setJobId(answer.jobId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }, []);

  const value = useMemo(
    () => ({ job, running: starting || jobId !== null, error, start }),
    [job, starting, jobId, error, start],
  );
  return <SelfCalibrationContext.Provider value={value}>{children}</SelfCalibrationContext.Provider>;
}

export function useSelfCalibrationJob(): SelfCalibrationState {
  const state = useContext(SelfCalibrationContext);
  if (state === null) throw new Error('useSelfCalibrationJob needs a SelfCalibrationProvider above it');
  return state;
}
