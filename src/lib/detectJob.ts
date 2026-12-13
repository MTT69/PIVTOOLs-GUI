/**
 * The calibration's background jobs as the GUI reads them: the flat Detect's start reply, every
 * job's status poll (`_job_status_response`: the job's record, a completed job's result at top
 * level, 404 once the server no longer holds the job), the poll loop itself and the line shown
 * beside Detect while it runs ("Detecting 3 of 14").
 */
import { ApiError, backendError, errorMessage, fetchJson } from '@/lib/api';

/** Poll interval of a calibration job's status. */
export const JOB_POLL_MS = 500;

/** HTTP status of a poll for a job the server does not hold (restarted, or the job expired). */
const JOB_NOT_FOUND_STATUS = 404;

/** What a poll for a job the server no longer holds says. */
export const JOB_LOST = 'the server no longer has this job (it may have restarted); press Detect again';

const JOB_STATES = ['starting', 'running', 'completed', 'failed'] as const;
export type JobState = (typeof JOB_STATES)[number];

/** One status poll of a job. */
export interface JobStatus {
  status: JobState;
  /** Views (or poses) detected so far; null while the job has not counted any. */
  processed: number | null;
  /** Views (or poses) the job will detect; null while it has not said. */
  total: number | null;
  /** A failed job's "Type: message"; null otherwise. */
  error: string | null;
  /** The whole reply: a completed job's result is in it. */
  body: Record<string, unknown>;
}

/** What a Detect shows from the press until its job's first poll answers. */
export const JOB_STARTING: JobStatus = { status: 'starting', processed: null, total: null, error: null, body: {} };

/** A count field of a job reply: a whole number from 0, or null while the job has not set it. */
function readCount(value: unknown, field: string, where: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${where}: ${field} is ${JSON.stringify(value)}, not a count`);
  }
  return value;
}

/** Read one status poll; `where` names the route in what it throws. */
export function readJobStatus(reply: unknown, where: string): JobStatus {
  if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) {
    throw new Error(`${where}: the reply is ${JSON.stringify(reply)}, not a job status`);
  }
  const body = reply as Record<string, unknown>;
  const status = body.status;
  if (typeof status !== 'string' || !(JOB_STATES as readonly string[]).includes(status)) {
    throw new Error(`${where}: status is ${JSON.stringify(status)}, not ${JOB_STATES.join(', ')}`);
  }
  const state = status as JobState;
  return {
    status: state,
    processed: readCount(body.processed, 'processed', where),
    total: readCount(body.total, 'total', where),
    error: state === 'failed' ? backendError(body.error, `${where} answered a failed job`) : null,
    body,
  };
}

/** The line beside Detect for the job's last poll; null when no job runs. */
export function detectProgressText(job: JobStatus | null): string | null {
  if (job == null) return null;
  const counted = job.processed != null && job.total != null;
  const count = counted ? `${job.processed} of ${job.total}` : null;
  if (job.status === 'failed') return count ? `Detection failed after ${count}` : 'Detection failed';
  if (job.status === 'completed') return count ? `Detected ${count}` : 'Detected';
  return count ? `Detecting ${count}` : 'Starting detection';
}

/** The flat Detect's start reply: a job to poll, or the reason it was refused before one started. */
export type DetectViewsStart =
  | { kind: 'started'; jobId: string; total: number }
  | { kind: 'refused'; error: string };

/** Read the reply to `POST /calibration/detect_views`. */
export function readDetectViewsStart(reply: Record<string, unknown>): DetectViewsStart {
  const where = 'detect_views';
  if (typeof reply.success !== 'boolean') {
    throw new Error(`${where}: success is ${JSON.stringify(reply.success)}, not true or false`);
  }
  if (!reply.success) return { kind: 'refused', error: backendError(reply.error, `${where} answered success false`) };
  if (typeof reply.job_id !== 'string' || reply.job_id === '') {
    throw new Error(`${where}: job_id is ${JSON.stringify(reply.job_id)}, not a job`);
  }
  const total = readCount(reply.total, 'total', where);
  if (total === null) throw new Error(`${where}: the reply carries no total`);
  return { kind: 'started', jobId: reply.job_id, total };
}

export interface PollOptions {
  /** False once the poll's answer is no longer wanted: unmount, a new Detect, an input change. */
  isCurrent: () => boolean;
  /** Every status read while the poll is current, the last one included. */
  onStatus: (status: JobStatus) => void;
  /** The GET (fetchJson; replaced in tests). */
  fetcher?: (url: string) => Promise<unknown>;
}

/**
 * Poll a job until it completes or fails, and answer its last status; null once it is no longer
 * current (nothing is reported after that). A poll that fails answers a failed status with its
 * message, a 404 in plain words, so the caller shows every way a job can end.
 */
export function pollJob(url: string, where: string, { isCurrent, onStatus, fetcher = fetchJson }: PollOptions): Promise<JobStatus | null> {
  const failed = (error: string): JobStatus => ({ ...JOB_STARTING, status: 'failed', error });
  return new Promise((resolve) => {
    const tick = async () => {
      if (!isCurrent()) { resolve(null); return; }
      let status: JobStatus;
      try {
        status = readJobStatus(await fetcher(url), where);
      } catch (e) {
        if (!isCurrent()) { resolve(null); return; }
        resolve(failed(e instanceof ApiError && e.status === JOB_NOT_FOUND_STATUS ? JOB_LOST : errorMessage(e)));
        return;
      }
      if (!isCurrent()) { resolve(null); return; }
      onStatus(status);
      if (status.status === 'completed' || status.status === 'failed') resolve(status);
      else setTimeout(() => { void tick(); }, JOB_POLL_MS);
    };
    void tick();
  });
}
