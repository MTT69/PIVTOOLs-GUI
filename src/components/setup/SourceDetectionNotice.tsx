import { Button } from "@/components/ui/button";
import type { NoticeView } from "@/lib/sourceFill";
import { recordingSummary } from "@/lib/sourcePicker";

const TONE_CLASSES: Record<NoticeView["tone"], string> = {
  info: "text-blue-700",
  warning: "text-amber-700",
  error: "text-red-600",
};

/** A line that may offer Undo needs the handler; a line that never offers it (a calibration fill) takes none. */
type UndoProps =
  | { view: NoticeView; onUndo: () => void }
  | { view: NoticeView & { undo: false }; onUndo?: never };

/**
 * The line under a source box after its path was detected: the fill's summary with
 * Undo, a later source's difference, the recordings to pick from, or an error (kept
 * line by line, so a refused config shows every issue).
 */
export function SourceDetectionNotice({
  view,
  onUndo,
  onPickRecording,
}: UndoProps & {
  onPickRecording: (path: string) => void;
}) {
  return (
    <div className="mt-1 text-sm" role={view.tone === "error" ? "alert" : "status"}>
      <div className="flex items-start gap-2">
        <p className={`whitespace-pre-line ${TONE_CLASSES[view.tone]}`}>{view.text}</p>
        {view.undo && onUndo && (
          <Button variant="link" size="sm" className="h-auto p-0" onClick={onUndo}>
            Undo
          </Button>
        )}
      </div>
      {view.recordings.length > 0 && (
        <ul className="mt-1 space-y-1">
          {view.recordings.map((row) => (
            <li key={row.path}>
              <button
                type="button"
                className="w-full rounded border px-2 py-1 text-left hover:bg-accent"
                onClick={() => onPickRecording(row.path)}
              >
                <span className="font-medium">{row.name}</span>
                <span className={`ml-2 text-xs ${row.error ? "text-red-600" : "text-muted-foreground"}`}>
                  {recordingSummary(row)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
