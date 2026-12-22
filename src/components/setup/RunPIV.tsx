// src/components/RunPIV.tsx

"use client";

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AlertTriangle, XCircle } from "lucide-react";
import { PairStatus, pairStatus as readPairStatus } from '@/lib/pairCount';
import { usePairCount } from '@/contexts/PairCountContext';
import { CONTAINER_FRAME_TYPES } from '@/lib/sourceDiagnosis';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ColormapSelect from "@/components/shared/ColormapSelect";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { usePivJobContext } from '@/contexts/PivJobContext';
import { fetchJson, postJson, errorMessage } from '@/lib/api';
import { runFailureLines } from '@/lib/configRefusal';
import { RefusalLines } from '@/components/shared/RefusalLines';
import { launchedPathLines, launchedPathsMatch } from '@/lib/jobPaths';
import type { CodeChange } from '@/lib/pivJob';
import { folderName, previewCaption } from '@/lib/pivPreview';
import { type TestEnd, spanText, testFolder, testPairs } from '@/lib/testRun';
import { RunKindBadge, RunProgressPanel } from './RunProgressPanel';
import { TestResultViewer } from './TestResultViewer';

/** The fields a run's vectors are drawn by, all of them saved unless the save mode is minimal. */
const PREVIEW_VARS = ['ux', 'uy', 'nan_mask', 'peak_mag'];

interface RunPIVProps {
  config?: any;
  title?: string;
  mode?: "instantaneous" | "ensemble";
}

