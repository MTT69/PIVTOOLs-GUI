"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ApplyJobsStatus } from "@/components/setup/ApplyJobsStatus";
import { InterpolatorSelect } from "@/components/setup/InterpolatorSelect";
import { useCalibrationJobs, type CalibrationJobFamily } from "@/contexts/CalibrationJobContext";
import { useRunFacts } from "@/contexts/RunFactsContext";
import type { Interpolator } from "@/hooks/calibration/shared";
import { errorMessage, fetchJson, postJson, saveErrorText } from "@/lib/api";
import { isApplyJobActive } from "@/lib/applyJob";
import { METHOD_LABEL, methodInUse, methodsFor, type CalibrationMethod, type VectorType } from "@/lib/convert";
import { everydayTime } from "@/lib/runFacts";
import { pairKey, sheetStateText } from "@/lib/selfCalibration";

/** What a stereo conversion takes from the calibration's settings file. */
interface StereoRig {
  pair: [number, number];
  interpolator: Interpolator;
}

interface ConvertCardProps {
  config: {
    paths: { base_paths: string[]; active_paths: number[] | null };
    calibration: { active: string | null; calibration_sources: string[]; source_idx: number };
  };
  updateConfig: (path: string[], value: unknown) => void;
  /** The vectors this tab makes. */
  type: VectorType;
}

