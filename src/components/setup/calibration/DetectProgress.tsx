"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { type JobStatus, detectProgressText } from "@/lib/detectJob";

/**
 * Beside a Detect button while its job runs: a spinner and how many views are detected so far
 * ("Detecting 3 of 14"). Nothing when no detection runs.
 */
export const DetectProgress: React.FC<{ job: JobStatus | null }> = ({ job }) => {
  const text = detectProgressText(job);
  if (text == null) return null;
  return (
    <span role="status" className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Loader2 className="h-3 w-3 animate-spin" />
      {text}
    </span>
  );
};
