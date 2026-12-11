"use client";

import React from "react";

/**
 * One amber line naming the views a joint solve did not use ([camera, 1-based frame]); nothing
 * when every view was used. A view that detected but was never labelled is listed too.
 */
export const ExcludedViewsLine: React.FC<{ views?: [number, number][] }> = ({ views }) => {
  if (!views || views.length === 0) return null;
  return (
    <div className="mt-1 text-sm text-amber-700">
      Excluded from the solve: {views.map(([c, f]) => `Cam ${c} frame ${f}`).join(", ")} (no
      detection, skipped, or not labelled)
    </div>
  );
};