/** Converts the ticked runs' vectors from pixels to m/s with a saved calibration. */
export default function ConvertCard({ config, updateConfig, type }: ConvertCardProps) {
  const { runs, error: factsError } = useRunFacts();
  const { jobsFor, startApply, cancelApply } = useCalibrationJobs();
  const sources = config.calibration.calibration_sources;
  const method = methodInUse(config.calibration.active, type);

  const [sourceIdx, setSourceIdx] = useState(config.calibration.source_idx);
  const [saveError, setSaveError] = useState<string | null>(null);
  const chooseMethod = async (next: CalibrationMethod) => {
    try {
      await postJson("/backend/update_config", { calibration: { active: next } });
      updateConfig(["calibration"], { active: next });
      setSaveError(null);
    } catch (e) {
      setSaveError(`Calibration not changed: ${saveErrorText(e)}`);
    }
  };

  // ---------- Stereo: the pair, the kernel, and which runs wait for their light sheet ----------
  const [rig, setRig] = useState<StereoRig | null>(null);
  const [waits, setWaits] = useState<ReadonlyMap<number, string>>(new Map());
  const [rigError, setRigError] = useState<string | null>(null);
  const isStereo = method === "stereo";
  const hasSource = sources[sourceIdx] !== undefined;
  useEffect(() => {
    setRig(null);
    setRigError(null);
    if (!isStereo || !hasSource) return;
    let stale = false;
    fetchJson(`/backend/calibration/settings?source_path_idx=${sourceIdx}`).then(
      ({ settings }) => { if (!stale) setRig({ pair: settings.rig.camera_pair, interpolator: settings.rig.interpolator }); },
      (e) => { if (!stale) setRigError(errorMessage(e)); },
    );
    return () => { stale = true; };
  }, [isStereo, hasSource, sourceIdx]);

  // Asked again whenever a sheet changes, since the answer is about the sheets.
  const sheetsKey = JSON.stringify(runs.map((run) => run.sheets));
  useEffect(() => {
    setWaits(new Map());
    if (rig === null) return;
    let stale = false;
    fetchJson(`/backend/runs/facts/sheets?source_path_idx=${sourceIdx}&camera_pair=${rig.pair.join(",")}`).then(
      (reply: { success: boolean; error?: string; runs?: { index: number; waits: string | null }[] }) => {
        if (stale) return;
        setRigError(reply.success ? null : reply.error ?? "The light sheets could not be checked");
        setWaits(new Map((reply.runs ?? []).flatMap((run) => (run.waits === null ? [] : [[run.index, run.waits] as const]))));
      },
      (e) => { if (!stale) setRigError(errorMessage(e)); },
    );
    return () => { stale = true; };
  }, [rig, sourceIdx, sheetsKey]);

  const saveInterpolator = async (interpolator: Interpolator) => {
    if (rig === null) return;
    try {
      await postJson("/backend/calibration/settings", { source_path_idx: sourceIdx, settings: { rig: { interpolator } } });
      setRig({ ...rig, interpolator });
      setSaveError(null);
    } catch (e) {
      setSaveError(`Interpolation not changed: ${saveErrorText(e)}`);
    }
  };

  // ---------- Runs ----------
  // Starts on the runs the PIV itself is set to process.
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(() => {
    const active = config.paths.active_paths;
    return new Set(active === null ? [] : config.paths.base_paths.map((_, i) => i).filter((i) => !active.includes(i)));
  });
  const readable = runs.filter((run) => run.error === null);
  const chosen = readable.filter((run) => !unticked.has(run.index)).map((run) => run.index);
  const allTicked = readable.length > 0 && chosen.length === readable.length;
  const toggle = (index: number) => setUnticked((held) => {
    const next = new Set(held);
    if (!next.delete(index)) next.add(index);
    return next;
  });

  // ---------- Conversions ----------
  const family = useMemo((): CalibrationJobFamily | null => (
    method === null || (isStereo && rig === null) ? null : {
      method, vectorType: type, sourcePathIdx: sourceIdx, calibrationSource: sources[sourceIdx] ?? "",
      cameras: rig?.pair ?? [],
    }
  ), [method, isStereo, rig, type, sourceIdx, sources]);
  const jobs = family === null ? [] : jobsFor(family);
  // Two jobs may not write the same run's folder; the backend refuses it, so the button waits.
  const busy = jobs.some((job) => job.pathsMatch && isApplyJobActive(job.status) && job.datasets.some((d) => chosen.includes(d)));
  const convert = () => {
    if (family === null) return;
    void startApply({ ...family, datasets: chosen }, {
      method, source_path_idx: sourceIdx, type_name: type, active_paths: chosen,
      ...(rig === null ? {} : { camera_pair: rig.pair, interpolator: rig.interpolator }),
    });
  };

  const problem = saveError ?? rigError ?? factsError;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Convert to m/s</CardTitle>
        <CardDescription>
          Converts {type} vectors that are already processed. Each run uses its own time between images
          {isStereo ? " and light sheet" : ""}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <Label htmlFor={`convert-method-${type}`} className="text-sm font-medium">Calibration</Label>
            {/* An empty value shows the placeholder: none is active, or the active one is not for these vectors. */}
            <Select value={method ?? ""} onValueChange={(v) => void chooseMethod(v as CalibrationMethod)}>
              <SelectTrigger id={`convert-method-${type}`} className="w-44"><SelectValue placeholder="Choose…" /></SelectTrigger>
              <SelectContent>
                {methodsFor(type).map((m) => <SelectItem key={m} value={m}>{METHOD_LABEL[m]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {sources.length > 1 && (
            <div>
              <Label htmlFor={`convert-source-${type}`} className="text-sm font-medium">Made from</Label>
              <Select value={String(sourceIdx)} onValueChange={(v) => setSourceIdx(Number(v))}>
                <SelectTrigger id={`convert-source-${type}`} className="w-96"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {sources.map((path, i) => <SelectItem key={i} value={String(i)}>{path}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {isStereo && rig !== null && (
            <>
              <p className="text-sm pb-2">Cameras {rig.pair[0]} and {rig.pair[1]}</p>
              <InterpolatorSelect title="How each camera's vectors are read between windows" value={rig.interpolator} onValueChange={(v) => void saveInterpolator(v)} disabled={busy} />
            </>
          )}
        </div>

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <input type="checkbox" aria-label="Convert every run" checked={allTicked}
                  onChange={() => setUnticked(allTicked ? new Set(readable.map((run) => run.index)) : new Set())} />
              </TableHead>
              <TableHead>Run</TableHead>
              <TableHead>Time between images</TableHead>
              {isStereo && <TableHead>Light sheet</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.map((run) => {
              const waitsFor = waits.get(run.index);
              const sheet = rig === null ? null : run.sheets[pairKey(rig.pair)] ?? null;
              return (
                <TableRow key={run.index}>
                  <TableCell>
                    <input type="checkbox" aria-label={`Convert ${run.label}`} disabled={run.error !== null}
                      checked={run.error === null && !unticked.has(run.index)} onChange={() => toggle(run.index)} />
                  </TableCell>
                  <TableCell title={run.source}>
                    {run.label}
                    {run.error !== null && <span role="alert" className="block text-xs text-red-700 whitespace-pre-wrap">{run.error}</span>}
                  </TableCell>
                  <TableCell className={run.dt_s === null ? "text-amber-700" : ""}>
                    {run.dt_s === null ? (run.error === null ? "Not set. Type it on Setup." : "") : everydayTime(run.dt_s)}
                  </TableCell>
                  {isStereo && (
                    <TableCell>
                      {run.error === null && (sheet === null ? "On the board" : sheetStateText(sheet))}
                      {waitsFor !== undefined && <span className="block text-xs text-amber-700">Waits: {waitsFor}</span>}
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>

        <Button onClick={convert} disabled={family === null || !hasSource || busy || chosen.length === 0}>
          Convert {chosen.length} {chosen.length === 1 ? "run" : "runs"}
        </Button>

        {problem !== null && (
          <p role="alert" className="text-sm text-red-700 flex items-start gap-1 whitespace-pre-wrap">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />{problem}
          </p>
        )}
        <ApplyJobsStatus jobs={jobs} basePaths={config.paths.base_paths} title="Conversion" onCancel={(job) => void cancelApply(job)} />
      </CardContent>
    </Card>
  );
}
