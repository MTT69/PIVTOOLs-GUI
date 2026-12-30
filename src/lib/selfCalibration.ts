/**
 * Self-calibration as the GUI reads it: one job that finds the light sheet of many runs
 * (`POST /backend/self_calibration/run`, polled at `/self_calibration/status/<job_id>`), and the
 * words for a run's sheet. The sheet itself is one of the run's facts (`lib/runFacts.ts`).
 */
import type { Sheet } from '@/lib/runFacts';
import type { FiguresUnwritten } from '@/lib/figuresUnwritten';

export type SheetRunState = 'waiting' | 'running' | 'done' | 'failed';

/** One run of a self-calibration job. */
export interface SheetRun {
  index: number;
  label: string;
  state: SheetRunState;
  /** `loading`, `finding_sheet` or `saving` while it runs. */
  stage: string | null;
  /** Why it failed; null otherwise. */
  error: string | null;
  /** Windows whose correlation was measured, of how many; null until it is done. */
  windowsMeasured: number | null;
  windowsTotal: number | null;
  /** Why no sheet could be found, its saved one being "not found"; null otherwise. */
  lost: string | null;
  figuresUnwritten: FiguresUnwritten;
}

export interface SheetJob {
  status: 'starting' | 'running' | 'completed' | 'failed';
  /** A fault outside any one run; null otherwise. */
  error: string | null;
  /** What the cameras' models cannot see, one sentence per camera. */
  notes: string[];
  runs: SheetRun[];
}

const WHERE = 'self_calibration/status';

/** Read one status poll; throws naming what is missing. */
export function readSheetJob(body: Record<string, unknown>): SheetJob {
  const { status, notes, runs, error } = body;
  if (status !== 'starting' && status !== 'running' && status !== 'completed' && status !== 'failed') {
    throw new Error(`${WHERE}: status is ${JSON.stringify(status)}`);
  }
  if (!Array.isArray(notes) || !Array.isArray(runs)) throw new Error(`${WHERE} carries no notes or runs`);
  return {
    status,
    error: typeof error === 'string' ? error : null,
    notes: notes as string[],
    runs: (runs as Record<string, unknown>[]).map((r) => ({
      index: r.index as number,
      label: r.label as string,
      state: r.state as SheetRunState,
      stage: (r.stage ?? null) as string | null,
      error: (r.error ?? null) as string | null,
      windowsMeasured: (r.windows_measured ?? null) as number | null,
      windowsTotal: (r.windows_total ?? null) as number | null,
      lost: (r.lost ?? null) as string | null,
      figuresUnwritten: (r.figures_unwritten ?? {}) as FiguresUnwritten,
    })),
  };
}

/** The runs of `next` that ended since `prev`: their saved sheets have changed. */
export function newlyEnded(prev: SheetJob | null, next: SheetJob): number[] {
  const ended = (run: SheetRun) => run.state === 'done' || run.state === 'failed';
  const before = new Set((prev?.runs ?? []).filter(ended).map((run) => run.index));
  return next.runs.filter((run) => ended(run) && !before.has(run.index)).map((run) => run.index);
}

/** The key a pair's sheet is saved under, the lower camera first. */
export function pairKey(pair: readonly [number, number]): string {
  return `Cam${Math.min(...pair)}_Cam${Math.max(...pair)}`;
}

const STAGES: Record<string, string> = {
  loading: 'Reading images…',
  finding_sheet: 'Finding the sheet…',
  saving: 'Saving…',
};

/** What a run of a job is doing, or null once it has ended. */
export function runStageText(run: SheetRun): string | null {
  if (run.state === 'waiting') return 'Waiting';
  if (run.state !== 'running') return null;
  return run.stage === null ? 'Starting…' : STAGES[run.stage] ?? `Working (${run.stage})`;
}

/** The reply of `/runs/facts/sheets`: `waits` is why the apply would leave a run out, else null. */
export type SheetsReply =
  | { success: false; error: string }
  | { success: true; runs: { index: number; waits: string | null }[] };

/** The runs that wait for a decision on their sheet, and why, by run index. */
export function waitingRuns(reply: SheetsReply & { success: true }): Map<number, string> {
  return new Map(reply.runs.flatMap((run) => (run.waits === null ? [] : [[run.index, run.waits] as const])));
}

/** Whether a run holds a measured or chosen sheet: its numbers mean something. */
export const sheetFound = (sheet: Sheet | null): sheet is Sheet => sheet !== null && sheet.state !== 'not_found';

/** A saved sheet's state in words; a run with none is converted on the board plane. */
export function sheetStateText(sheet: Sheet | null): string {
  if (sheet === null) return 'Not found yet';
  const from = sheet.copied_from === null ? '' : `, from ${folderName(sheet.copied_from)}`;
  switch (sheet.state) {
    case 'settled': return `Settled${from}`;
    case 'not_settled': return `Not settled${from}`;
    case 'not_found': return `No sheet found${from}`;
    case 'accepted': return `Accepted${from}`;
    case 'at_board': return `At the board${from}`;
  }
}

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** Digits shown of a distance (mm) and of a tilt (degrees). */
const MM_DIGITS = 3;
const DEG_DIGITS = 3;

export const sheetMm = (mm: number): string => mm.toFixed(MM_DIGITS);
export const sheetDegrees = (rad: number): string => ((rad * 180) / Math.PI).toFixed(DEG_DIGITS);
