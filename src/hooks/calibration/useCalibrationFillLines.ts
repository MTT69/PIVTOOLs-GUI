import { MutableRefObject, useCallback, useMemo, useRef } from 'react';
import type { LineHandle } from '@/lib/sourceFill';
import { CalibrationLineView, CalibrationNotice, calibrationNoticeView } from '@/lib/calibrationFill';
import { useNoticeLines } from '@/hooks/useNoticeLines';

export interface CalibrationFillLines {
  /** The line of one commit on calibration source `idx`; it overtakes every earlier commit on that source. */
  line: (idx: number) => LineHandle<CalibrationNotice>;
  /** The camera change shown with source `idx`'s fill was applied: keep the summary, drop the suggestion. */
  camerasApplied: (idx: number) => void;
  /** What source `idx`'s path box, holding `boxText`, shows. */
  view: (idx: number, boxText: string) => CalibrationLineView | null;
  /**
   * The last calibration path commit, which the next one waits for: every write resolves the
   * source by index into the one `calibration_sources` list, so two interleaved commits (from
   * any calibration tab) could land one path's settings in the other's folder.
   */
  chain: MutableRefObject<Promise<unknown>>;
}

/**
 * The silent-fill lines of the calibration tabs, one per calibration source. The fill writes
 * the source's own settings, which every calibration tab reads, so a line belongs to the
 * source, not to the tab. A line from a commit that a newer commit on the same source has
 * overtaken is dropped, as on Setup. Held above the tabs (`SourceFillProvider`), so a commit
 * that ends while its tab is not shown still leaves its line for the return.
 */
export function useCalibrationFillLines(): CalibrationFillLines {
  const { notices, lines } = useNoticeLines<CalibrationNotice>();
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  const line = useCallback((idx: number) => lines.line(idx, true), [lines]);

  const camerasApplied = useCallback((idx: number) => {
    const notice = lines.get(idx);
    if (notice?.kind === 'filled') lines.set(idx, { ...notice, cameras: null });
  }, [lines]);

  const view = useCallback((idx: number, boxText: string): CalibrationLineView | null => {
    const notice = notices.get(idx);
    return notice ? calibrationNoticeView(notice, boxText) : null;
  }, [notices]);

  return useMemo(() => ({ line, camerasApplied, view, chain }), [line, camerasApplied, view]);
}
