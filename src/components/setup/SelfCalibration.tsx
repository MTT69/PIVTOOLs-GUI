"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { NumberField } from "@/components/shared/NumberField";
import { FiguresUnwrittenLines } from "@/components/setup/calibration/FiguresUnwrittenLines";
import { INTERPOLATOR_LABEL } from "@/components/setup/InterpolatorSelect";
import { INTERPOLATORS, type Interpolator } from "@/hooks/calibration/shared";
import { useWaitingSheets } from "@/hooks/useWaitingSheets";
import { useRunFacts } from "@/contexts/RunFactsContext";
import { useSelfCalibrationJob } from "@/contexts/SelfCalibrationContext";
import { errorMessage, fetchJson } from "@/lib/api";
import type { NumberFieldRule } from "@/lib/numberField";
import type { RunFacts, Sheet } from "@/lib/runFacts";
import { pairKey, runStageText, sheetDegrees, sheetFound, sheetMm, sheetStateText } from "@/lib/selfCalibration";

const IMAGE_COUNT = { kind: "integer", min: 1 } as const satisfies NumberFieldRule;
/** Window sides offered, px. */
const WINDOW_SIZES = [32, 64, 128];

/** The saved stereo model the sheets are found with, or why there is none. */
type StereoModel =
  | { kind: "loading" }
  | { kind: "none"; reason: string }
  | { kind: "ready"; pair: [number, number]; name: string };

async function readStereoModel(sourcePathIdx: number): Promise<StereoModel> {
  const { settings } = await fetchJson(`/backend/calibration/settings?source_path_idx=${sourcePathIdx}`);
  const pair = settings.rig.camera_pair as [number, number];
  if (settings.board === null) return { kind: "none", reason: "No stereo model yet. Make one on Calibration, Stereo." };
  const model = await fetchJson(
    `/backend/calibration/model?method=stereo&camera_pair=${pair.join(",")}&source_path_idx=${sourcePathIdx}`);
  if (typeof model.error === "string") return { kind: "none", reason: `The saved stereo model cannot be used: ${model.error}` };
  if (!model.exists) return { kind: "none", reason: "No stereo model yet. Make one on Calibration, Stereo." };
  return { kind: "ready", pair, name: model.model_type === "pinhole" ? "Pinhole" : "Polynomial" };
}

interface SelfCalibrationProps {
  config: { calibration: { calibration_sources: string[]; source_idx: number } };
}

