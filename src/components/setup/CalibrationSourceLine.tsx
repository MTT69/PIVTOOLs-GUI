import type { CalibrationLineView } from "@/lib/calibrationFill";
import type { SuggestionApply } from "@/lib/sourceDiagnosis";
import { SourceDetectionNotice } from "./SourceDetectionNotice";
import { SuggestionLine } from "./SourceDiagnosis";

/**
 * The line under a calibration path box after its path was detected: the fill's summary,
 * the recordings to pick from, nothing to fill and why, or an error, as on Setup but without
 * Undo. A detected camera count that differs from Setup's shows beside the summary as its
 * one-click suggestion.
 */
export function CalibrationSourceLine({
  line,
  onPickRecording,
  onApplyCameras,
}: {
  line: CalibrationLineView | null;
  /** The tab's pick handler: a listed recording is saved and detected as itself. */
  onPickRecording: (path: string, detectPath: string) => void;
  onApplyCameras: (apply: SuggestionApply) => Promise<unknown>;
}) {
  if (!line) return null;
  return (
    <div>
      <SourceDetectionNotice view={line.view} onPickRecording={(path) => onPickRecording(path, path)} />
      {line.cameras && <SuggestionLine suggestion={line.cameras} onApply={onApplyCameras} />}
    </div>
  );
}
