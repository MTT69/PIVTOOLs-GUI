'use client';

import { useEffect, useMemo, useState, useRef } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PathPicker } from "@/components/shared/PathPicker";
import { Folder, Plus, X, CheckCircle, XCircle, Loader2 } from "lucide-react";
import { mergeUpdatedSections, useConfigUpdate, useConfigWriters, ValidationState, applySetupSuggestion, entryLabel, withUpdatedSections } from "@/hooks/useConfigUpdate";
import { useSetupFill } from "@/contexts/SourceFillContext";
import { DiagnosisEntry } from "@/lib/sourceDiagnosis";
import { errorMessage } from "@/lib/api";
import { isPathUnset } from "@/lib/particleImages";
import { CommitKind, PathSave, configIndexOf } from "@/lib/sourceFill";
import { sanitizePath, withSourceAt } from "@/lib/sourcePath";
import { datasetRowCount, firstMispairedRow, removeDatasetRow, withNewDatasetRow } from "@/lib/datasetRows";
import { resyncPathBoxes } from "@/lib/resync";
import {
  DirectoryList, NO_DIRECTORY_SAVES, directorySaveErrors, directorySaveIcon, savedListChanged, saveFinished, saveStarted,
} from "@/lib/directorySaves";
import { ValidationAlert } from "./ValidationAlert";
import { SourceDiagnosis } from "./SourceDiagnosis";
import { SourceDetectionNotice } from "./SourceDetectionNotice";
import { ValidationDetails } from "./ValidationDetails";
import { RunImport } from "./RunImport";
import { TimeStepField } from "./TimeStepField";
import { useRunFacts } from "@/contexts/RunFactsContext";
import { factsOfRow } from "@/lib/runFacts";
import { useFeatures } from "@/hooks/useFeatures";

interface DirectoriesProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  validation: ValidationState;
  /** Re-read the whole config from the backend (after a run import rewrites it). */
  reloadConfig: () => Promise<void>;
}

/** The `paths` lists one save writes: either list, both, and the selection a removal re-indexes. */
interface PathsUpdate {
  sources?: readonly string[];
  bases?: readonly string[];
  activePaths?: number[] | null;
}

/**
 * Setup's Directories card: one row per dataset, its source (`paths.source_paths[i]`) and its
 * base path (`paths.base_paths[i]`, where its results go) side by side, the source's
 * silent-fill line (held above the tabs, `SourceFillProvider`) and its diagnosis under the
 * pair, then the validation of every source. Each list keeps its own boxes and saves; removing
 * a row saves both lists, and the re-indexed dataset selection, in one update.
 */
