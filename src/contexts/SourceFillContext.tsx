"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { SourceDetectionLines, useSourceDetection } from "@/hooks/useSourceDetection";
import { CalibrationFillLines, useCalibrationFillLines } from "@/hooks/calibration/useCalibrationFillLines";
import type { SetupConfig } from "@/lib/sourceFill";

interface SourceFill {
  setup: SourceDetectionLines;
  calibration: CalibrationFillLines;
}

const SourceFillContext = createContext<SourceFill | null>(null);

/**
 * The silent fill's lines (Setup's and the calibration tabs'), held above the tabs. A tab
 * unmounts when another is chosen, while a detection it started keeps running and writes its
 * fill; held here, the fill's summary and Undo are still shown when the user comes back.
 */
export function SourceFillProvider({
  config,
  updateConfig,
  children,
}: {
  config: SetupConfig;
  updateConfig: (path: string[], value: unknown) => void;
  children: ReactNode;
}) {
  const setup = useSourceDetection(config, updateConfig);
  const calibration = useCalibrationFillLines();
  const value = useMemo(() => ({ setup, calibration }), [setup, calibration]);
  return <SourceFillContext.Provider value={value}>{children}</SourceFillContext.Provider>;
}

function useSourceFill(): SourceFill {
  const fill = useContext(SourceFillContext);
  if (fill === null) throw new Error("A source box is rendered outside SourceFillProvider.");
  return fill;
}

/** Setup's silent fill: the source boxes' lines and Undo, and the values the shown fill wrote. */
export function useSetupFill(): SourceDetectionLines {
  return useSourceFill().setup;
}

/** The calibration tabs' silent-fill lines and their commit chain. */
export function useCalibrationFill(): CalibrationFillLines {
  return useSourceFill().calibration;
}
