import { describe, expect, it } from 'vitest';
import { createSupersedingSeq } from './supersedingSeq';

/** A page's Detect state as the calibration core holds it: busy flag and job line. */
function page() {
  const state = { detecting: false, job: null as string | null };
  const seq = createSupersedingSeq(() => { state.detecting = false; state.job = null; });
  /** Press Detect: take a ticket, then show busy (the order the core uses). */
  const pressDetect = () => {
    const token = seq.next();
    state.detecting = true;
    state.job = 'Detecting 3 of 14';
    return token;
  };
  return { state, seq, pressDetect };
}

describe('createSupersedingSeq', () => {
  it('drops a running Detect and clears its busy state when a restore takes a ticket', () => {
    const { state, seq, pressDetect } = page();
    const detect = pressDetect();
    const restore = seq.next();
    expect(seq.isCurrent(detect)).toBe(false);
    expect(seq.isCurrent(restore)).toBe(true);
    expect(state).toEqual({ detecting: false, job: null });
  });

  it('drops a running Detect and clears its busy state on a source change', () => {
    const { state, seq, pressDetect } = page();
    const detect = pressDetect();
    seq.invalidate();
    expect(seq.isCurrent(detect)).toBe(false);
    expect(state).toEqual({ detecting: false, job: null });
  });

  it('leaves a new Detect busy after the ticket it superseded is cleared', () => {
    const { state, seq, pressDetect } = page();
    const first = pressDetect();
    const second = pressDetect();
    expect(seq.isCurrent(first)).toBe(false);
    expect(seq.isCurrent(second)).toBe(true);
    expect(state.detecting).toBe(true);
    expect(state.job).toBe('Detecting 3 of 14');
  });
});
