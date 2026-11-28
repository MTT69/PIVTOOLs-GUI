"use client";

import React, { useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { RefusalLines } from '@/components/shared/RefusalLines';
import { errorMessage, postJson, type SettingsFileRefusal } from '@/lib/api';
import { SettingsRefusalProvider, type SettingsRefusalReport, type TabSource } from '@/contexts/SettingsRefusalContext';
import { nextSourceRefusal, shownRefusal, type SourceRefusal } from '@/lib/settingsFileRefusal';
import { refusalTextLines } from '@/lib/configRefusal';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCalibration } from '@/hooks/useCalibration';
import { DotboardCalibration } from './DotboardCalibration';
import { ChArUcoCalibration } from './ChArUcoCalibration';
import { StereoCalibration } from './StereoCalibration';
import { StereoCharucoCalibration } from './StereoCharucoCalibration';
// Mono (planar) stepped board was removed — nobody calibrates a planar stepped board.
// The last version of SteppedCalibration.tsx / useSteppedCalibration.ts lives in git history.
import { StereoSteppedCalibration } from './StereoSteppedCalibration';
import { ScaleFactorCalibration } from './ScaleFactorCalibration';

interface CalibrationProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  refetchConfig: () => Promise<void>;
}

// Supported methods on the calibration backend. Scale-factor is the board-free
// uniform pixel->mm map (pick origin/axes on the image). Stepped is the dual-level
// dot board (both Z planes feed one pinhole fit).
const TABS = [
  { id: 'dotboard', label: 'Planar Dotboard' },
  { id: 'charuco', label: 'Planar ChArUco' },
  { id: 'stereo_dotboard', label: 'Stereo Dotboard' },
  { id: 'stereo_charuco', label: 'Stereo ChArUco' },
  // mono 'stepped' removed — see import note above
  { id: 'stereo_stepped', label: 'Stereo Stepped' },
  { id: 'scale_factor', label: 'Scale Factor' },
];

/**
 * Reset settings for source `sourcePathIdx`: the backend renames its refused settings.yaml to
 * `settings.refused-<date>.yaml` beside it and answers that path. The models and images stay;
 * the next read of the source seeds the form from the saved models.
 */
async function resetSettings(sourcePathIdx: number): Promise<string> {
  const res = await postJson<{ kept_as: string }>('/backend/calibration/settings/reset', { source_path_idx: sourcePathIdx });
  return res.kept_as;
}

/**
 * The popup a refused settings.yaml opens: Reset settings, the problem lines on request, Cancel.
 * A failed reset shows its error here, with the file left as it was.
 */
