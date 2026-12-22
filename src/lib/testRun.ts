/**
 * A test run: the first or last few pairs of an instantaneous run, processed with the same
 * settings into the base folder's own `test_first` or `test_last` folder. Pure module.
 */
import { getBatchFilters } from '@/hooks/filterDefinitions';

/** Which end of the run a test takes, as `/backend/run_piv` names it. */
export type TestEnd = 'first' | 'last';

/** The folder in a base folder each test writes (`TEST_FOLDERS` in `pivtools_core/paths.py`). */
const TEST_FOLDERS: Record<TestEnd, string> = { first: 'test_first', last: 'test_last' };

/** Consecutive pairs by their 1-based numbers in the full run, both ends included. */
export interface PairSpan {
  from: number;
  to: number;
}

/** A test run as it was started. */
export interface TestRun {
  end: TestEnd;
  /** The pairs it processes on every camera and dataset. */
  pairs: PairSpan;
}

/** The settings that decide which pairs a test takes. */
export interface TestSettings {
  pairs: number;
  /** Pairs in one loop. */
  perLoop: number;
  workers: number;
  batchSize: number;
  filterTypes: readonly string[];
}

/** From this many workers a test gives each worker one pair, with fewer two. */
const WORKERS_FOR_ONE_PAIR_EACH = 4;

/**
 * The pairs a test takes, or null when the run has none. The backend's rule
 * (`run_pairs` in `pivtools_core/quick_test.py`), repeated here because no route names a test's
 * pairs: the page says them before the test starts, and offers them for viewing once it ended.
 * A time or POD filter works on whole batches, so with one the test is the run's first or last
 * full batch; a batch never spans two loops.
 */
export function testPairs(end: TestEnd, s: TestSettings): PairSpan | null {
  if (s.pairs === 0) return null;
  if (getBatchFilters().some(({ type }) => s.filterTypes.includes(type))) {
    const batch = Math.min(s.batchSize, s.perLoop);
    const from = end === 'first' ? 1 : s.pairs - s.perLoop + (Math.floor(s.perLoop / batch) - 1) * batch + 1;
    return { from, to: from + batch - 1 };
  }
  const wanted = s.workers >= WORKERS_FOR_ONE_PAIR_EACH ? s.workers : 2 * s.workers;
  const count = Math.min(wanted, s.pairs);
  const from = end === 'first' ? 1 : s.pairs - count + 1;
  return { from, to: from + count - 1 };
}

/** "pair 7" or "pairs 1996 to 2000". */
export const spanText = ({ from, to }: PairSpan): string => (from === to ? `pair ${from}` : `pairs ${from} to ${to}`);

/** The pair numbers of a span, in order. */
export const spanPairs = ({ from, to }: PairSpan): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** The folder of `base` a test writes, which is laid out inside as a base folder. */
export const testFolder = (base: string, end: TestEnd): string => `${base.replace(/[\\/]+$/, '')}/${TEST_FOLDERS[end]}`;
