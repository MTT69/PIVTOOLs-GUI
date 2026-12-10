"use client";

import React from "react";
import { Button } from "@/components/ui/button";
import { CameraName } from "@/components/shared/CameraName";
import {
  type ClickRecord, type StoredClicks, type ViewSave, type ViewState,
  VIEW_CLEARED, storedRecord, viewKey,
} from "@/lib/calibrationClicks";

/** What a row's status says, and its colour: labelled, waiting for the user, left out, or refused. */
export interface RowStatus {
  text: string;
  tone: "labelled" | "waiting" | "skipped" | "refused";
  /** A badge after the text (a multi-camera moved-board tie), absent for none. */
  badge?: React.ReactNode;
}

const TONE_CLASS: Record<RowStatus["tone"], string> = {
  labelled: "text-green-700",
  waiting: "text-amber-700",
  skipped: "text-muted-foreground",
  refused: "text-red-700",
};

export interface ViewStatusListProps {
  /** One row per (camera, view), in the order to show. */
  views: ViewState[];
  /** Click records stored in the model folder, by camera and view. */
  stored: StoredClicks;
  /** The last click save of each view this session, by `viewKey`. */
  answers: Record<string, ViewSave>;
  /** Views the user chose to leave out, by `viewKey` (they are left out of the fit either way). */
  skipped: ReadonlySet<string>;
  /** The view being clicked now, by `viewKey`. */
  activeKey: string | null;
  /** Whether a row may be clicked (`useBoardClicks.canClick`). */
  canClick: (view: ViewState) => boolean;
  /** The view whose clicks set the world frame (camera 1's datum view), by `viewKey`. */
  frameKey: string | null;
  /** What the board's labelled points are called: dots, or a ChArUco board's corners. */
  pointNoun: "dot" | "corner";
  /** A line of guidance under a row (a stereo pair's same-dot clicks), null for none. */
  note?: (view: ViewState) => string | null;
  /**
   * Whether a row may be skipped (`useBoardClicks.canSkip`); without it, a view that needs clicks
   * and holds none may be.
   */
  canSkip?: (view: ViewState) => boolean;
  /**
   * A row's status in place of the one read from its detection and clicks (a multi-camera
   * image, labelled by fiducials, datum clicks or a pairing), null to read it as usual.
   */
  describe?: (view: ViewState) => RowStatus | null;
  /**
   * Whether a row with no clicks of its own offers Remove clicks for clicks stored on another
   * image that it refuses (a multi-camera datum row whose datum clicks were made elsewhere);
   * `onClearClicks` then removes those.
   */
  clearsElsewhere?: (view: ViewState) => boolean;
  /** Buttons of a row beside Click and Skip (a multi-camera image's Tie and Place), null for none. */
  actions?: (view: ViewState) => React.ReactNode;
  onClick: (view: ViewState, record: ClickRecord | null) => void;
  onSkip: (view: ViewState) => void;
  onUnskip: (view: ViewState) => void;
  /** Remove the view's stored clicks. */
  onClearClicks: (view: ViewState) => void;
  disabled?: boolean;
}

/**
 * The status line of one view: its detection, its stored clicks, and the last click save. A
 * refused removal (e.g. the view's image could not be read) leaves the stored clicks in place.
 */
function statusText(
  view: ViewState, record: ClickRecord | null, save: ViewSave | undefined, skipped: boolean,
  setsFrame: boolean, pointNoun: "dot" | "corner",
): string {
  if (save && save.answer.status === "refused") {
    return save.removal ? `clicks not removed: ${save.answer.reason}` : `clicks refused: ${save.answer.reason}`;
  }
  if (skipped) return `skipped, left out of the fit (${view.reason})`;
  if (view.status === "ok") {
    const points = `${view.nPoints} ${pointNoun}s labelled`;
    if (!record) return points;
    return setsFrame ? `${points}; its clicks set the world frame` : `${points}; its clicks are saved`;
  }
  if (view.status === "refused") return `refused: ${view.reason}`;
  if (record) return "labelled from its stored clicks";
  return `needs 3 clicks: ${view.reason}`;
}