export default function Directories({ config, updateConfig, validation, reloadConfig }: DirectoriesProps) {
  // "Import acquisition run" is offered only where the backend runs with PIVTOOLS_ACQUISITION=1.
  const { acquisitionRuns } = useFeatures();
  const detection = useSetupFill();
  const runFacts = useRunFacts();
  const [sourceDirs, setSourceDirs] = useState<string[]>([]);
  const [baseDirs, setBaseDirs] = useState<string[]>([]);
  // Each list's save status and, when its last save failed, what it said, shown under the heading:
  // the red icon alone does not say what to fix. A list's error clears when that list saves again
  // or its saved paths change, never when the other list saves.
  const [saves, setSaves] = useState(NO_DIRECTORY_SAVES);
  const saveIcon = directorySaveIcon(saves);
  const saveErrors = directorySaveErrors(saves);

  const { updateConfig: updateConfigBackend } = useConfigUpdate();
  const configWriters = useConfigWriters(updateConfig);

  // The saved lists the boxes show. A save from here sets them first, so only a change made
  // elsewhere (a fill, Undo, an applied suggestion, a reload) re-syncs the boxes, and then
  // only the boxes showing a saved entry: a box being typed in, or added and not yet
  // saved, keeps its text (`resyncPathBoxes`).
  const savedSources: string[] = config.paths.source_paths;
  const savedSourcesKey = JSON.stringify(savedSources);
  const shownSourcesRef = useRef<readonly string[] | null>(null);
  useEffect(() => {
    const before = shownSourcesRef.current;
    shownSourcesRef.current = savedSources;
    if (before !== null && JSON.stringify(before) === savedSourcesKey) return;
    setSourceDirs((boxes) => [...resyncPathBoxes(boxes, before, savedSources)]);
    setSaves((s) => savedListChanged(s, 'sources'));
    // Keyed on the saved list's value: the page copies the whole config on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSourcesKey]);

  const savedBases: string[] = config.paths.base_paths;
  const savedBasesKey = JSON.stringify(savedBases);
  const shownBasesRef = useRef<readonly string[] | null>(null);
  useEffect(() => {
    const before = shownBasesRef.current;
    shownBasesRef.current = savedBases;
    if (before !== null && JSON.stringify(before) === savedBasesKey) return;
    setBaseDirs((boxes) => [...resyncPathBoxes(boxes, before, savedBases)]);
    setSaves((s) => savedListChanged(s, 'bases'));
    // As for the sources: keyed on the saved list's value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedBasesKey]);

  // Diagnosis entries per source, memoized on the validation state: SourceDiagnosis
  // clears a shown apply error whenever the `entries` identity changes.
  const diagnosisBySource = useMemo(
    () => validation.sources.map((s): { sourcePath: string; entries: DiagnosisEntry[] } => ({
      sourcePath: s.sourcePath,
      entries: s.cameras.map((c) => ({
        label: entryLabel(1, s.sourceIdx, c.camera),
        found: c.found,
        suggestions: c.suggestions,
        streams: c.streams,
        warnings: c.warnings,
      })),
    })),
    [validation.sources],
  );

  /** Save the given box lists (empty boxes dropped) and, for a removal, the re-indexed selection. */
  const postPaths = async (update: PathsUpdate): Promise<PathSave> => {
    const lists: DirectoryList[] = [...(update.sources ? ['sources' as const] : []), ...(update.bases ? ['bases' as const] : [])];
    setSaves((s) => saveStarted(s, lists));
    // Which paths a failure sentence names: two failed lists may be shown at once.
    const what = lists.length === 2 ? 'The directories' : update.sources ? 'The source directories' : 'The base paths';
    const posted = (boxes: readonly string[]) => boxes.filter(Boolean).map(sanitizePath);
    const sourcePaths = update.sources ? posted(update.sources) : null;
    const basePaths = update.bases ? posted(update.bases) : null;
    const payload = {
      paths: {
        ...(sourcePaths ? { source_paths: sourcePaths } : {}),
        ...(basePaths ? { base_paths: basePaths } : {}),
        ...(update.activePaths !== undefined ? { active_paths: update.activePaths } : {}),
      },
    };

    const fail = (error: string): PathSave => {
      setSaves((s) => saveFinished(s, lists, error));
      return { ok: false, error };
    };

    const result = await updateConfigBackend(payload);
    if (!result.success) {
      // Nothing was saved: the boxes it posted show the saved lists again, so no later save
      // re-posts the refused path. A box typed in since keeps its text.
      const shownSources = shownSourcesRef.current;
      if (sourcePaths && shownSources) setSourceDirs((boxes) => [...resyncPathBoxes(boxes, sourcePaths, shownSources)]);
      const shownBases = shownBasesRef.current;
      if (basePaths && shownBases) setBaseDirs((boxes) => [...resyncPathBoxes(boxes, basePaths, shownBases)]);
      return fail(`${what} were not saved: ${result.error}`);
    }
    // The save landed; a reply that breaks the contract leaves the page's paths unknown.
    try {
      if (!result.data?.updated?.paths) throw new Error('update_config answered without the saved paths');
      const saved = withUpdatedSections(result.data, config);
      const answeredSources: unknown = result.data.updated.paths.source_paths;
      if (Array.isArray(answeredSources)) shownSourcesRef.current = answeredSources;
      const answeredBases: unknown = result.data.updated.paths.base_paths;
      if (Array.isArray(answeredBases)) shownBasesRef.current = answeredBases;
      // A source change re-pairs the run: the response's `computed` carries the new pair status.
      mergeUpdatedSections(result.data, configWriters);
      setSaves((s) => saveFinished(s, lists, null));
      return { ok: true, config: saved };
    } catch (e) {
      return fail(`${what} were saved, but the reply could not be read, so this page may show old paths; reload the page: ${errorMessage(e)}`);
    }
  };

  // A source box commits (a pick, or leaving it after typing): save the boxes, then detect
  // `detectPath` (a picked run's first file, else the path) when the path changed. A later
  // source whose detection names another path is saved again with it, shown in its box.
  // `bases` goes with the first save only: the second replaces the source alone.
  const saveSourceAt = (index: number, path: string, kind: CommitKind, detectPath: string, bases?: readonly string[]) => {
    const next = withSourceAt(sourceDirs, index, path);
    setSourceDirs(next);
    let unsavedBases = bases;
    void detection.commit({
      kind,
      boxes: next,
      boxIndex: index,
      detectPath,
      savePaths: (boxes) => {
        setSourceDirs((shown) => withSourceAt(shown, index, boxes[index]));
        const update = { sources: boxes, bases: unsavedBases };
        unsavedBases = undefined;
        return postPaths(update);
      },
    });
  };

  // Browse's "Use for source and base": one save holds the row's source and its base path, so
  // both are saved or neither is, and then the source is detected as any pick is.
  const saveSourceAndBaseAt = (index: number, path: string, detectPath: string, base: string) => {
    const nextBases = withSourceAt(baseDirs, index, base);
    setBaseDirs(nextBases);
    saveSourceAt(index, path, 'pick', detectPath, nextBases);
  };

  // A base path box commits (a pick, or leaving it after typing): save the base paths.
  const saveBaseAt = (index: number, path: string) => {
    const next = withSourceAt(baseDirs, index, path);
    setBaseDirs(next);
    void postPaths({ bases: next });
  };

  const removeRow = (index: number) => {
    const active: unknown = config.paths?.active_paths;
    if (configIndexOf(sourceDirs, index) !== null && active !== null && !Array.isArray(active)) {
      // A removal saves both lists, so its refusal stands until each list saves.
      setSaves((s) => saveFinished(s, ['sources', 'bases'], `The dataset was not removed: the loaded paths.active_paths is ${JSON.stringify(active)}, not a list or null; reload the page`));
      return;
    }
    const removal = removeDatasetRow(sourceDirs, baseDirs, index, active as number[] | null);
    setSourceDirs(removal.sources);
    setBaseDirs(removal.bases);
    void postPaths({ sources: removal.sources, bases: removal.bases, activePaths: removal.activePaths });
  };

  const isSetFile = config.images?.image_type === "lavision_set";
  const rows = datasetRowCount(sourceDirs, baseDirs);
  const mispairedRow = firstMispairedRow(sourceDirs, baseDirs);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Folder className="h-5 w-5 text-soton-blue" />
          Directories
          {saveIcon === 'saving' && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          {saveIcon === 'success' && <CheckCircle className="h-4 w-4 text-green-500" />}
          {saveIcon === 'error' && <XCircle className="h-4 w-4 text-red-500" />}
        </CardTitle>
        <CardDescription>
          One row per dataset: where its raw images are (the source), where its results are written (the base path),
          and the time between the two images of a pair, which is saved beside the raw images.
          {isSetFile && <> Point the source at the .set file (not its folder). Its data lives in the folder of the same name next to it.</>}
          {config.images?.image_type === "pivraw" && (
            <> For a PIVTOOLs acquisition run, the source is the run folder (it holds Camera1.pivraw and run.yaml).</>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {saveErrors.map((error) => (
          <p key={error} className="text-sm text-red-600 whitespace-pre-wrap break-words">{error}</p>
        ))}
        {rows === 0 ? (
          <div className="text-center py-8 text-muted-foreground">
            <Folder className="h-12 w-12 mx-auto mb-3 opacity-50" />
            <p className="text-sm">No datasets configured</p>
            <p className="text-xs mt-1">Click the button below to add a source and its base path</p>
          </div>
        ) : (
          <>
            {/* pr-12 keeps the headings over their boxes, clear of each row's remove button. */}
            <div className="grid grid-cols-[1fr_1fr_11rem] gap-3 pr-12 text-sm font-medium text-gray-700">
              <span>{isSetFile ? "Source file" : "Source directory"}</span>
              <span>Base path (results)</span>
              <span>Time between images (s)</span>
            </div>
            {Array.from({ length: rows }, (_, index) => {
              const dir = sourceDirs[index] ?? '';
              const configIndex = configIndexOf(sourceDirs, index);
              const line = dir ? detection.view(sourceDirs, index) : null;
              // A folder checked and found to have no images yet needs no warning that none were
              // detected: the grey line under the rows says it.
              const checked = configIndex === null ? undefined : validation.sources[configIndex];
              const empty = checked !== undefined && checked.noImages && checked.sourcePath === sanitizePath(dir);
              const view = empty && line?.tone === 'warning' ? null : line;
              return (
                <div key={index} className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="grid grid-cols-[1fr_1fr_11rem] gap-3">
                      <PathPicker
                        value={dir}
                        onChange={text => setSourceDirs(withSourceAt(sourceDirs, index, text))}
                        onPick={(path, detectPath) => saveSourceAt(index, path, 'pick', detectPath)}
                        onPickBoth={(path, detectPath, base) => saveSourceAndBaseAt(index, path, detectPath, base)}
                        onBlurPath={path => saveSourceAt(index, path, 'blur', path)}
                        aria-label={`Source ${index + 1}`}
                        placeholder={isSetFile ? "/path/to/your/data.set" : "/path/to/your/raw/images/"}
                      />
                      <PathPicker
                        mode="folder"
                        value={baseDirs[index] ?? ''}
                        onChange={text => setBaseDirs(withSourceAt(baseDirs, index, text))}
                        onPick={path => saveBaseAt(index, path)}
                        onBlurPath={path => saveBaseAt(index, path)}
                        aria-label={`Base path ${index + 1}`}
                        dialogTitle="Choose a base path (results folder)"
                        placeholder="/path/to/your/output/results/"
                      />
                      <TimeStepField run={factsOfRow(runFacts.runs, configIndex, sanitizePath(dir))} row={index + 1} />
                    </div>
                    {view && configIndex !== null && (
                      <SourceDetectionNotice
                        view={view}
                        onUndo={() => void detection.undo(configIndex)}
                        onPickRecording={path => saveSourceAt(index, path, 'pick', path)}
                      />
                    )}
                    {isSetFile && /\.set$/i.test(sanitizePath(dir)) && (() => {
                      const base = sanitizePath(dir).replace(/\.set$/i, '');
                      const validated = diagnosisBySource[index]?.sourcePath === sanitizePath(dir);
                      const dataFound = validated && diagnosisBySource[index].entries.some(e => e.streams !== null);
                      return (
                        <div className="text-xs text-muted-foreground mt-1 space-y-0.5">
                          <p>
                            Data folder: <code className="bg-muted px-1">{base}/</code>
                            {validated && (dataFound
                              ? <span className="ml-2 text-green-600">✓ found</span>
                              : <span className="ml-2 text-red-600">✗ missing</span>)}
                          </p>
                          <p>Masks saved in: <code className="bg-muted px-1">{base}_data/</code></p>
                        </div>
                      );
                    })()}
                    {/* A box with no path chosen yet has no folder to describe. */}
                    {!isPathUnset(dir) && diagnosisBySource[index]?.sourcePath === sanitizePath(dir) && (
                      <SourceDiagnosis
                        entries={diagnosisBySource[index].entries}
                        onApply={a => applySetupSuggestion(a, { ...configWriters, config, sourcePathIdx: index })}
                        busy={!validation.checked}
                      />
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => removeRow(index)}
                    aria-label={`Remove dataset ${index + 1} (its source and base path)`}
                    title="Remove this dataset (its source and base path)"
                    className="text-red-500 hover:text-red-700 hover:bg-red-50"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              );
            })}
          </>
        )}

        {mispairedRow !== null && (
          <p role="alert" className="text-sm text-amber-800 bg-amber-50 border border-amber-300 rounded-md p-2">
            Row {mispairedRow + 1} has one box empty. Empty boxes are left out when saving, so the rows below it
            are saved beside another row&apos;s source or base path. Fill the empty box or remove the row.
          </p>
        )}

        {runFacts.error !== null && (
          <p role="alert" className="text-sm text-red-600 whitespace-pre-wrap break-words">
            The times between images could not be read: {runFacts.error}
          </p>
        )}

        <ValidationAlert validation={validation} />
        <ValidationDetails validation={validation} />

        <Button
          variant="outline"
          onClick={() => {
            const next = withNewDatasetRow(sourceDirs, baseDirs);
            setSourceDirs(next.sources);
            setBaseDirs(next.bases);
          }}
          className="flex items-center gap-2 w-full hover:bg-soton-blue hover:text-white transition-colors"
        >
          <Plus className="h-4 w-4" /> Add Dataset
        </Button>
        {acquisitionRuns && <RunImport reloadConfig={reloadConfig} />}
      </CardContent>
    </Card>
  );
}
