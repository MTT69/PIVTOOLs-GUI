"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { type JobStatus, detectProgressText, viewCount } from "@/lib/detectJob";
import { useTimeLeft } from "@/hooks/useTimeLeft";

/**
 * Under a Detect button while its job runs: how many views are detected so far ("Detecting 12 of
 * 60"), about how long is left, and the bar of that count. Nothing when no detection runs.
 */
export const DetectProgress: React.FC<{ job: JobStatus | null }> = ({ job }) => (
  job === null ? null : <RunningDetect job={job} />
);

const RunningDetect: React.FC<{ job: JobStatus }> = ({ job }) => {
  const timeLeft = useTimeLeft(job.remainingS);
  const count = viewCount(job);
  return (
    <div className="max-w-xl space-y-1">
      <div className="flex items-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
        <span role="status">{detectProgressText(job)}</span>
        {timeLeft && <span className="ml-auto text-muted-foreground">{timeLeft}</span>}
      </div>
      {count && <Progress value={count.percent} />}
    </div>
  );
};