/**
 * One row per camera and view: ok, needs 3 clicks, or refused, each with its reason. The user
 * clicks the views that take clicks, or skips a view that needs them, which is then left out
 * of the fit with its reason shown. A view's stored clicks can be removed. A refused click save
 * or removal shows its reason (e.g. a mirrored click set, an image that could not be read) on the
 * view's row.
 */
export function ViewStatusList({
  views, stored, answers, skipped, activeKey, canClick, frameKey, pointNoun, note, canSkip, describe, clearsElsewhere,
  actions, onClick, onSkip, onUnskip, onClearClicks, disabled,
}: ViewStatusListProps) {
  if (views.length === 0) return null;
  const counts = { ok: 0, needs: 0, refused: 0 };
  for (const v of views) {
    const described = describe?.(v);
    if (described) {
      if (described.tone === "labelled") counts.ok += 1;
      else if (described.tone === "refused") counts.refused += 1;
      else if (described.tone === "waiting") counts.needs += 1;
      continue;
    }
    const rec = storedRecord(stored, v.camera, v.frame);
    if (v.status === "ok" || rec) counts.ok += 1;
    else if (v.status === "needs_clicks") counts.needs += 1;
    else counts.refused += 1;
  }
  const skippable = canSkip ?? ((v: ViewState) => v.status === "needs_clicks" && storedRecord(stored, v.camera, v.frame) == null);
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">
        {counts.ok} labelled, {counts.needs} {describe ? "not labelled yet" : "need clicks"}, {counts.refused} refused
        {describe && skipped.size > 0 ? `, ${views.filter((v) => skipped.has(viewKey(v.camera, v.frame))).length} skipped` : ""}.
        Views that are not labelled are left out of the fit.
      </p>
      <div className="max-h-72 overflow-auto border rounded">
        <table className="w-full text-xs">
          <tbody>
            {views.map((v) => {
              const key = viewKey(v.camera, v.frame);
              const record = storedRecord(stored, v.camera, v.frame);
              const save = answers[key];
              const isSkipped = skipped.has(key);
              const guidance = note?.(v) ?? null;
              // A refused click save says why on its row, whatever else describes it.
              const described = save?.answer.status === "refused" ? null : describe?.(v) ?? null;
              const tone = described
                ? TONE_CLASS[described.tone]
                : save?.answer.status === "refused" || v.status === "refused"
                  ? "text-red-700"
                  : v.status === "ok" || record
                    ? "text-green-700"
                    : isSkipped ? "text-muted-foreground" : "text-amber-700";
              return (
                <tr key={key} className={`border-b last:border-0 ${key === activeKey ? "bg-blue-50" : ""}`}>
                  <td className="px-2 py-1 whitespace-nowrap"><CameraName camera={v.camera} /></td>
                  <td className="px-2 py-1 whitespace-nowrap">view {v.frame}</td>
                  <td className={`px-2 py-1 ${tone}`}>
                    {described ? described.text : statusText(v, record, save, isSkipped, key === frameKey, pointNoun)}
                    {described?.badge}
                    {save && save.answer.status === VIEW_CLEARED && <span className="text-muted-foreground"> (clicks removed)</span>}
                    {guidance && <span className="block text-blue-700">{guidance}</span>}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap text-right space-x-1">
                    {actions?.(v)}
                    {canClick(v) && !isSkipped && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={disabled}
                        onClick={() => onClick(v, record)}>
                        {record ? "Re-click" : "Click"}
                      </Button>
                    )}
                    {(record || clearsElsewhere?.(v)) && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={disabled}
                        onClick={() => onClearClicks(v)}>
                        Remove clicks
                      </Button>
                    )}
                    {(skippable(v) || isSkipped) && (isSkipped ? (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={disabled}
                        onClick={() => onUnskip(v)}>
                        Undo skip
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={disabled}
                        onClick={() => onSkip(v)}>
                        Skip
                      </Button>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
