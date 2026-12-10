"use client";

import React from "react";
import { AlertTriangle } from "lucide-react";
import type { FiguresUnwritten } from "@/lib/figuresUnwritten";

/**
 * One amber line per proof figure a completed calibration could not write, each with the
 * backend's reason; nothing when every figure was written. The calibration is saved either way,
 * so this is a notice, not a failure.
 */
export function FiguresUnwrittenLines({ unwritten }: { unwritten: FiguresUnwritten }) {
  const names = Object.keys(unwritten).sort();
  if (names.length === 0) return null;
  return (
    <div role="status" className="text-sm text-amber-800 space-y-0.5">
      {names.map((name) => (
        <p key={name} className="flex items-start gap-1">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>Calibration saved; figures not written: {name}: {unwritten[name]}</span>
        </p>
      ))}
    </div>
  );
}
