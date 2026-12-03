"use client";

import React from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

/** A backend clause ("the stored clicks were not used, because …") as a sentence. */
function asSentence(clause: string): string {
  const text = clause.charAt(0).toUpperCase() + clause.slice(1);
  return text.endsWith(".") ? text : `${text}.`;
}

/**
 * Why the last detection did not use the stored clicks (`clicks_ignored`, the backend's own
 * sentence): the model folder's inputs.mat was made by an older PIVTOOLs or is damaged. Shows
 * nothing when the clicks were used.
 */
export function ClicksIgnoredNote({ sentence }: { sentence: string | null }) {
  if (sentence === null) return null;
  return (
    <p role="status" className="text-sm text-amber-800 flex items-start gap-1">
      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
      <span>{asSentence(sentence)}</span>
    </p>
  );
}

/**
 * Why the saved detections cannot be used (made with another board or detector, or re-detected
 * elsewhere since), with the button that detects again. Shows nothing when they can be used.
 */
export function RedetectNotice({ reason, detecting, onDetect }: {
  reason: string | null;
  detecting: boolean;
  onDetect: () => void;
}) {
  if (reason === null) return null;
  return (
    <div role="alert" className="text-sm text-amber-800 bg-amber-50 border border-amber-300 rounded p-2 flex items-center gap-2 flex-wrap">
      <AlertTriangle className="h-4 w-4" />
      <span className="flex-1">{reason}</span>
      <Button size="sm" variant="outline" disabled={detecting} onClick={onDetect}>Detect again</Button>
    </div>
  );
}