/** Finds the light sheet of each ticked run from its particle images, and lists every run's sheet. */
export default function SelfCalibration({ config }: SelfCalibrationProps) {
  const { runs, error: factsError, saveSheets } = useRunFacts();
  const { job, running, error: jobError, start } = useSelfCalibrationJob();
  const sources = config.calibration.calibration_sources;

  const [sourceIdx, setSourceIdx] = useState(config.calibration.source_idx);
  const [model, setModel] = useState<StereoModel>({ kind: "loading" });
  useEffect(() => {
    if (sources[sourceIdx] === undefined) {
      setModel({ kind: "none", reason: "No calibration images are set. Set them on Calibration." });
      return;
    }
    let stale = false;
    setModel({ kind: "loading" });
    readStereoModel(sourceIdx).then(
      (read) => { if (!stale) setModel(read); },
      (e) => { if (!stale) setModel({ kind: "none", reason: errorMessage(e) }); },
    );
    return () => { stale = true; };
  }, [sources, sourceIdx]);

  const [images, setImages] = useState<number | null>(null);
  const [windowSize, setWindowSize] = useState<number | null>(null);
  const [interpolator, setInterpolator] = useState<Interpolator | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    fetchJson<{ n_images: number; window_size: number; interpolator: Interpolator }>("/backend/self_calibration/defaults").then(
      (d) => { setImages(d.n_images); setWindowSize(d.window_size); setInterpolator(d.interpolator); },
      (e) => setSaveError(errorMessage(e)),
    );
  }, []);

  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [pictured, setPictured] = useState<number | null>(null);
  const readable = runs.filter((run) => run.error === null);
  const chosen = readable.filter((run) => ticked.has(run.index)).map((run) => run.index);
  const allTicked = readable.length > 0 && chosen.length === readable.length;
  const toggle = (index: number) => setTicked((held) => {
    const next = new Set(held);
    if (!next.delete(index)) next.add(index);
    return next;
  });

  const pair = model.kind === "ready" ? model.pair : null;
  const { waits, error: sheetsError } = useWaitingSheets(sourceIdx, pair, runs);
  const sheetOf = (run: RunFacts): Sheet | null => (pair === null ? null : run.sheets[pairKey(pair)] ?? null);
  const find = (indices: number[]) => {
    if (pair === null || images === null || windowSize === null || interpolator === null) return;
    void start({ source_path_idx: sourceIdx, camera_pair: pair, runs: indices, n_images: images, window_size: windowSize, interpolator });
  };
  const decide = useCallback(async (indices: number[], action: "accept" | "at_board" | "copy", from?: number) => {
    if (pair === null) return;
    try {
      await saveSheets({ source_path_idx: sourceIdx, camera_pair: pair, runs: indices, action, ...(from === undefined ? {} : { from }) });
      setSaveError(null);
    } catch (e) {
      setSaveError(errorMessage(e));
    }
  }, [pair, saveSheets, sourceIdx]);

  const busy = running || pair === null;
  const problem = saveError ?? jobError ?? sheetsError ?? factsError;
  const copyable = readable.filter((run) => sheetFound(sheetOf(run)) && !ticked.has(run.index));
  const picturedRun = runs.find((run) => run.index === pictured) ?? null;
  const picturedSheet = picturedRun === null ? null : sheetOf(picturedRun);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Self-calibration</CardTitle>
        <CardDescription>
          Where each run&apos;s light sheet is, found from its particle images. The camera model is not changed.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid md:grid-cols-4 gap-4">
          <div>
            <Label htmlFor="self-cal-source" className="text-sm font-medium">Stereo model</Label>
            {sources.length > 1 && (
              <Select value={String(sourceIdx)} onValueChange={(v) => setSourceIdx(Number(v))} disabled={running}>
                <SelectTrigger id="self-cal-source"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {sources.map((path, i) => <SelectItem key={i} value={String(i)}>{path}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            <p className={`text-sm mt-1 ${model.kind === "none" ? "text-amber-700" : ""}`}>
              {model.kind === "loading" ? "Loading…"
                : model.kind === "none" ? model.reason
                  : `${model.name}, cameras ${model.pair[0]} and ${model.pair[1]}`}
            </p>
          </div>
          <div>
            <Label htmlFor="self-cal-images" className="text-sm font-medium">Images from each run</Label>
            <NumberField id="self-cal-images" value={images} rule={IMAGE_COUNT} disabled={images === null}
              onCommit={(v) => { setImages(v); return true; }} />
          </div>
          <div>
            <Label htmlFor="self-cal-window" className="text-sm font-medium">Window (px)</Label>
            <Select value={windowSize === null ? undefined : String(windowSize)} onValueChange={(v) => setWindowSize(Number(v))}>
              <SelectTrigger id="self-cal-window"><SelectValue placeholder="Loading" /></SelectTrigger>
              <SelectContent>
                {WINDOW_SIZES.map((side) => <SelectItem key={side} value={String(side)}>{side} × {side}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="self-cal-interpolator" className="text-sm font-medium">Interpolation</Label>
            <Select value={interpolator ?? undefined} onValueChange={(v) => setInterpolator(v as Interpolator)}>
              <SelectTrigger id="self-cal-interpolator"><SelectValue placeholder="Loading" /></SelectTrigger>
              <SelectContent>
                {INTERPOLATORS.map((k) => <SelectItem key={k} value={k}>{INTERPOLATOR_LABEL[k]}</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground mt-1">How the images are read between pixels. Cubic makes tilts about 5 % too large on small fields.</p>
          </div>
        </div>

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8">
                <input type="checkbox" aria-label="Tick every run" checked={allTicked}
                  onChange={() => setTicked(allTicked ? new Set() : new Set(readable.map((run) => run.index)))} />
              </TableHead>
              <TableHead>Run</TableHead>
              <TableHead className="text-right">Distance (mm)</TableHead>
              <TableHead className="text-right">Tilt about X (°)</TableHead>
              <TableHead className="text-right">Tilt about Y (°)</TableHead>
              <TableHead>Light sheet</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.map((run) => {
              const sheet = sheetOf(run);
              const jobRun = job?.runs.find((r) => r.index === run.index) ?? null;
              const stage = running && jobRun !== null ? runStageText(jobRun) : null;
              const failed = run.error ?? jobRun?.error ?? null;
              // A run the job has finished can be decided while the others go on.
              const held = pair === null || stage !== null;
              const waitsFor = waits.get(run.index);
              return (
                <TableRow key={run.index}>
                  <TableCell>
                    <input type="checkbox" aria-label={`Tick ${run.label}`} disabled={run.error !== null}
                      checked={ticked.has(run.index) && run.error === null} onChange={() => toggle(run.index)} />
                  </TableCell>
                  <TableCell title={run.source}>{run.label}</TableCell>
                  <TableCell className="text-right tabular-nums">{!sheetFound(sheet) ? "" : sheetMm(sheet.z_mm)}</TableCell>
                  <TableCell className="text-right tabular-nums">{!sheetFound(sheet) ? "" : sheetDegrees(sheet.tilt_x_rad)}</TableCell>
                  <TableCell className="text-right tabular-nums">{!sheetFound(sheet) ? "" : sheetDegrees(sheet.tilt_y_rad)}</TableCell>
                  <TableCell>
                    {stage !== null ? (
                      <span className="flex items-center gap-1 text-muted-foreground">
                        {jobRun?.state === "running" && <Loader2 className="h-3 w-3 animate-spin" />}{stage}
                      </span>
                    ) : (
                      <span className={waitsFor !== undefined ? "text-amber-700" : ""}>{sheetStateText(sheet)}</span>
                    )}
                    {stage === null && waitsFor !== undefined && (
                      <span className="block text-xs text-amber-700">Waits: {waitsFor}</span>
                    )}
                    {stage === null && jobRun?.windowsTotal != null && (
                      <span className="block text-xs text-muted-foreground">
                        {jobRun.windowsMeasured} of {jobRun.windowsTotal} windows measured
                      </span>
                    )}
                    {stage === null && jobRun?.lost != null && (
                      <span role="alert" className="block text-xs text-amber-700 whitespace-pre-wrap break-words">No sheet found: {jobRun.lost}.</span>
                    )}
                    {stage === null && failed !== null && (
                      <span role="alert" className="block text-xs text-red-700 whitespace-pre-wrap break-words">{failed}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right space-x-2 whitespace-nowrap">
                    {waitsFor !== undefined && (
                      <>
                        {sheetFound(sheet) && (
                          <Button size="sm" variant="outline" disabled={held} onClick={() => void decide([run.index], "accept")}>Use anyway</Button>
                        )}
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => find([run.index])}>Retry</Button>
                      </>
                    )}
                    {sheet !== null && sheet.rms_px !== null && sheet.copied_from === null && (
                      <Button size="sm" variant="outline" aria-pressed={pictured === run.index}
                        onClick={() => setPictured(pictured === run.index ? null : run.index)}>
                        {pictured === run.index ? "Hide picture" : "Picture"}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>

        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy || chosen.length === 0 || images === null || windowSize === null || interpolator === null} onClick={() => find(chosen)}>
            {running ? "Finding the sheet…" : `Find the sheet in ${chosen.length} ${chosen.length === 1 ? "run" : "runs"}`}
          </Button>
          <Button variant="outline" disabled={busy || chosen.length === 0} onClick={() => void decide(chosen, "at_board")}>
            Sheet is at the board
          </Button>
          {/* No value: picking a run copies its sheet at once, so nothing stays selected. */}
          <Select value="" disabled={busy || chosen.length === 0 || copyable.length === 0}
            onValueChange={(v) => void decide(chosen, "copy", Number(v))}>
            <SelectTrigger className="w-56" aria-label="Copy the sheet from a run"><SelectValue placeholder="Copy the sheet from…" /></SelectTrigger>
            <SelectContent>
              {copyable.map((run) => <SelectItem key={run.index} value={String(run.index)}>{run.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {problem !== null && (
          <p role="alert" className="text-sm text-red-700 flex items-start gap-1 whitespace-pre-wrap">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />{problem}
          </p>
        )}
        {job?.notes.map((note) => <p key={note} className="text-sm text-amber-700">{note}</p>)}
        {job?.runs.map((run) => <FiguresUnwrittenLines key={run.index} unwritten={run.figuresUnwritten} />)}

        {pair !== null && picturedRun !== null && picturedSheet !== null && (
          <figure>
            <figcaption className="text-sm font-medium mb-2">{picturedRun.label}, before and after</figcaption>
            {/* The sheet is part of the address, so a retry shows its own picture. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={`Both cameras' particles in ${picturedRun.label} before and after self-calibration`} className="max-w-full border rounded"
              src={`/backend/self_calibration/picture?run=${picturedRun.index}&camera_pair=${pair.join(",")}&source_path_idx=${sourceIdx}&z=${picturedSheet.z_mm}`} />
          </figure>
        )}
      </CardContent>
    </Card>
  );
}
