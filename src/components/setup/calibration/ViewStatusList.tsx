"use client";

import React from "react";
import { Button } from "@/components/ui/button";
import { CameraName } from "@/components/shared/CameraName";
import {
  type ClickRecord, type StoredClicks, type ViewSave, type ViewState,
  VIEW_CLEARED, storedRecord, viewKey,
} from "@/lib/calibrationClicks";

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
  /** Whether a row may be clicked: views that need clicks, and the view that sets the world frame. */
  canClick: (view: ViewState) => boolean;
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
function statusText(view: ViewState, record: ClickRecord | null, save: ViewSave | undefined, skipped: boolean): string {
  if (save && save.answer.status === "refused") {
    return save.removal ? `clicks not removed: ${save.answer.reason}` : `clicks refused: ${save.answer.reason}`;
  }
  if (skipped) return `skipped, left out of the fit (${view.reason})`;
  if (view.status === "ok") {
    const dots = `${view.nPoints} dots labelled`;
    return record ? `${dots}; its clicks set the world frame` : dots;
  }
  if (view.status === "refused") return `refused: ${view.reason}`;
  if (record) return "labelled from its stored clicks";
  return `needs 3 clicks: ${view.reason}`;
}

/**
 * One row per camera and view: ok, needs 3 clicks, or refused, each with its reason. The user
 * clicks only the views that need it, or skips a view, which is then left out
 * of the fit with its reason shown. A view's stored clicks can be removed. A refused click save
 * or removal shows its reason (e.g. a mirrored click set, an image that could not be read) on the
 * view's row.
 */
export function ViewStatusList({
  views, stored, answers, skipped, activeKey, canClick, onClick, onSkip, onUnskip, onClearClicks, disabled,
}: ViewStatusListProps) {
  if (views.length === 0) return null;
  const counts = { ok: 0, needs: 0, refused: 0 };
  for (const v of views) {
    const rec = storedRecord(stored, v.camera, v.frame);
    if (v.status === "ok" || rec) counts.ok += 1;
    else if (v.status === "needs_clicks") counts.needs += 1;
    else counts.refused += 1;
  }
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">
        {counts.ok} labelled, {counts.needs} need clicks, {counts.refused} refused.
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
              const tone = save?.answer.status === "refused" || v.status === "refused"
                ? "text-red-700"
                : v.status === "ok" || record
                  ? "text-green-700"
                  : isSkipped ? "text-muted-foreground" : "text-amber-700";
              return (
                <tr key={key} className={`border-b last:border-0 ${key === activeKey ? "bg-blue-50" : ""}`}>
                  <td className="px-2 py-1 whitespace-nowrap"><CameraName camera={v.camera} /></td>
                  <td className="px-2 py-1 whitespace-nowrap">view {v.frame}</td>
                  <td className={`px-2 py-1 ${tone}`}>
                    {statusText(v, record, save, isSkipped)}
                    {save && save.answer.status === VIEW_CLEARED && <span className="text-muted-foreground"> (clicks removed)</span>}
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap text-right space-x-1">
                    {canClick(v) && !isSkipped && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={disabled}
                        onClick={() => onClick(v, record)}>
                        {record ? "Re-click" : "Click"}
                      </Button>
                    )}
                    {record && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={disabled}
                        onClick={() => onClearClicks(v)}>
                        Remove clicks
                      </Button>
                    )}
                    {v.status === "needs_clicks" && !record && (isSkipped ? (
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
