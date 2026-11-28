'use client';

import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PathPicker } from "@/components/shared/PathPicker";
import { CheckCircle, Folder, Loader2, Plus, X, XCircle } from "lucide-react";
import { mergeUpdatedSections, useConfigUpdate, useConfigWriters } from "@/hooks/useConfigUpdate";
import { errorMessage } from "@/lib/api";
import { sanitizePath, withSourceAt } from "@/lib/sourcePath";
import { resyncPathBoxes } from "@/lib/resync";

interface OutputDirectoriesProps {
  /** The saved output directories, `paths.base_paths`. */
  basePaths: string[];
  updateConfig: (path: string[], value: unknown) => void;
}

/**
 * Setup's output directories (`paths.base_paths`), one box per dataset's results folder.
 * Each pick, or a box left after typing, saves the list.
 */
export default function OutputDirectories({ basePaths, updateConfig }: OutputDirectoriesProps) {
  const [baseDirs, setBaseDirs] = useState<string[]>([]);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'success' | 'error'>('idle');
  // What the last save said when it failed: the red icon alone does not say what to fix.
  const [saveError, setSaveError] = useState<string | null>(null);
  const { updateConfig: updateConfigBackend } = useConfigUpdate();
  const configWriters = useConfigWriters(updateConfig);

  // As for the source boxes: only a change made elsewhere re-syncs, and a box being typed in
  // or not yet saved keeps its text (`resyncPathBoxes`).
  const savedKey = JSON.stringify(basePaths);
  const shownRef = useRef<readonly string[] | null>(null);
  useEffect(() => {
    const before = shownRef.current;
    shownRef.current = basePaths;
    if (before !== null && JSON.stringify(before) === savedKey) return;
    setBaseDirs((boxes) => [...resyncPathBoxes(boxes, before, basePaths)]);
    setSaveStatus('idle');
    setSaveError(null);
    // Keyed on the saved list's value: the page copies the whole config on every change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey]);

  const save = async (next: readonly string[]) => {
    setSaveStatus('saving');
    setSaveError(null);
    const posted = next.filter(Boolean).map(sanitizePath);
    const result = await updateConfigBackend({ paths: { base_paths: posted } });
    if (!result.success) {
      // Nothing was saved: the boxes it posted show the saved list again, so no later save
      // re-posts the refused path. A box typed in since keeps its text.
      const saved = shownRef.current;
      if (saved) setBaseDirs((boxes) => [...resyncPathBoxes(boxes, posted, saved)]);
      setSaveStatus('error');
      setSaveError(`The output directories were not saved: ${result.error}`);
      return;
    }
    // The save landed; a reply that breaks the contract leaves the page's paths unknown.
    try {
      if (!result.data?.updated?.paths) throw new Error('update_config answered without the saved paths');
      const answered: unknown = result.data.updated.paths.base_paths;
      if (Array.isArray(answered)) shownRef.current = answered;
      mergeUpdatedSections(result.data, configWriters);
    } catch (e) {
      setSaveStatus('error');
      setSaveError(`The output directories were saved, but the answer could not be read (${errorMessage(e)}); reload the page.`);
      return;
    }
    setSaveStatus('success');
  };

  const saveAt = (index: number, path: string) => {
    const next = withSourceAt(baseDirs, index, path);
    setBaseDirs(next);
    void save(next);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Output Directories
          {saveStatus === 'saving' && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          {saveStatus === 'success' && <CheckCircle className="h-4 w-4 text-green-500" />}
          {saveStatus === 'error' && <XCircle className="h-4 w-4 text-red-500" />}
        </CardTitle>
        <CardDescription>
          Locations where processed PIV results, vector fields, and analysis outputs will be saved.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {saveError && <p className="text-sm text-red-600 whitespace-pre-wrap break-words">{saveError}</p>}
          {baseDirs.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Folder className="h-12 w-12 mx-auto mb-3 opacity-50" />
              <p className="text-sm">No output directories configured</p>
              <p className="text-xs mt-1">Click the button below to add your first output directory</p>
            </div>
          ) : (
            baseDirs.map((dir, index) => (
              <div key={index} className="flex items-start gap-2">
                <div className="flex-1">
                  <PathPicker
                    mode="folder"
                    value={dir}
                    onChange={text => setBaseDirs(withSourceAt(baseDirs, index, text))}
                    onPick={path => saveAt(index, path)}
                    onBlurPath={path => saveAt(index, path)}
                    aria-label={`Output directory ${index + 1}`}
                    dialogTitle="Choose an output folder"
                    placeholder="/path/to/your/output/results/"
                  />
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    const next = baseDirs.filter((_, i) => i !== index);
                    setBaseDirs(next);
                    void save(next);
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
            onClick={() => setBaseDirs([...baseDirs, ""])}
            className="flex items-center gap-2 w-full hover:bg-soton-blue hover:text-white transition-colors"
          >
            <Plus className="h-4 w-4" /> Add Output Directory
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
