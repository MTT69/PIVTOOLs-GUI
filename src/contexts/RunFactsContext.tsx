'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { errorMessage, fetchJson, postJson } from '@/lib/api';
import { withUpdatedRuns, type RunFacts } from '@/lib/runFacts';

interface RunFactsState {
  /** Every dataset's facts, in dataset order; empty until they have loaded. */
  runs: readonly RunFacts[];
  loading: boolean;
  /** Why the facts could not be loaded, or null. */
  error: string | null;
  reload: () => Promise<void>;
  /** Save the time between images (seconds, null clears it) of `indices`. Throws the backend's refusal. */
  saveTimeStep: (indices: readonly number[], dtS: number | null) => Promise<void>;
  /** Decide the light sheet of some runs without finding it again. Throws the backend's refusal. */
  saveSheets: (request: SheetRequest) => Promise<void>;
}

/** What to take as the sheet of `runs`: the one found, the board's plane, or run `from`'s. */
export interface SheetRequest {
  source_path_idx: number;
  camera_pair: readonly [number, number];
  runs: readonly number[];
  action: 'accept' | 'at_board' | 'copy';
  from?: number;
}

const RunFactsContext = createContext<RunFactsState | null>(null);

interface RunFactsReply {
  runs: RunFacts[];
}

/** The parts of config.yaml that decide which runs there are and how their images pair. */
interface RunListConfig {
  paths: { source_paths: string[] };
  images: unknown;
}

/**
 * The runs' facts, held once above the tabs: Setup edits the time step, Self-calibration the
 * light sheet, and the Convert cards read both. Loaded again whenever a setting that decides
 * which runs there are, or how they are read, changes.
 */
export function RunFactsProvider({ config, children }: { config: RunListConfig; children: ReactNode }) {
  const [runs, setRuns] = useState<readonly RunFacts[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the newest load may answer: an older one describes runs no longer listed.
  const newest = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++newest.current;
    setLoading(true);
    try {
      const reply = await fetchJson<RunFactsReply>('/backend/runs/facts');
      if (mine !== newest.current) return;
      setRuns(reply.runs);
      setError(null);
    } catch (e) {
      if (mine !== newest.current) return;
      setRuns([]);
      setError(errorMessage(e));
    } finally {
      if (mine === newest.current) setLoading(false);
    }
  }, []);

  const key = JSON.stringify([config.paths.source_paths, config.images]);
  useEffect(() => {
    void reload();
  }, [key, reload]);

  const saveTimeStep = useCallback(async (indices: readonly number[], dtS: number | null) => {
    const reply = await postJson<RunFactsReply>('/backend/runs/dt', { runs: indices, dt_s: dtS });
    setRuns((shown) => withUpdatedRuns(shown, reply.runs));
  }, []);

  const saveSheets = useCallback(async (request: SheetRequest) => {
    const reply = await postJson<RunFactsReply>('/backend/self_calibration/sheet', request);
    setRuns((shown) => withUpdatedRuns(shown, reply.runs));
  }, []);

  const value = useMemo(
    () => ({ runs, loading, error, reload, saveTimeStep, saveSheets }),
    [runs, loading, error, reload, saveTimeStep, saveSheets],
  );
  return <RunFactsContext.Provider value={value}>{children}</RunFactsContext.Provider>;
}

export function useRunFacts(): RunFactsState {
  const state = useContext(RunFactsContext);
  if (state === null) throw new Error('useRunFacts needs a RunFactsProvider above it');
  return state;
}
