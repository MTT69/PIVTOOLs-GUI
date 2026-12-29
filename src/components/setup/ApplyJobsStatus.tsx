import React from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { ApplyJobWarnings, CalibrationJobProgress } from "@/components/setup/CalibrationJobProgress";
import { CalibrationFamilyJob } from "@/contexts/CalibrationJobContext";
import { formatDtUsed } from "@/lib/applyJob";

const basename = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/**
 * Human list of a job's targets, named by the base paths it was launched on: "all N datasets"
 * when it covers every configured one and those are still the configured folders. Runs left
 * waiting are not among them: the job converted nothing for those.
 */
function targetsText(basePaths: string[], job: CalibrationFamilyJob): string {
  const waiting = new Set((job.status.waiting ?? []).map(run => run.index));
  const datasets = job.datasets.filter(d => !waiting.has(d));
  if (job.pathsMatch && basePaths.length > 1 && datasets.length === basePaths.length
      && datasets.every((d, i) => d === i)) {
    return `all ${basePaths.length} datasets`;
  }
  return job.launch.datasets.filter(d => !waiting.has(d.index)).map(d => (d.base === null ? `#${d.index}` : `#${d.index} ${basename(d.base)}`)).join(", ");
}

/** Where the finished conversions of a job were written. */
const WrittenTo: React.FC<{ dirs: string[] }> = ({ dirs }) => dirs.length === 0 ? null : (
  <div className="text-xs mt-1">
    Written to:
    <ul className="list-disc pl-5 font-mono break-all">
      {dirs.map(d => <li key={d}>{d}</li>)}
    </ul>
  </div>
);

/** The runs a job left out until their light sheet is decided. */
const NotConverted: React.FC<{ job: CalibrationFamilyJob }> = ({ job }) => (
  <>
    {(job.status.waiting ?? []).map((run) => (
      <div key={run.index} className="text-xs mt-1 text-amber-700">{run.label} was not converted: {run.reason}</div>
    ))}
  </>
);

interface ApplyJobsStatusProps {
  jobs: CalibrationFamilyJob[];
  basePaths: string[];
  /** Heading, e.g. "Conversion". */
  title: string;
  onCancel: (job: CalibrationFamilyJob) => void;
}

/** Progress, cancel and result of each job in the family, named by its target datasets. */
export const ApplyJobsStatus: React.FC<ApplyJobsStatusProps> = ({ jobs, basePaths, title, onCancel }) => (
  <>
    {jobs.map(job => {
      const targets = targetsText(basePaths, job);
      const key = job.key;
      if (job.status.status === "completed") {
        const dtUsed = formatDtUsed(job.status);
        return (
          <div key={key} className="mt-4 p-3 border rounded bg-green-50 text-green-700 text-sm">
            <CheckCircle2 className="h-4 w-4 inline mr-2" />
            {title} completed for {targets}.
            {dtUsed && <div className="text-xs mt-1">{dtUsed}</div>}
            {!!job.status.n_frames_skipped && (
              <div className="text-xs mt-1 text-amber-700">
                {job.status.n_frames_skipped} frame(s) skipped (pass absent)
              </div>
            )}
            <WrittenTo dirs={job.status.out_dirs ?? []} />
            <NotConverted job={job} />
            <ApplyJobWarnings job={job.status} />
          </div>
        );
      }
      if (job.status.status === "failed" && job.status.refused) {
        // Stays until the next apply of these targets: the reason names the camera, the
        // image and the field with both values, so it must not vanish like a toast.
        return (
          <div key={key} role="alert" className="mt-4 p-3 border-2 rounded border-red-400 bg-red-50 text-red-800 text-sm">
            <div className="font-semibold">
              <AlertTriangle className="h-4 w-4 inline mr-2" />
              {title} refused for {targets}. No job started and nothing was written.
            </div>
            <div className="mt-1 whitespace-pre-wrap break-words">{job.status.error}</div>
          </div>
        );
      }
      const failed = job.status.failed ?? [];
      if (job.status.status === "failed" && failed.length > 0) {
        return (
          <div key={key} role="alert" className="mt-4 p-3 border rounded bg-red-50 text-red-700 text-sm">
            <AlertTriangle className="h-4 w-4 inline mr-2" />
            {title}: {failed.length} of {job.status.total_units} failed.{(job.status.out_dirs ?? []).length > 0 && " The others were converted."}
            {failed.map((run) => (
              <div key={run.label} className="text-xs mt-1 whitespace-pre-wrap break-words">{run.label}: {run.reason}</div>
            ))}
            <WrittenTo dirs={job.status.out_dirs ?? []} />
            <NotConverted job={job} />
            <ApplyJobWarnings job={job.status} />
          </div>
        );
      }
      if (job.status.status === "failed") {
        return (
          <div key={key} className="mt-4 p-3 border rounded bg-red-50 text-red-700 text-sm">
            <AlertTriangle className="h-4 w-4 inline mr-2" />
            {title} failed for {targets}: <span className="whitespace-pre-wrap">{job.status.error}</span>
            <ApplyJobWarnings job={job.status} />
          </div>
        );
      }
      return (
        <div key={key}>
          <CalibrationJobProgress job={job.status} title={`${title} (${targets})`}
            onCancel={() => onCancel(job)} cancelling={job.cancelRequested}
            cancelError={job.cancelError} />
          {!job.pathsMatch && (
            <p className="mt-1 text-xs text-amber-700 break-all">
              Started before the folders changed: calibration source {job.launch.calibrationSource || "(none)"},
              results in {job.launch.datasets.map(d => d.base ?? `(no base path ${d.index + 1})`).join(", ")}.
              This entry is hidden once the run ends.
            </p>
          )}
        </div>
      );
    })}
  </>
);
