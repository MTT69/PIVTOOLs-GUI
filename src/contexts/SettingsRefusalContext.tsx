"use client";

import { createContext, useCallback, useContext, useEffect, type ReactNode } from "react";
import { calibrationLoadError } from "@/lib/configRefusal";

/** The open calibration tab's selected source (`calibration_sources` index) and its Retry. */
export interface TabSource {
  sourcePathIdx: number;
  retry: () => void;
}

/** What the calibration tabs report to the panel above them. */
export interface SettingsRefusalReport {
  /**
   * Record what a calibration route of source `sourcePathIdx` answered: `e` thrown, or null for
   * a clean settings read (`nextSourceRefusal`).
   */
  note: (sourcePathIdx: number, e: unknown) => void;
  /** Name the open tab's selected source and its Retry; null when no tab is open. */
  showFor: (tab: TabSource | null) => void;
}

const SettingsRefusalContext = createContext<SettingsRefusalReport | null>(null);

/** Gives the calibration tabs `report`, which feeds the panel above them. */
export function SettingsRefusalProvider({ report, children }: { report: SettingsRefusalReport; children: ReactNode }) {
  return <SettingsRefusalContext.Provider value={report}>{children}</SettingsRefusalContext.Provider>;
}

function useReport(hook: string): SettingsRefusalReport {
  const report = useContext(SettingsRefusalContext);
  if (report === null) throw new Error(`${hook} must be used inside SettingsRefusalProvider`);
  return report;
}

/** `note` of the panel: record what a settings route of a source answered (see `SettingsRefusalReport`). */
export function useNoteSettingsAnswer(): SettingsRefusalReport["note"] {
  return useReport("useNoteSettingsAnswer").note;
}

/**
 * The line a calibration route's failure shows beside its control, for source `sourcePathIdx`.
 * A refused settings.yaml goes to the panel and the line points there; any other failure keeps
 * its message.
 */
export function useCalibrationFailure(): (sourcePathIdx: number, e: unknown) => string {
  const note = useNoteSettingsAnswer();
  return useCallback((sourcePathIdx: number, e: unknown) => {
    note(sourcePathIdx, e);
    return calibrationLoadError(e);
  }, [note]);
}

/**
 * Show the panel for the open tab's selected source, with the tab's own Retry. The panel shows
 * that source's refusal, whichever tab's route reported it, and hides when the tab unmounts
 * (another tab is opened). Throws outside the calibration tabs' provider.
 */
export function useShowSettingsRefusal(sourcePathIdx: number, retry: () => void): void {
  const { showFor } = useReport("useShowSettingsRefusal");
  useEffect(() => {
    showFor({ sourcePathIdx, retry });
  }, [showFor, sourcePathIdx, retry]);
  useEffect(() => () => showFor(null), [showFor]);
}
