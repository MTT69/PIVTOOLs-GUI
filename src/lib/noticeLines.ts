/**
 * The lines under the source boxes of Setup and the calibration tabs, one per source. Pure
 * module; `hooks/useNoticeLines` holds one in React state.
 *
 * Each source keeps a sequence number, so a line written by an action that a newer one on
 * the same source has overtaken is dropped instead of replacing the newer line.
 */

import type { LineHandle } from './sourceFill';

export class NoticeLines<N> {
  private notices: ReadonlyMap<number, N> = new Map();
  private readonly seq = new Map<number, number>();

  /** `onChange` receives the new map after every change, for the page to render. */
  constructor(private readonly onChange: (notices: ReadonlyMap<number, N>) => void) {}

  /** The line of source `idx` now, or undefined. */
  get(idx: number): N | undefined {
    return this.notices.get(idx);
  }

  /** Set the line of source `idx`; null clears it. */
  set(idx: number, notice: N | null): void {
    const next = new Map(this.notices);
    if (notice === null) next.delete(idx);
    else next.set(idx, notice);
    this.notices = next;
    this.onChange(next);
  }

  /**
   * The line of source `idx` for one action. A commit (`advance`) overtakes every earlier
   * action on the source; an action that does not advance (an Undo) is overtaken by the next
   * commit. `show` writes only while the action is current.
   */
  line(idx: number, advance: boolean): LineHandle<N> {
    const seq = (this.seq.get(idx) ?? 0) + (advance ? 1 : 0);
    this.seq.set(idx, seq);
    const current = () => this.seq.get(idx) === seq;
    const show = (notice: N | null) => {
      if (current()) this.set(idx, notice);
    };
    return { current, show };
  }
}