function SettingsFileRefusedDialog({ refusal, open, resetting, resetError, onReset, onCancel }: {
  refusal: SettingsFileRefusal;
  open: boolean;
  resetting: boolean;
  resetError: string | null;
  onReset: () => void;
  onCancel: () => void;
}) {
  const [showProblems, setShowProblems] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Calibration has been updated</DialogTitle>
          <DialogDescription>
            This source&apos;s calibration settings file can&apos;t be read by this version: {refusal.settingsFile}
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm text-gray-700">
          Reset settings keeps the file beside your models as settings.refused-&lt;date&gt;.yaml and rebuilds
          the form from the saved calibration models. Your models and images are not touched. The image and
          detector settings go back to their defaults: pick the calibration images again, then save.
        </p>
        {showProblems && (
          <RefusalLines lines={refusalTextLines(refusal.text)} className="font-mono text-xs space-y-1 max-h-64 overflow-auto" />
        )}
        {resetError && <p role="alert" className="text-sm text-red-700">{resetError}</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setShowProblems((v) => !v)}>
            {showProblems ? 'Hide problems' : 'Show problems'}
          </Button>
          <Button variant="outline" onClick={onCancel} disabled={resetting}>Cancel</Button>
          <Button onClick={onReset} disabled={resetting}>{resetting ? 'Resetting…' : 'Reset settings'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** What stays above the tabs after the popup is cancelled: reopen it, or Retry after a hand edit. */
function SettingsFileRefusedBanner({ onOpen, onRetry }: { onOpen: () => void; onRetry: () => void }) {
  return (
    <div role="alert" className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded-xl flex flex-wrap items-center gap-3">
      <span className="flex-1">This source&apos;s calibration settings file can&apos;t be read.</span>
      <Button size="sm" onClick={onOpen}>Reset settings…</Button>
      <Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>
    </div>
  );
}

export const Calibration: React.FC<CalibrationProps> = ({ config, updateConfig, refetchConfig }) => {
  // cameraOptions is memoised inside the hook — a stable identity keeps
  // useGlobalCoordinates' pair-merge effect from firing on every re-render.
  const { cameraOptions, sourcePaths } = useCalibration(config);

  // Which tab is open is view state only. `calibration.active` (the method applied to
  // vectors) is written ONLY by a tab's "Set as Active" button — browsing or editing a tab
  // never changes it. Open on the active method; fall back to the first tab if that method is
  // no longer shown (e.g. the removed mono 'stepped').
  const active: string | undefined = config?.calibration?.active;
  const [tab, setTab] = useState<string>(() =>
    active && TABS.some((t) => t.id === active) ? active : TABS[0].id);

  const common = { config, updateConfig, cameraOptions, sourcePaths, refetchConfig };

  // A refused settings.yaml, reported by any calibration route of the open tab, shows here above
  // the tabs while its source is the open tab's selected one, so the tabs stay usable for another
  // source. Retry is the tab's own: it reads that source again in place, so nothing remounts.
  const [refusal, setRefusal] = useState<SourceRefusal | null>(null);
  const [tabSource, setTabSource] = useState<TabSource | null>(null);
  const report = useMemo((): SettingsRefusalReport => ({
    note: (sourcePathIdx, e) => setRefusal((prev) => nextSourceRefusal(prev, sourcePathIdx, e)),
    showFor: setTabSource,
  }), []);
  const shown = tabSource ? shownRefusal(refusal, tabSource.sourcePathIdx) : null;

  // The popup opens for each refusal shown; Cancel leaves the banner until the refusal changes.
  const [dismissed, setDismissed] = useState<SettingsFileRefusal | null>(null);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  // Where the last reset kept the old file, shown while its source is the tab's selected one.
  const [kept, setKept] = useState<{ sourcePathIdx: number; path: string } | null>(null);
  const reset = async () => {
    if (!tabSource) return;
    const { sourcePathIdx, retry } = tabSource;
    setResetting(true);
    setResetError(null);
    try {
      const path = await resetSettings(sourcePathIdx);
      setKept({ sourcePathIdx, path });
      report.note(sourcePathIdx, null);
      retry();
    } catch (e) {
      setResetError(`Reset failed, and the file was left as it was: ${errorMessage(e)}`);
    } finally {
      setResetting(false);
    }
  };
  const keptShown = kept && tabSource && kept.sourcePathIdx === tabSource.sourcePathIdx && !shown ? kept.path : null;

  return (
    <SettingsRefusalProvider report={report}>
      <div className="space-y-6">
        {shown && tabSource && (
          <>
            <SettingsFileRefusedDialog
              refusal={shown}
              open={shown !== dismissed}
              resetting={resetting}
              resetError={resetError}
              onReset={reset}
              onCancel={() => { setDismissed(shown); setResetError(null); }}
            />
            {shown === dismissed && (
              <SettingsFileRefusedBanner onOpen={() => setDismissed(null)} onRetry={tabSource.retry} />
            )}
          </>
        )}
        {keptShown && (
          <div role="status" className="bg-green-50 border border-green-400 text-green-800 px-4 py-3 rounded-xl">
            The old settings file is kept as {keptShown}. The form was rebuilt from the saved calibration models: pick the calibration images, then save.
          </div>
        )}
        <Card>
          <CardHeader>
            <CardTitle>Calibration Setup</CardTitle>
          </CardHeader>
          <CardContent>
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList className="grid w-full grid-cols-2 md:grid-cols-6">
                {TABS.map((t) => (
                  <TabsTrigger key={t.id} value={t.id}>
                    {t.label}
                    {t.id === active && (
                      <span className="ml-1.5 rounded bg-green-600 px-1.5 text-[10px] font-semibold uppercase text-white">
                        Active
                      </span>
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>

              <TabsContent value="dotboard" className="mt-6">
                <DotboardCalibration {...common} />
              </TabsContent>
              <TabsContent value="charuco" className="mt-6">
                <ChArUcoCalibration {...common} />
              </TabsContent>
              <TabsContent value="stereo_dotboard" className="mt-6">
                <StereoCalibration {...common} />
              </TabsContent>
              <TabsContent value="stereo_charuco" className="mt-6">
                <StereoCharucoCalibration {...common} />
              </TabsContent>
              <TabsContent value="stereo_stepped" className="mt-6">
                <StereoSteppedCalibration {...common} />
              </TabsContent>
              <TabsContent value="scale_factor" className="mt-6">
                <ScaleFactorCalibration {...common} />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </SettingsRefusalProvider>
  );
};
