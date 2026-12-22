/**
 * How far a PIV run has got, as `GET /backend/piv_progress` reports it, and its wording on the
 * Run page. Pure module.
 */

import { formatDuration } from '@/lib/applyJob';

const PHASES = ['starting', 'processing', 'correlating', 'fitting', 'finished'] as const;
type Phase = (typeof PHASES)[number];

/** One progress report. Every field but the phase and the job's age is null when it does not apply. */
export interface RunProgress {
  phase: Phase;
  /** Pairs of the whole run, or an ensemble pass's batches. */
  done: number | null;
  total: number | null;
  elapsedS: number;
  remainingS: number | null;
  /** How long ago the last pair or batch finished, once that is far longer than they take. */
  quietS: number | null;
  pass: number | null;
  totalPasses: number | null;
  stepElapsedS: number | null;
  datasetNumber: number | null;
  datasetTotal: number | null;
  datasetLabel: string | null;
  camera: number | null;
}

const WHERE = 'piv_progress';

function numberOrNull(body: Record<string, unknown>, field: string): number | null {
  const value = body[field];
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${WHERE}: ${field} is ${JSON.stringify(value)}, not a number or null`);
  }
  return value;
}

/** Read a progress reply; throws, naming the field, when it is not one. */
export function readRunProgress(reply: unknown): RunProgress {
  if (reply === null || typeof reply !== 'object' || Array.isArray(reply)) {
    throw new Error(`${WHERE}: the reply is ${JSON.stringify(reply)}, not a run's progress`);
  }
  const body = reply as Record<string, unknown>;
  const { phase, dataset_label: datasetLabel } = body;
  if (!(PHASES as readonly unknown[]).includes(phase)) {
    throw new Error(`${WHERE}: phase is ${JSON.stringify(phase)}, not ${PHASES.join(', ')}`);
  }
  if (datasetLabel !== null && typeof datasetLabel !== 'string') {
    throw new Error(`${WHERE}: dataset_label is ${JSON.stringify(datasetLabel)}, not text or null`);
  }
  const elapsedS = numberOrNull(body, 'elapsed_s');
  if (elapsedS === null) throw new Error(`${WHERE}: elapsed_s is null`);
  return {
    phase: phase as Phase,
    done: numberOrNull(body, 'done'),
    total: numberOrNull(body, 'total'),
    elapsedS,
    remainingS: numberOrNull(body, 'remaining_s'),
    quietS: numberOrNull(body, 'quiet_s'),
    pass: numberOrNull(body, 'pass'),
    totalPasses: numberOrNull(body, 'total_passes'),
    stepElapsedS: numberOrNull(body, 'step_elapsed_s'),
    datasetNumber: numberOrNull(body, 'dataset_number'),
    datasetTotal: numberOrNull(body, 'dataset_total'),
    datasetLabel,
    camera: numberOrNull(body, 'camera'),
  };
}

/** What the page shows of a running job. */
export interface ProgressView {
  text: string;
  /** The bar, whole percent rounded down, or null for no bar. */
  percent: number | null;
  remainingS: number | null;
  /** Shown as time elapsed when there is no time left to show. */
  elapsedS: number | null;
}

const NO_COUNT = { percent: null, remainingS: null, elapsedS: null };

/** What a running job is doing. `null` is a job that has not been asked about yet. */
export function progressView(p: RunProgress | null): ProgressView {
  if (p === null) return { ...NO_COUNT, text: 'Starting' };
  const passText = `Pass ${p.pass} of ${p.totalPasses}`;
  // Rounded down, so that the bar is full only once everything is counted (the reply's own
  // percent rounds to the nearest).
  const percent = p.done === null || !p.total ? null : Math.floor((100 * p.done) / p.total);
  const quiet = (what: string) => (p.quietS === null ? '' : `, ${what} for ${formatDuration(p.quietS)}`);
  switch (p.phase) {
    case 'starting':
      // Also a run that cannot write its progress file, to its end: it is running all the same.
      return { ...NO_COUNT, text: 'Running, no progress reported yet', elapsedS: p.elapsedS };
    case 'processing':
      // Every pair is in and the run is closing its workers, which reports no progress.
      if (p.done === p.total) return { ...NO_COUNT, text: `${p.done} of ${p.total} pairs, finishing` };
      return { text: `${p.done} of ${p.total} pairs${quiet('none finished')}`, percent, remainingS: p.remainingS, elapsedS: null };
    case 'correlating':
      // Every batch is in and the workers' planes are being added up, which reports no progress.
      if (p.done === p.total) return { ...NO_COUNT, text: `${passText}, adding up the correlation planes` };
      return { text: `${passText}, correlating${quiet('no progress')}`, percent, remainingS: p.remainingS, elapsedS: null };
    case 'fitting':
      return { ...NO_COUNT, text: `${passText}, fitting`, elapsedS: p.stepElapsedS };
    case 'finished':
      return { ...NO_COUNT, text: 'Finishing' };
  }
}

/** The dataset and camera a running job is at, each only when the job has more than one; "" for neither. */
export function placeText(p: RunProgress | null, cameraCount: number): string {
  if (p === null) return '';
  const parts = [];
  if (p.datasetTotal !== null && p.datasetTotal > 1 && p.datasetNumber !== null) {
    parts.push(`Dataset ${p.datasetNumber} of ${p.datasetTotal} (${p.datasetLabel})`);
  }
  if (cameraCount > 1 && p.camera !== null) parts.push(`camera ${p.camera}`);
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** How many pairs an ended job processed, "1200 of 2000 pairs"; null for an ensemble job, which counts none. */
export function endedCount(p: RunProgress | null): string | null {
  return p === null || p.done === null || p.total === null ? null : `${p.done} of ${p.total} pairs`;
}
