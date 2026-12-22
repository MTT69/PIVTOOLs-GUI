"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { formatDuration } from "@/lib/applyJob";
import { type JobStatus, isDetecting, modelStepText, viewCount } from "@/lib/detectJob";
import { useTimeLeft } from "@/hooks/useTimeLeft";

/**
 * Under a Calibrate button while its model is built: the step it is at and the time since it
 * started. Only detecting the board counts something, so only that step shows a bar and a time
 * left; how long a fit takes is not known. Nothing when no model is being built.
 */
export const ModelBuildProgress: React.FC<{ job: JobStatus | null }> = ({ job }) => (
  job === null ? null : <RunningBuild job={job} />
);

const RunningBuild: React.FC<{ job: JobStatus }> = ({ job }) => {
  const count = isDetecting(job) ? viewCount(job) : null;
  const timeLeft = useTimeLeft(count ? job.remainingS : null);
  return (
    <div className="max-w-xl p-3 border rounded bg-blue-50 space-y-2">
      <div className="flex items-center gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
        <span role="status" className="font-medium">{modelStepText(job)}</span>
        <span className="ml-auto text-muted-foreground">
          {[timeLeft, job.elapsedS === null ? null : `${formatDuration(job.elapsedS)} elapsed`].filter(Boolean).join(" · ")}
        </span>
      </div>
      {count && <Progress value={count.percent} />}
    </div>
  );
};
