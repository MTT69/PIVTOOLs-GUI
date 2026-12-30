import { useEffect, useState } from 'react';
import { errorMessage, fetchJson } from '@/lib/api';
import type { RunFacts } from '@/lib/runFacts';
import { waitingRuns, type SheetsReply } from '@/lib/selfCalibration';

/**
 * Which runs wait for the user's decision on their light sheet, and why, by run index. The
 * backend judges each sheet against the present stereo model of `sourceIdx`, so a sheet found
 * with an earlier model or another crop waits too. Nothing is asked while `pair` is null.
 */
export function useWaitingSheets(
  sourceIdx: number, pair: readonly [number, number] | null, runs: readonly RunFacts[],
): { waits: ReadonlyMap<number, string>; error: string | null } {
  const [waits, setWaits] = useState<ReadonlyMap<number, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const cameras = pair === null ? null : pair.join(',');
  // Asked again whenever a sheet changes, since the answer is about the sheets.
  const sheetsKey = JSON.stringify(runs.map((run) => run.sheets));
  useEffect(() => {
    setWaits(new Map());
    setError(null);
    if (cameras === null) return;
    let stale = false;
    fetchJson<SheetsReply>(`/backend/runs/facts/sheets?source_path_idx=${sourceIdx}&camera_pair=${cameras}`).then(
      (reply) => {
        if (stale) return;
        if (reply.success) setWaits(waitingRuns(reply));
        else setError(reply.error);
      },
      (e) => { if (!stale) setError(errorMessage(e)); },
    );
    return () => { stale = true; };
  }, [sourceIdx, cameras, sheetsKey]);
  return { waits, error };
}
