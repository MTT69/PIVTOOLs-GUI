/**
 * A PIV job as the page starts it and finds it again: the record kept in the browser, and what a
 * refused start says. Pure module.
 */
import { ApiError, errorMessage } from '@/lib/api';
import type { DatasetPaths } from '@/lib/jobPaths';
import type { TestRun } from '@/lib/testRun';

export type PivMode = 'instantaneous' | 'ensemble';

/** What a job was started on. The settings on the page may change while it runs. */
export interface JobLaunch {
  /** The dataset indices it processes, in order. */
  activePaths: number[];
  /** The source and base path text of each of those datasets. */
  launchedPaths: DatasetPaths[];
  cameras: number[];
  /** The test run it is, or null for the full run. */
  test: TestRun | null;
}

/** A started job, kept in the browser so that a reloaded page finds it again. */
export interface StoredJob extends JobLaunch {
  jobId: string;
  /** When it was started, ms since the epoch. */
  timestamp: number;
}

/** A job started longer ago than this is not looked for. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Read the stored record at time `now` (ms); null when it is stale or holds no complete job. */
export function readStoredJob(text: string, now: number): StoredJob | null {
  let record: Partial<StoredJob> | null;
  try {
    record = JSON.parse(text);
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object') return null;
  const { jobId, timestamp, activePaths, launchedPaths, cameras, test } = record;
  const complete = typeof jobId === 'string' && typeof timestamp === 'number'
    && Array.isArray(activePaths) && activePaths.length > 0
    && Array.isArray(launchedPaths) && launchedPaths.length === activePaths.length
    && Array.isArray(cameras) && cameras.length > 0
    && (test === null || (typeof test === 'object' && typeof test.pairs?.from === 'number'));
  if (!complete || now - timestamp > STALE_AFTER_MS) return null;
  return { jobId, timestamp, activePaths, launchedPaths, cameras, test };
}

/** Old and new code identity ("0.7.0 (a1b2c3d)") of an ensemble resume the backend asks about. */
export interface CodeChange {
  old: string;
  new: string;
}

/** `status` of the backend's 409 when an ensemble resume finds other code (`pivtools_gui/app.py` run_piv). */
const CODE_VERSION_CHANGED = 'code_version_changed';

/** The code change a refused start asks about, or null when it was refused for another reason. */
export function codeChangeOf(e: unknown): CodeChange | null {
  if (!(e instanceof ApiError) || e.body?.status !== CODE_VERSION_CHANGED) return null;
  const { old: oldCode, new: newCode } = e.body;
  return typeof oldCode === 'string' && typeof newCode === 'string' ? { old: oldCode, new: newCode } : null;
}

/**
 * Why a run did not start, in the backend's words. The route words a refusal in `error`, but a
 * job already running and a process that could not be started in `message`.
 */
export function startFailureText(e: unknown): string {
  if (e instanceof ApiError && typeof e.body?.message === 'string') return e.body.message;
  return errorMessage(e);
}

/** The pair numbers of the vector files the backend lists ("01998.mat"), in order. */
export function listedPairs(files: unknown): number[] {
  if (!Array.isArray(files)) throw new Error('get_uncalibrated_count returned no files list');
  return files
    .map((name) => /(\d+)\.mat$/.exec(String(name)))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => parseInt(match[1], 10))
    .sort((a, b) => a - b);
}