const RunPIV: React.FC<RunPIVProps> = ({
  config,
  title = "Run PIV",
  mode = "instantaneous"
}) => {
  // Get job state from context
  const {
    instantaneousJob,
    ensembleJob,
    startJob,
    cancelJob,
    resetJob,
    updateSettings,
    instantaneousSettings,
    ensembleSettings,
  } = usePivJobContext();

  // Select the appropriate job and settings based on mode
  const job = mode === 'ensemble' ? ensembleJob : instantaneousJob;
  const settings = mode === 'ensemble' ? ensembleSettings : instantaneousSettings;
  const { isLoading, isPolling, isCancelling, statusImage, logs, jobState, jobError, startError, cancelError, cancelWarning, failedUnits, launchedPaths, test } = job;
  // A running job is named by the folders it was launched on, which Setup may since have changed.
  const running = isPolling || isLoading;
  const pathsMoved = running && !launchedPathsMatch(launchedPaths, config.paths);
  /** The source text dataset `idx` had when the job was launched. */
  const launchedSource = (idx: number) => launchedPaths.find(d => d.index === idx)?.source ?? null;
  // Only an instantaneous run has a live preview. An ensemble run rewrites its
  // result after every pass, but the result folder is refused for viewing until
  // the run's manifest says complete.
  const showFrameViewer = mode === 'instantaneous';

  // A failed run's error as lines: one per issue when the run refused config.yaml.
  // The progress panel shows the first; the rest are listed under it.
  const failureLines = jobState === 'failed' && jobError ? runFailureLines(jobError) : null;

  // --- UI State (local to component) ---
  const [varType, setVarType] = useState<string>(settings.varType);
  const [cmap, setCmap] = useState<string>(settings.cmap);
  const [lowerLimit, setLowerLimit] = useState<string>(settings.lowerLimit);
  const [upperLimit, setUpperLimit] = useState<string>(settings.upperLimit);
  const [showStatusImage, setShowStatusImage] = useState(true);
  const [showLogs, setShowLogs] = useState(true);
  const [frameVars, setFrameVars] = useState<string[]>(PREVIEW_VARS);
  const [showOverwriteDialog, setShowOverwriteDialog] = useState(false);
  // The code change the backend asks about before it resumes an ensemble run.
  const [codeChange, setCodeChange] = useState<CodeChange | null>(null);
  const [isCheckingOutput, setIsCheckingOutput] = useState(false);
  // Why a run was not asked for: the output check or the clear failed.
  const [runStartError, setRunStartError] = useState<string | null>(null);
  const [memoryWarning, setMemoryWarning] = useState<string | null>(null);
  // A slow /memory_check reply (it reads one image) must not overwrite a newer one.
  const memoryCheckSeqRef = useRef(0);

  // Ref for log container to enable auto-scroll
  const logContainerRef = useRef<HTMLDivElement>(null);

  // Worker-memory estimate. Lives here, next to the batch-size and memory
  // controls, so the user can act on it. Re-runs on every key that changes
  // the estimate: batch size, memory limit, and anything that changes which
  // image is read for the shape. Warning only — the Run button is not gated.
  const memoryCheckKey = JSON.stringify({
    batchSize: config?.batches?.size,
    memoryLimit: config?.processing?.dask_memory_limit,
    sourcePaths: config?.paths?.source_paths,
    imageFormat: config?.images?.image_format,
    cameraNumbers: config?.paths?.camera_numbers,
    cameraSubfolders: config?.paths?.camera_subfolders,
  });
  useEffect(() => {
    const seq = ++memoryCheckSeqRef.current;
    if (!config?.paths?.source_paths?.length) {
      setMemoryWarning(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const json = await fetchJson('/backend/memory_check');
        if (seq !== memoryCheckSeqRef.current) return;
        setMemoryWarning(json.warning || null);
      } catch (err) {
        if (seq !== memoryCheckSeqRef.current) return;
        console.error('memory_check failed:', errorMessage(err));
        setMemoryWarning(null);
      }
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryCheckKey]);

  // --- Derived State (memoized for performance) ---
  // The backend's pair count, or why there is none. A refused .pivraw run (or a count
  // that breaks the contract) blocks Run: the job start would refuse it anyway.
  const { computed } = usePairCount();
  const pairStatus = useMemo((): PairStatus => readPairStatus(computed), [computed]);
  const sourcePaths = useMemo(() => config.paths.source_paths, [config]);
  const basePaths = useMemo(() => config.paths.base_paths, [config]);
  const activePaths = settings.activePaths;

  // The pairs each test would run, or null while the run has none.
  const testSpan = (end: TestEnd) => (pairStatus.pairs === null || pairStatus.perLoop === null ? null : testPairs(end, {
    pairs: pairStatus.pairs,
    perLoop: pairStatus.perLoop,
    workers: config.processing.dask_workers_per_node,
    batchSize: config.batches.size,
    filterTypes: config.filters.map((f: { type: string }) => f.type),
  }));
  const firstSpan = testSpan('first');
  const lastSpan = testSpan('last');

  // Sync UI state changes to context settings
  const handleUpdateSettings = useCallback((updates: Partial<typeof settings>) => {
    updateSettings(mode, updates);
  }, [mode, updateSettings]);

  // Update context when local UI state changes
  useEffect(() => {
    handleUpdateSettings({ varType, cmap, lowerLimit, upperLimit, showStatusImage });
  }, [varType, cmap, lowerLimit, upperLimit, showStatusImage, handleUpdateSettings]);

  // Toggle a specific path's active state
  const togglePath = useCallback((idx: number) => {
    const newPaths = activePaths.includes(idx)
      ? activePaths.filter((i: number) => i !== idx)
      : [...activePaths, idx].sort((a, b) => a - b);
    handleUpdateSettings({ activePaths: newPaths });
  }, [activePaths, handleUpdateSettings]);

  // Check if output data already exists before starting a run
  const handleRunClick = async () => {
    if (activePaths.length === 0) return;
    setRunStartError(null);

    // Ensemble resume REQUIRES the existing ensemble_result.mat (passes 1..N-1);
    // the overwrite dialog's only affirmative action deletes it, so skip the check.
    // The backend validates the file exists and errors loudly if it doesn't.
    const resumeFromPass = mode === 'ensemble' ? config.ensemble_piv.resume_from_pass : 0;
    if (resumeFromPass > 0) {
      console.log(`[RunPIV] resume_from_pass=${resumeFromPass} — skipping overwrite check, resuming`);
      setCodeChange(await startJob(mode, settings));
      return;
    }

    setIsCheckingOutput(true);
    try {
      const url = `/backend/check_output_exists?active_paths=${activePaths.join(',')}&mode=${mode}`;
      console.log('[RunPIV] Checking for existing output:', url);
      const data = await fetchJson(url);
      console.log('[RunPIV] Check response data:', data);

      if (data.exists) {
        // Data exists - show confirmation dialog
        console.log('[RunPIV] Data exists, showing dialog');
        setShowOverwriteDialog(true);
        setIsCheckingOutput(false);
        return; // Don't run yet - wait for user confirmation
      } else {
        // No existing data - run directly
        console.log('[RunPIV] No existing data, running directly');
        await startJob(mode, settings);
      }
    } catch (error) {
      // Running blind could write into a folder the check would have stopped, so the
      // run does not start; the backend's reason is shown instead.
      console.error("[RunPIV] Error checking for existing output:", errorMessage(error));
      setRunStartError(`Could not check the output folders, so the run was not started: ${errorMessage(error)}`);
    } finally {
      setIsCheckingOutput(false);
    }
  };

  // Handle user confirming the resume although the code version changed
  const handleConfirmCodeChange = async () => {
    setCodeChange(null);
    await startJob(mode, settings, { allowCodeChange: true });
  };

  // A test empties and writes its own folder, so there is no output to ask about.
  const handleTestClick = async (end: TestEnd) => {
    const pairs = testSpan(end);
    if (pairs === null) return;
    setRunStartError(null);
    await startJob(mode, settings, { test: { end, pairs } });
  };

  // Handle user confirming they want to overwrite existing data
  const handleConfirmOverwrite = async () => {
    setShowOverwriteDialog(false);
    setIsCheckingOutput(true);

    try {
      // Clear existing output data for selected paths and cameras
      console.log('[RunPIV] Clearing output for paths:', activePaths, 'cameras:', config?.paths?.camera_numbers);
      const result = await postJson('/backend/clear_output', {
        active_paths: activePaths,
        camera_numbers: config.paths.camera_numbers,
        mode: mode
      });
      console.log('[RunPIV] Clear result:', result);
    } catch (error) {
      // A failed clear leaves the old output in place, and the backend would refuse
      // the run into a populated folder; stop here and say why.
      console.error("[RunPIV] Error clearing output:", errorMessage(error));
      setRunStartError(`Could not clear the existing output, so the run was not started: ${errorMessage(error)}`);
      return;
    } finally {
      setIsCheckingOutput(false);
    }

    // Start the PIV run
    console.log('[RunPIV] Starting PIV run after clear');
    await startJob(mode, settings);
  };

  // --- Effects for UI Sync ---
  // Auto-scroll logs to bottom when they update
  useEffect(() => {
    if (logContainerRef.current && logs) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  // An ended test's vectors stay on show here, so the menu then offers the fields they hold. (While
  // a run writes its folder the backend refuses to read it, and the menu offers every field.)
  const shownTest = !running && jobState !== null ? test : null;
  const testBase = shownTest ? launchedPaths[0].base : null;
  const testCamera = job.cameras[0];
  useEffect(() => {
    setFrameVars(PREVIEW_VARS);
    if (shownTest === null || testBase === null) return;
    let current = true;
    const fetchFrameVars = async () => {
      try {
        const params = new URLSearchParams({
          base_path: testFolder(testBase, shownTest.end),
          camera: String(testCamera),
          frame: String(shownTest.pairs.from),
          is_uncalibrated: '1',
        });
        const json = await fetchJson(`/backend/plot/check_vars?${params.toString()}`);
        const saved = PREVIEW_VARS.filter(v => (json.vars ?? []).includes(v));
        if (!current || saved.length === 0) return;
        setFrameVars(saved);
        // Only update varType if the current one was not saved
        setVarType(prev => (saved.includes(prev) ? prev : saved[0]));
      } catch (error) {
        // A test that was cancelled or failed is not readable this way; the picture says why.
        console.log("Saved fields not readable; offering all:", errorMessage(error));
      }
    };
    void fetchFrameVars();
    return () => {
      current = false;
    };
  }, [shownTest, testBase, testCamera]);

  return (
    <Card>
      <CardHeader><CardTitle>{title}</CardTitle></CardHeader>
      <CardContent className="space-y-6">

        {/* Setup Summary */}
        {config && (() => {
          const images = config.images;
          const paths = config.paths;
          const processing = config.processing;
          const pivConfig = mode === "ensemble" ? config.ensemble_piv : config.instantaneous_piv;
          const masking = config.masking;
          const filters = config.filters;

          const sourceName = folderName(paths.source_paths[0] ?? "");
          const numLoops = images.num_loops;
          const numImages = images.num_images;
          const numPairs = pairStatus.pairs ?? 0;
          const preset = images.pairing_preset;
          const format = images.image_format[0];

          // Window sizes: [[128,128],[64,64],...] → "128→64→32→16"
          const windowSizes = pivConfig.window_size;
          const windowStr = windowSizes.map((ws: number[]) =>
            Array.isArray(ws) ? (ws[0] === ws[1] ? `${ws[0]}` : `${ws[0]}x${ws[1]}`) : ws
          ).join(" > ");
          const overlaps = pivConfig.overlap;
          const overlapStr = overlaps.length > 0
            ? (overlaps.every((o: number) => o === overlaps[0]) ? `${overlaps[0]}%` : overlaps.join("/") + "%")
            : "";
          const numPasses = windowSizes.length;

          const batchSize = config.batches.size;
          const workers = processing.dask_workers_per_node;
          const memLimit = processing.dask_memory_limit;

          // Filter names
          const filterNames = filters.map((f: any) => f.type).join(", ");

          return (
            <div className="p-3 bg-muted/50 rounded-md border text-xs space-y-1">
              <div className="grid grid-cols-[80px_1fr] gap-x-3 gap-y-1">
                <span className="text-muted-foreground font-medium">Source</span>
                <span>{sourceName}{numLoops > 1 ? ` + ${numLoops - 1} more loop${numLoops > 2 ? "s" : ""}` : ""}</span>

                <span className="text-muted-foreground font-medium">Images</span>
                {pairStatus.error !== null ? (
                  <span className="text-red-700">No pairs: the run cannot be paired (see below)</span>
                ) : (
                  <span>
                    {numImages > 0 ? `${numImages} ${CONTAINER_FRAME_TYPES.has(images.image_type) ? "frames" : "files"}` : "not set"}
                    {numLoops > 1 ? ` x ${numLoops} loops = ${numPairs} pairs` : numPairs > 0 ? ` = ${numPairs} pairs` : ""}
                    {preset ? ` (${preset.replace(/_/g, " ")})` : ""}
                  </span>
                )}

                <span className="text-muted-foreground font-medium">Format</span>
                <span className="font-mono">{format}</span>

                {numPasses > 0 && (<>
                  <span className="text-muted-foreground font-medium">PIV</span>
                  <span>
                    {mode === "ensemble" ? "Ensemble" : "Instantaneous"} - {numPasses} pass{numPasses !== 1 ? "es" : ""} - {windowStr} - {overlapStr} overlap
                  </span>
                </>)}

                <span className="text-muted-foreground font-medium">Workers</span>
                <span>{workers} worker{workers !== 1 ? "s" : ""} - {batchSize} pairs/batch - {memLimit} per worker</span>

                {(masking.enabled || filters.length > 0) && (<>
                  <span className="text-muted-foreground font-medium">Pre-proc</span>
                  <span>
                    {masking.enabled ? `Mask (${masking.mode})` : ""}
                    {masking.enabled && filters.length > 0 ? " + " : ""}
                    {filters.length > 0 ? filterNames : ""}
                  </span>
                </>)}
              </div>
            </div>
          );
        })()}

        {pairStatus.error !== null && (
          <Alert variant="destructive">
            <XCircle className="h-4 w-4" />
            <AlertTitle>This run cannot be paired, so PIV cannot start</AlertTitle>
            <AlertDescription className="text-sm whitespace-pre-wrap">{pairStatus.error}</AlertDescription>
          </Alert>
        )}

        {memoryWarning && (
          <Alert className="border-yellow-500 bg-yellow-50">
            <AlertTriangle className="h-4 w-4 text-yellow-600" />
            <AlertTitle className="text-yellow-800">Memory estimate</AlertTitle>
            <AlertDescription className="text-sm text-yellow-700">{memoryWarning}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-3">
          <div>
            <label className="text-sm font-medium block mb-2">Source/Base Path Pairs to Process</label>
            {sourcePaths.length > 0 ? (
              <div className="space-y-2 max-h-48 overflow-y-auto border rounded-lg p-3 bg-gray-50">
                {sourcePaths.map((sourcePath: string, i: number) => (
                  <label key={i} className="flex items-start gap-3 cursor-pointer hover:bg-gray-100 p-2 rounded">
                    <input
                      type="checkbox"
                      checked={activePaths.includes(i)}
                      onChange={() => togglePath(i)}
                      className="mt-1 h-4 w-4 rounded border-gray-300 text-green-600 focus:ring-green-500"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium text-gray-900 truncate">
                        {folderName(sourcePath)}
                      </div>
                      {basePaths[i] && (
                        <div className="text-xs text-gray-500 truncate">
                          → {folderName(basePaths[i])}
                        </div>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 italic">No paths configured</p>
            )}
            <div className="mt-2 flex items-center gap-2 text-xs text-gray-500">
              <span>{activePaths.length} of {sourcePaths.length} path(s) selected</span>
              {sourcePaths.length > 1 && (
                <>
                  <span>•</span>
                  <button
                    type="button"
                    className="text-blue-600 hover:underline"
                    onClick={() => handleUpdateSettings({ activePaths: sourcePaths.map((_: string, i: number) => i) })}
                  >
                    Select All
                  </button>
                  <span>•</span>
                  <button
                    type="button"
                    className="text-blue-600 hover:underline"
                    onClick={() => handleUpdateSettings({ activePaths: [] })}
                  >
                    Clear All
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        {showFrameViewer && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 items-end">
            <div>
              <label className="text-sm font-medium">Variable</label>
              <Select value={varType} onValueChange={setVarType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {frameVars.map(v => <SelectItem key={v} value={v}>{v}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-sm font-medium">Colormap</label>
              <ColormapSelect
                value={cmap}
                onValueChange={setCmap}
              />
            </div>
            <div>
              <label className="text-sm font-medium">Lower Limit</label>
              <Input type="text" inputMode="numeric" value={lowerLimit} onChange={e => setLowerLimit(e.target.value)} placeholder="auto" />
            </div>
            <div>
              <label className="text-sm font-medium">Upper Limit</label>
              <Input type="text" inputMode="numeric" value={upperLimit} onChange={e => setUpperLimit(e.target.value)} placeholder="auto" />
            </div>
          </div>
        )}

        {running && launchedPaths.length > 0 && (
          <div className="text-xs text-gray-600 space-y-0.5">
            <p className="font-medium">Running on:</p>
            {launchedPathLines(launchedPaths).map(line => (
              <p key={line} className="font-mono break-all">{line}</p>
            ))}
            {pathsMoved && (
              <p className="text-amber-700">
                Setup now names other folders than this run&apos;s. Its progress and log are still this run&apos;s, but
                the picture and the failed datasets are read from the folders Setup names now, so they may be wrong.
                This panel clears when the run ends.
              </p>
            )}
          </div>
        )}

        <RunProgressPanel job={job} failure={failureLines?.[0] ?? null} />

        {!isPolling && failureLines && failureLines.length > 1 && (
          <Alert variant="destructive">
            <XCircle className="h-4 w-4" />
            <AlertTitle>Problems in config.yaml</AlertTitle>
            <AlertDescription className="text-sm">
              <RefusalLines lines={failureLines.slice(1)} className="font-mono space-y-1" />
            </AlertDescription>
          </Alert>
        )}

        {failedUnits.length > 0 && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>
              {failedUnits.length === 1 ? "1 dataset failed" : `${failedUnits.length} datasets failed`}
              {isPolling ? "; the others continue" : ""}
            </AlertTitle>
            <AlertDescription className="text-sm whitespace-pre-wrap">
              {failedUnits.map(u => (
                <div key={`${u.pathIdx}-${u.camera}`}>
                  {folderName(launchedSource(u.pathIdx) ?? `path ${u.pathIdx + 1}`)}, camera {u.camera}: {u.error ?? "no error recorded"}
                </div>
              ))}
            </AlertDescription>
          </Alert>
        )}

        {!showFrameViewer && (
          <p className="text-sm text-gray-500">
            Ensemble runs have no live preview. The result is saved after each pass and opens in the Results tab once the whole run is complete.
          </p>
        )}
        {showFrameViewer && (
          <div>
            <Button variant="outline" size="sm" onClick={() => setShowStatusImage(!showStatusImage)}>
              {showStatusImage ? "Hide" : "Show"} Status Image
            </Button>
            {showStatusImage && (
              <div className="mt-2 border rounded-lg p-2 bg-gray-50 space-y-2">
                {(running || jobState !== null) && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <RunKindBadge test={test} />
                    {!shownTest && statusImage.source && <span>{previewCaption(statusImage.source, launchedPaths)}</span>}
                  </div>
                )}
                {shownTest ? (
                  <TestResultViewer
                    key={job.jobId}
                    test={shownTest}
                    launchedPaths={launchedPaths}
                    cameras={job.cameras}
                    style={{ varType, cmap, lowerLimit, upperLimit }}
                  />
                ) : (
                  <div className="min-h-[200px] flex items-center justify-center">
                    {statusImage.error && <p className="text-red-600 font-semibold">{statusImage.error}</p>}
                    {statusImage.src && (
                      <img src={`data:image/png;base64,${statusImage.src}`} alt="PIV Status" className="rounded max-w-full"/>
                    )}
                    {!statusImage.src && !statusImage.error && (
                      <p className="text-gray-500">{running ? "Waiting for the first vectors..." : "No image available"}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        <div>
          <Button variant="outline" size="sm" onClick={() => setShowLogs(!showLogs)}>
            {showLogs ? "Hide" : "Show"} Console Logs
          </Button>
          {showLogs && (
            <div className="mt-2 border rounded-lg bg-gray-900 text-green-400 font-mono text-xs overflow-hidden">
              <div className="bg-gray-800 px-3 py-2 border-b border-gray-700 flex items-center justify-between">
                <span className="text-gray-300 font-semibold">PIV Console Output</span>
                {isPolling && (
                  <span className="flex items-center gap-2 text-xs text-gray-400">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500"></span>
                    </span>
                    Live
                  </span>
                )}
              </div>
              <div
                ref={logContainerRef}
                className="p-3 max-h-[300px] overflow-y-auto scrollbar-thin scrollbar-thumb-gray-700 scrollbar-track-gray-800"
              >
                {logs ? (
                  <>
                    <pre className="whitespace-pre-wrap break-words">{logs}</pre>
                  </>
                ) : (
                  <p className="text-gray-500 italic">
                    {isPolling ? "Waiting for output..." : "No logs available. Start a PIV run to see output."}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
        {/* Beside the buttons, where the user has just clicked. */}
        {(runStartError ?? startError) && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>{!runStartError && test ? "Test not started" : "Run not started"}</AlertTitle>
            <AlertDescription className="text-sm whitespace-pre-wrap">{runStartError ?? startError}</AlertDescription>
          </Alert>
        )}

        {running && cancelError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>The run was not cancelled</AlertTitle>
            <AlertDescription className="text-sm whitespace-pre-wrap">{cancelError}</AlertDescription>
          </Alert>
        )}

        {cancelWarning && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Parts of the cancelled run are still running</AlertTitle>
            <AlertDescription className="text-sm whitespace-pre-wrap">{cancelWarning}</AlertDescription>
          </Alert>
        )}

        <div className="space-y-2 pt-2">
          <div className="flex flex-wrap items-center gap-4">
            <Button
              className="bg-green-600 hover:bg-green-700"
              onClick={handleRunClick}
              disabled={running || isCheckingOutput || activePaths.length === 0 || pairStatus.error !== null}
            >
              {running && !test ? "Running..." : isCheckingOutput ? "Checking..." : activePaths.length === 0 ? "Select Paths"
                : pairStatus.error !== null ? "Cannot pair run" : "Run PIV"}
            </Button>
            {mode === 'instantaneous' && (['first', 'last'] as const).map(end => (
              <Button
                key={end}
                variant="outline"
                onClick={() => handleTestClick(end)}
                disabled={running || isCheckingOutput || activePaths.length === 0 || testSpan(end) === null}
              >
                {running && test?.end === end ? "Testing..." : `Test ${end} images`}
              </Button>
            ))}
            <Button className="bg-red-600 hover:bg-red-700" onClick={() => cancelJob(mode)} disabled={!isPolling || isCancelling}>
              {isCancelling ? "Cancelling..." : test && running ? "Cancel Test" : "Cancel Run"}
            </Button>
            <Button
              variant="outline"
              onClick={() => resetJob(mode)}
              disabled={running || (jobState === null && startError === null)}
            >
              Clear Output
            </Button>
          </div>
          {mode === 'instantaneous' && firstSpan && lastSpan && (
            <p className="text-xs text-muted-foreground">
              A test runs {spanText(firstSpan)} or {spanText(lastSpan)}
              {activePaths.length * config.paths.camera_numbers.length > 1 ? " of each selected camera and dataset" : ""} with
              the settings above. Its vectors are shown here only and leave the full run&apos;s results alone.
            </p>
          )}
        </div>

        {/* Code Version Changed Dialog (ensemble resume) */}
        <AlertDialog open={codeChange !== null} onOpenChange={(open) => { if (!open) setCodeChange(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Code version changed</AlertDialogTitle>
              <AlertDialogDescription>
                Code changed since this run started: {codeChange?.old} → {codeChange?.new}. Continue? The resumed
                passes are computed by the current code, the earlier passes by the code that started the run.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleConfirmCodeChange}>Continue</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Overwrite Confirmation Dialog */}
        <AlertDialog open={showOverwriteDialog} onOpenChange={setShowOverwriteDialog}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Output Data Already Exists</AlertDialogTitle>
              <AlertDialogDescription>
                Existing {mode} data was found for the selected paths. Would you like to clear it and recompute?
                This will delete all existing {mode} PIV results for the selected cameras and cannot be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                onClick={handleConfirmOverwrite}
                className="bg-red-600 hover:bg-red-700"
              >
                Clear and Recompute
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardContent>
    </Card>
  );
};

export default RunPIV;
