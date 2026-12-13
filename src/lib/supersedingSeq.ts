/**
 * Latest-request-wins tickets whose every supersede runs `onSupersede`.
 *
 * Same contract as `useRequestSeq` (`next()` before a request, `isCurrent(token)` after it,
 * `invalidate()` to drop every outstanding token), plus one rule: whatever takes a new ticket or
 * invalidates the old ones also undoes what a running request shows while it waits. The
 * calibration core's Detect shows a busy button and a "Detecting n of N" line under its ticket; a
 * restore or a source change that supersedes it must clear both, or they stay frozen once the
 * superseded Detect stops polling. A caller that wants to show busy again (a new Detect) takes its
 * ticket first and sets its busy state after.
 */
export function createSupersedingSeq(onSupersede: () => void) {
  let seq = 0;
  return {
    next(): number {
      seq += 1;
      onSupersede();
      return seq;
    },
    isCurrent(token: number): boolean {
      return token === seq;
    },
    invalidate(): void {
      seq += 1;
      onSupersede();
    },
  };
}
