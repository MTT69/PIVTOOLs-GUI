import { describe, expect, it } from 'vitest';
import type { Sheet } from '@/lib/runFacts';
import { newlyEnded, pairKey, readSheetJob, runStageText, sheetDegrees, sheetFound, sheetStateText, waitingRuns } from './selfCalibration';

const run = (index: number, state: string, more = {}) => ({ index, source: `C:\\r${index}`, label: `r${index}`, state, stage: null, sheet: null, error: null, ...more });
const job = (...runs: object[]) => readSheetJob({ status: 'running', error: null, notes: [], runs });
const sheet = (more: Partial<Sheet> = {}): Sheet => ({
  z_mm: 0.6, tilt_x_rad: 0, tilt_y_rad: 0, state: 'settled', n_images: 20, window_size: 64, interpolator: 'lanczos4', rms_px: 0.1, iterations: 2,
  copied_from: null, model_fingerprint: 'a', corner_shift_px: [[0, 0], [0, 0]], ...more,
});

describe('readSheetJob', () => {
  it('reads each run with its windows', () => {
    const read = job(run(2, 'done', { windows_measured: 588, windows_total: 594, figures_unwritten: {} }));
    expect(read.runs[0]).toMatchObject({ index: 2, state: 'done', windowsMeasured: 588, windowsTotal: 594 });
  });
  it('reads why no sheet was found, and null when one was', () => {
    const read = job(run(0, 'done', { lost: '3 of 594 windows match' }), run(1, 'done', { lost: null }));
    expect(read.runs.map((r) => r.lost)).toEqual(['3 of 594 windows match', null]);
  });
  it('refuses a reply without runs', () => {
    expect(() => readSheetJob({ status: 'running', notes: [] })).toThrow('runs');
  });
});

describe('newlyEnded', () => {
  it('names each run once, whether it was found or failed', () => {
    const first = job(run(0, 'done'), run(1, 'running'), run(2, 'waiting'));
    expect(newlyEnded(null, first)).toEqual([0]);
    expect(newlyEnded(first, job(run(0, 'done'), run(1, 'failed'), run(2, 'running')))).toEqual([1]);
  });
});

describe('words', () => {
  it('says what a run is doing, and nothing once it ended', () => {
    const [a, b, c] = job(run(0, 'running', { stage: 'finding_sheet' }), run(1, 'waiting'), run(2, 'done')).runs;
    expect([a, b, c].map(runStageText)).toEqual(['Finding the sheet…', 'Waiting', null]);
  });
  it('names a sheet by its state and the run it was copied from', () => {
    expect(sheetStateText(null)).toBe('Not found yet');
    expect(sheetStateText(sheet({ copied_from: 'D:\\data\\run 3\\' }))).toBe('Settled, from run 3');
    expect(sheetStateText(sheet({ state: 'at_board' }))).toBe('At the board');
  });
  it('shows no numbers for a run where no sheet was found', () => {
    const none = sheet({ state: 'not_found' });
    expect([sheetFound(none), sheetStateText(none)]).toEqual([false, 'No sheet found']);
    expect([sheetFound(null), sheetFound(sheet({ state: 'not_settled' }))]).toEqual([false, true]);
  });
  it('takes which runs wait from the backend, which knows the present camera model', () => {
    const waits = waitingRuns({ success: true, runs: [{ index: 0, waits: null }, { index: 2, waits: 'the camera model was made again' }] });
    expect([...waits]).toEqual([[2, 'the camera model was made again']]);
  });
  it('keys a pair by its lower camera and shows tilts in degrees', () => {
    expect(pairKey([4, 2])).toBe('Cam2_Cam4');
    expect(sheetDegrees(Math.PI / 180)).toBe('1.000');
  });
});
