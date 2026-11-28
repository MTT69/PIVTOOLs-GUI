'use client';

import { useEffect, useMemo, useState, useRef } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PathPicker } from "@/components/shared/PathPicker";
import { Folder, Plus, X, CheckCircle, XCircle, Loader2 } from "lucide-react";
import { mergeUpdatedSections, useConfigUpdate, useConfigWriters, ValidationState, applySetupSuggestion, entryLabel, withUpdatedSections } from "@/hooks/useConfigUpdate";
import { useSetupFill } from "@/contexts/SourceFillContext";
import { DiagnosisEntry } from "@/lib/sourceDiagnosis";
import { errorMessage } from "@/lib/api";
import { CommitKind, PathSave, configIndexOf } from "@/lib/sourceFill";
import { sanitizePath, withSourceAt } from "@/lib/sourcePath";
import { activePathsAfterRemoval } from "@/lib/pathsSection";
import { resyncPathBoxes } from "@/lib/resync";
import { ValidationAlert } from "./ValidationAlert";
import { SourceDiagnosis } from "./SourceDiagnosis";
import { SourceDetectionNotice } from "./SourceDetectionNotice";
import { ValidationDetails } from "./ValidationDetails";
import { RunImport } from "./RunImport";
import { useFeatures } from "@/hooks/useFeatures";

interface PathsConfigProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  validation: ValidationState;
  /** Re-read the whole config from the backend (after a run import rewrites it). */
  reloadConfig: () => Promise<void>;
}

/**
 * Setup's source boxes, each with its silent-fill line (held above the tabs,
 * `SourceFillProvider`) and its diagnosis. Output Directories is its own card
 * (`OutputDirectories`), after the image settings.
 */
