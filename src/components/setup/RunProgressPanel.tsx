"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import type { PivJobState } from "@/contexts/PivJobContext";
import { useTimeLeft } from "@/hooks/useTimeLeft";
import { formatDuration } from "@/lib/applyJob";
import { type ProgressView, endedCount, placeText, progressView } from "@/lib/runProgress";
import { type TestRun, spanText } from "@/lib/testRun";

/** Says whether what is beside it belongs to a test or to the full run. */
export const RunKindBadge: React.FC<{ test: TestRun | null }> = ({ test }) => (
  test === null
    ? <Badge className="bg-soton-blue text-white hover:bg-soton-blue whitespace-nowrap">Full run</Badge>
    : (
      <Badge className="bg-amber-100 text-amber-900 border-amber-400 hover:bg-amber-100 whitespace-nowrap">
        Test of the {test.end} images, {spanText(test.pairs)}
      </Badge>
    )
);

interface RunProgressPanelProps {
  job: PivJobState;
  /** The first line of a failed run's error, or null when there is none. */
  failure: string | null;
}

/** How far the run has got while it runs, then how it ended. */
export const RunProgressPanel: React.FC<RunProgressPanelProps> = ({ job, failure }) => {
  const { progress, jobState } = job;
  if (job.isPolling || job.isLoading) {
    const view = progressView(progress);
    return (
      <div className="p-3 border rounded bg-blue-50 space-y-2">
        <div className="flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          <RunKindBadge test={job.test} />
          <span role="status" className="font-medium">
            {job.isCancelling ? "Cancelling, waiting for the run's processes to stop" : view.text}
          </span>
          {/* Its own component per step, so that a new step's time left does not start from the last one's. */}
          {!job.isCancelling && <StepTime key={`${progress?.phase} ${progress?.pass}`} view={view} />}
        </div>
        {view.percent !== null && <Progress value={view.percent} />}
        {placeText(progress, job.cameras.length) && (
          <p className="text-xs text-gray-600">{placeText(progress, job.cameras.length)}</p>
        )}
        <PollError job={job} />
      </div>
    );
  }
  if (jobState === null) return <p className="text-sm text-center font-medium text-gray-500">Ready to run</p>;

  const count = endedCount(progress);
  const outcome = jobState === "completed" ? "Completed"
    : jobState === "cancelled" ? "Cancelled"
    : `Failed: ${failure ?? "the run reported no error line; see the log"}`;
  return (
    <div className="p-3 border rounded bg-gray-50 space-y-2">
      <div className="flex items-start gap-2 text-sm">
        <RunKindBadge test={job.test} />
        <span role="status" className={`font-medium break-words min-w-0 ${jobState === "failed" ? "text-red-600" : ""}`}>{outcome}</span>
        {count && <span className="ml-auto text-muted-foreground whitespace-nowrap">{count}</span>}
      </div>
      <PollError job={job} />
    </div>
  );
};

/** What the last poll could not read, so that what is shown beside it may be out of date. */
const PollError: React.FC<{ job: PivJobState }> = ({ job }) => (
  job.pollError === null ? null : <p className="text-xs text-amber-700 whitespace-pre-wrap">{job.pollError}</p>
);

/** The step's time left, or how long it has taken when its end cannot be told. */
const StepTime: React.FC<{ view: ProgressView }> = ({ view }) => {
  const timeLeft = useTimeLeft(view.remainingS);
  const text = timeLeft ?? (view.elapsedS === null ? null : `${formatDuration(view.elapsedS)} elapsed`);
  return text === null ? null : <span className="ml-auto text-muted-foreground whitespace-nowrap">{text}</span>;
};
