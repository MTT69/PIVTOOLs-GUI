/**
 * The calibration's detection and model-building jobs as the GUI reads them: the flat Detect's
 * start reply, every job's status poll (the job's record, a completed job's result at top level,
 * 404 once the server no longer holds the job), the poll loop itself, and what is shown while one
 * runs: a Detect's line ("Reading 14 images…", "Detecting 3 of 14", "Saving…") and a model
 * build's step ("Fitting the camera model").
 */
import { ApiError, backendError, errorMessage, fetchJson } from '@/lib/api';

/** Poll interval of a calibration job's status. */
export const JOB_POLL_MS = 500;

/** HTTP status of a poll for a job the server does not hold (restarted, or the job expired). */
const JOB_NOT_FOUND_STATUS = 404;

/** What a poll for a job the server no longer holds says. */
export const JOB_LOST = 'the server no longer has this job (it may have restarted); start it again';

const JOB_STATES = ['starting', 'running', 'completed', 'failed'] as const;
export type JobState = (typeof JOB_STATES)[number];

/** One status poll of a job. */
export interface JobStatus {
  status: JobState;
  /** Views (or poses) detected so far; null while the job has not counted any. */
  processed: number | null;
  /** Views (or poses) the job will detect; null while it has not said. */
  total: number | null;
  /** What the job is doing (`stage`: loading, cam1_detecting, cam1_frame3, saving, …); null when it has not said. */
  stage: string | null;
  /** Estimated seconds left; null while the job has no rate to tell it from. */
  remainingS: number | null;
  /** Seconds since the job started; null until its first poll. */
  elapsedS: number | null;
  /** A failed job's "Type: message"; null otherwise. */
  error: string | null;
  /** The whole reply: a completed job's result is in it. */
  body: Record<string, unknown>;
}

/** What a job shows from the press until its first poll answers. */
export const JOB_STARTING: JobStatus = {
  status: 'starting', processed: null, total: null, stage: null, remainingS: null, elapsedS: null, error: null, body: {},
};

/** A count field of a job reply: a whole number from 0, or null while the job has not set it. */
function readCount(value: unknown, field: string, where: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${where}: ${field} is ${JSON.stringify(value)}, not a count`);
  }
  return value;
}

/** A time field of a job reply: seconds from 0, or null while the job has none. */
function readSeconds(value: unknown, field: string, where: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !(value >= 0)) {
    throw new Error(`${where}: ${field} is ${JSON.stringify(value)}, not a number of seconds`);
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
  const stage = body.stage ?? null;
  if (stage !== null && typeof stage !== 'string') throw new Error(`${where}: stage is ${JSON.stringify(stage)}, not text`);
  return {
    status: state,
    processed: readCount(body.processed, 'processed', where),
    total: readCount(body.total, 'total', where),
    stage,
    remainingS: readSeconds(body.estimated_remaining, 'estimated_remaining', where),
    elapsedS: readSeconds(body.elapsed_time, 'elapsed_time', where),
    error: state === 'failed' ? backendError(body.error, `${where} answered a failed job`) : null,
    body,
  };
}

/**
 * A camera's stage of a detect job: `cam<n>_loading` (its images being read), `cam<n>_detecting`
 * (its views handed to the detection, none back yet) or `cam<n>_frame<f>` (view f just landed).
 */
const CAMERA_STAGE = /^cam(\d+)_(loading|detecting|frame\d+)$/;

/** The detection is starting: before the job exists, and before it reads an image. */
const STARTING_TEXT = 'Starting detection…';

/**
 * What a running job is doing in words, from its `stage`, or null when the count says it best (a
 * view just landed, or a stage it does not know). The flat job reads each camera's images
 * (`cam<n>_loading`), hands them to the detection (`cam<n>_detecting`), counts each view as it
 * lands (`cam<n>_frame<f>`) and saves (`saving`); the stepped job reads every image (`loading`),
 * then counts each pose; the multi-camera job goes through `loading` and `detecting` for each
 * camera and counts under them. The first views take seconds to land while worker processes start.
 */
function stageWords({ stage, processed, total }: JobStatus): string | null {
  if (stage === 'starting') return STARTING_TEXT;
  if (stage === 'loading') return total === null || processed ? 'Reading images…' : `Reading ${total} images…`;
  if (stage === null || stage === 'detecting') return processed ? null : STARTING_TEXT;
  if (stage === 'saving') return 'Saving…';
  const camera = CAMERA_STAGE.exec(stage);
  if (camera === null) return null;
  if (camera[2] === 'loading') return `Reading camera ${camera[1]}'s images…`;
  if (camera[2] === 'detecting') return `Starting detection on camera ${camera[1]}…`;
  return null;
}

/**
 * The line beside Detect for the job's last poll; null when no job runs. While the job reads
 * images, starts the detection or saves, it says so in words (with the count once views are done);
 * while views land it counts them. A stage it does not know shows the count, never nothing.
 */
export function detectProgressText(job: JobStatus | null): string | null {
  if (job == null) return null;
  const counted = job.processed != null && job.total != null;
  const count = counted ? `${job.processed} of ${job.total}` : null;
  if (job.status === 'failed') return count ? `Detection failed after ${count}` : 'Detection failed';
  if (job.status === 'completed') return count ? `Detected ${count}` : 'Detected';
  const words = stageWords(job);
  if (words !== null) {
    const done = job.stage !== 'saving' && count !== null && job.processed !== 0 ? ` (${count} done)` : '';
    return `${words}${done}`;
  }
  return count ? `Detecting ${count}` : STARTING_TEXT;
}

/** A running job's views done of how many, for its bar; null while it has not counted any to do. */
export function viewCount({ processed, total }: JobStatus): { done: number; total: number; percent: number } | null {
  if (processed === null || total === null || total === 0) return null;
  return { done: processed, total, percent: (100 * processed) / total };
}

/** Whether a model build is detecting the board: its one step that counts, with a time left. */
export const isDetecting = (job: JobStatus): boolean => job.stage === 'detecting';

/** The steps of a model build other than detecting. */
const MODEL_STEPS: Record<string, string> = {
  loading: 'Reading the images',
  fitting: 'Fitting the camera model',
  figures: 'Drawing the figures',
  saving: 'Saving the model',
};

/**
 * The step a model build is at, in words. Steps can come round again and their order varies by
 * model, so a step is named and never numbered. One this does not know is named as the job names it.
 */
export function modelStepText(job: JobStatus): string {
  if (job.stage === null) return 'Starting…';
  if (isDetecting(job)) return detectProgressText(job) ?? STARTING_TEXT;
  return MODEL_STEPS[job.stage] ?? `Working (${job.stage})`;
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