export default function PathsConfig({ config, updateConfig, validation, reloadConfig }: PathsConfigProps) {
  // "Import acquisition run" is offered only where the backend runs with PIVTOOLS_ACQUISITION=1.
  const { acquisitionRuns } = useFeatures();
  const detection = useSetupFill();
  const [sourceDirs, setSourceDirs] = useState<string[]>([]);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'success' | 'error'>('idle');
  // What the last directory save said when it failed, shown under the heading: the red icon alone
  // does not say what to fix. Cleared by the next save and when the saved paths change.
  const [saveError, setSaveError] = useState<string | null>(null);

  const { updateConfig: updateConfigBackend } = useConfigUpdate();
  const configWriters = useConfigWriters(updateConfig);

  // The saved list the boxes show. A save from here sets it first, so only a change made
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
    setSaveStatus('idle');
    setSaveError(null);
    // Keyed on the saved list's value: the page copies the whole config on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSourcesKey]);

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

  /** Save the source boxes (empty ones dropped); `activePaths`, when given, is saved with them (a dataset removal). */
  const postUpdatePaths = async (
    nextSourceDirs: readonly string[],
    activePaths?: number[] | null,
  ): Promise<PathSave> => {
    setSaveStatus('saving');
    setSaveError(null);
    const payload = {
      paths: {
        source_paths: nextSourceDirs.filter(Boolean).map(sanitizePath),
        ...(activePaths !== undefined ? { active_paths: activePaths } : {}),
      },
    };

    const fail = (error: string): PathSave => {
      setSaveStatus('error');
      setSaveError(error);
      return { ok: false, error };
    };

    const result = await updateConfigBackend(payload);
    if (!result.success) {
      // Nothing was saved: the boxes it posted show the saved list again, so no later save
      // re-posts the refused path. A box typed in since keeps its text.
      const saved = shownSourcesRef.current;
      if (saved) setSourceDirs((boxes) => [...resyncPathBoxes(boxes, payload.paths.source_paths, saved)]);
      return fail(`The directories were not saved: ${result.error}`);
    }
    // The save landed; a reply that breaks the contract leaves the page's paths unknown.
    try {
      if (!result.data?.updated?.paths) throw new Error('update_config answered without the saved paths');
      const saved = withUpdatedSections(result.data, config);
      const answered: unknown = result.data.updated.paths.source_paths;
      if (Array.isArray(answered)) shownSourcesRef.current = answered;
      // A source change re-pairs the run: the response's `computed` carries the new pair status.
      mergeUpdatedSections(result.data, configWriters);
      setSaveStatus('success');
      return { ok: true, config: saved };
    } catch (e) {
      return fail(`The directories were saved, but the reply could not be read, so this page may show old paths; reload the page: ${errorMessage(e)}`);
    }
  };

  // A source box commits (a pick, or leaving it after typing): save the boxes, then detect
  // `detectPath` (a picked run's first file, else the path) when the path changed. A later
  // source whose detection names another path is saved again with it, shown in its box.
  const saveSourceAt = (index: number, path: string, kind: CommitKind, detectPath: string) => {
    const next = withSourceAt(sourceDirs, index, path);
    setSourceDirs(next);
    void detection.commit({
      kind,
      boxes: next,
      boxIndex: index,
      detectPath,
      savePaths: (boxes) => {
        setSourceDirs((shown) => withSourceAt(shown, index, boxes[index]));
        return postUpdatePaths(boxes);
      },
    });
  };

  const SaveStatusIcon = () => {
    if (saveStatus === 'saving') return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />;
    if (saveStatus === 'success') return <CheckCircle className="h-4 w-4 text-green-500" />;
    if (saveStatus === 'error') return <XCircle className="h-4 w-4 text-red-500" />;
    return null;
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center space-x-2">
          <Folder className="h-6 w-6 text-soton-blue" />
          <h2 className="text-2xl font-bold text-gray-800">Directories Configuration</h2>
        </div>
        <div className="flex items-center gap-2 h-8">
          <SaveStatusIcon />
        </div>
      </div>

      {saveError && <p className="text-sm text-red-600 whitespace-pre-wrap break-words">{saveError}</p>}

      {/* Validation Status */}
      <ValidationAlert validation={validation} />
      <ValidationDetails validation={validation} />
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{config.images?.image_type === "lavision_set" ? "Source Files" : "Source Directories"}</CardTitle>
            <CardDescription>
              {config.images?.image_type === "lavision_set" ? (
                <>Point at the .set file (not its folder). Its data lives in the folder of the same name next to it.</>
              ) : (
                <>Locations where your raw image sequences are stored. These directories will be searched for image files matching your patterns.</>
              )}
              {config.images?.image_type === "pivraw" && (
                <> For a PIVTOOLs acquisition run, the source is the run folder (it holds Camera1.pivraw and run.yaml).</>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {sourceDirs.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Folder className="h-12 w-12 mx-auto mb-3 opacity-50" />
                  <p className="text-sm">No source {config.images?.image_type === "lavision_set" ? "files" : "directories"} configured</p>
                  <p className="text-xs mt-1">Click the button below to add your first source {config.images?.image_type === "lavision_set" ? "file" : "directory"}</p>
                </div>
              ) : (
                sourceDirs.map((dir, index) => (
                  <div key={index} className="flex items-start gap-2">
                    <div className="flex-1">
                      <PathPicker
                        value={dir}
                        onChange={text => setSourceDirs(withSourceAt(sourceDirs, index, text))}
                        onPick={(path, detectPath) => saveSourceAt(index, path, 'pick', detectPath)}
                        onBlurPath={path => saveSourceAt(index, path, 'blur', path)}
                        aria-label={`Source ${index + 1}`}
                        placeholder={config.images?.image_type === "lavision_set" ? "/path/to/your/data.set" : "/path/to/your/raw/images/"}
                      />
                      {(() => {
                        const view = detection.view(sourceDirs, index);
                        const configIndex = configIndexOf(sourceDirs, index);
                        return view && configIndex !== null && (
                          <SourceDetectionNotice
                            view={view}
                            onUndo={() => void detection.undo(configIndex)}
                            onPickRecording={path => saveSourceAt(index, path, 'pick', path)}
                          />
                        );
                      })()}
                      {config.images?.image_type === "lavision_set" && /\.set$/i.test(sanitizePath(dir)) && (() => {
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
                      {diagnosisBySource[index]?.sourcePath === sanitizePath(dir) && (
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
                      onClick={() => {
                        const newSourceDirs = sourceDirs.filter((_, i) => i !== index);
                        // A saved dataset's removal re-indexes the dataset selection
                        // (null once none is left); an empty box was never saved.
                        const removed = configIndexOf(sourceDirs, index);
                        const active: unknown = config.paths?.active_paths;
                        if (removed !== null && active !== null && !Array.isArray(active)) {
                          setSaveStatus('error');
                          setSaveError(`The dataset was not removed: the loaded paths.active_paths is ${JSON.stringify(active)}, not a list or null; reload the page`);
                          return;
                        }
                        setSourceDirs(newSourceDirs);
                        postUpdatePaths(
                          newSourceDirs,
                          removed === null
                            ? undefined
                            : activePathsAfterRemoval(active as number[] | null, removed, newSourceDirs.filter(Boolean).length),
                        );
                      }}
                      className="text-red-500 hover:text-red-700 hover:bg-red-50"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))
              )}
              <Button
                variant="outline"
                onClick={() => {
                  const newSourceDirs = [...sourceDirs, ""];
                  setSourceDirs(newSourceDirs);
                }}
                className="flex items-center gap-2 w-full hover:bg-soton-blue hover:text-white transition-colors"
              >
                <Plus className="h-4 w-4" /> Add Source {config.images?.image_type === "lavision_set" ? "File" : "Directory"}
              </Button>
              {acquisitionRuns && <RunImport reloadConfig={reloadConfig} />}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}