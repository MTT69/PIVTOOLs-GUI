'use client';

import { useState, useEffect, useCallback, type ComponentProps } from 'react';
import Navigation from '@/components/Navigation';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import InstantaneousPIV from '@/components/setup/InstantaneousPIV';
import EnsemblePIV from '@/components/setup/EnsemblePIV';
import SetupTab from '@/components/setup/SetupTab';
import ImagePairViewer from '@/components/viewer/ImagePairViewer';
import RunPIV from '@/components/setup/RunPIV';
import VectorViewer from '@/components/viewer/VectorViewer';
import VideoMaker from '@/components/viewer/VideoMaker';
import Masking from '@/components/setup/Masking';
import SelfCalibration from '@/components/setup/SelfCalibration';
import { Calibration } from '@/components/setup/Calibration';
import { useAutoValidation, useConfigUpdate } from '@/hooks/useConfigUpdate';
import { PivJobProvider, usePivJobContext } from '@/contexts/PivJobContext';
import { CameraIdentityProvider } from '@/contexts/CameraIdentityContext';
import { CalibrationJobProvider } from '@/contexts/CalibrationJobContext';
import { SourceFillProvider } from '@/contexts/SourceFillContext';
import { PairCountProvider } from '@/contexts/PairCountContext';
import { RunFactsProvider } from '@/contexts/RunFactsContext';
import { SelfCalibrationProvider } from '@/contexts/SelfCalibrationContext';
import { onConfigRefused } from '@/lib/api';
import { fetchConfigBody } from '@/lib/configBody';
import { ConfigLoadFailure, configLoadFailure, refusalTextLines } from '@/lib/configRefusal';
import { RefusalLines } from '@/components/shared/RefusalLines';
import { clearSaveError, toastSaveError } from '@/lib/saveErrorToast';
import { asksBeforeLeavingSetup } from '@/lib/tabGate';

/** The setting a switch to the PIV or Ensemble tab saves (`processing`), as its failure toast names it. */
const PROCESSING_MODE_SETTING = 'Processing mode (instantaneous or ensemble)';

type PivJob = ReturnType<typeof usePivJobContext>['instantaneousJob'];

/** Whether `job` was started in this session: starting, running, or ended with its outcome to show. */
const startedThisSession = (job: PivJob) => job.jobState !== null || job.isPolling || job.isLoading;

/**
 * The Run view of each PIV run started this session, shown under the refusal while
 * config.yaml is refused. A run started on a valid file keeps running when the file is
 * refused, and its job status, logs and Cancel do not read config.yaml, so they still work.
 */
function RunsWhileRefused({ config }: { config: ComponentProps<typeof RunPIV>['config'] }) {
  const { instantaneousJob, ensembleJob } = usePivJobContext();
  return (
    <>
      {startedThisSession(instantaneousJob) && <RunPIV config={config} mode="instantaneous" />}
      {startedThisSession(ensembleJob) && (
        <RunPIV
          config={config}
          mode="ensemble"
          title="Run Ensemble PIV"
        />
      )}
    </>
  );
}

interface LoadFailureViewProps {
  failure: ConfigLoadFailure;
  retrying: boolean;
  onRetry: () => void;
}

/** Why the configuration is not shown: refused, an HTTP error, or no backend. */
function LoadFailureView({ failure, retrying, onRetry }: LoadFailureViewProps) {
  if (failure.kind === 'refused') {
    return (
      <div className="max-w-4xl mx-auto px-4 pt-24 pb-6">
        <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-6 rounded-xl shadow-lg">
          <h2 className="text-2xl font-bold mb-3">Configuration Refused</h2>
          <RefusalLines
            lines={refusalTextLines(failure.refusal.text)}
            className="font-mono text-sm space-y-1"
          />
          <p className="mt-4 text-gray-700">
            Edit config.yaml in the workspace folder, then press Retry. The GUI does not need restarting.
          </p>
          <Button className="mt-3" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Retrying...' : 'Retry'}
          </Button>
        </div>
      </div>
    );
  }
  if (failure.kind === 'failed') {
    return (
      <div className="max-w-2xl mx-auto px-4 pt-24 pb-16">
        <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-6 rounded-xl shadow-lg">
          <h2 className="text-2xl font-bold mb-2">Configuration Could Not Be Loaded</h2>
          <p className="mb-1 text-sm">The backend answered with HTTP {failure.status}:</p>
          <p className="whitespace-pre-wrap break-words">{failure.message}</p>
          <Button className="mt-3" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Retrying...' : 'Retry'}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="max-w-2xl mx-auto px-4 pt-24 pb-16">
      <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-6 rounded-xl shadow-lg">
        <h2 className="text-2xl font-bold mb-2">Backend Server Not Detected</h2>
        <p>Cannot connect to backend server. Please ensure the server is running.</p>
        <p className="mt-1 text-sm">({failure.message})</p>
        <p className="mt-2 text-gray-700">The frontend cannot run without the backend server. Please start the backend and reload this page.</p>
      </div>
    </div>
  );
}

export default function Home() {
  const [mounted, setMounted] = useState(false);
  // The loaded config.yaml, or null until it has loaded. The backend sends only a document the
  // schema accepts, with every key present, so the setting components read it without fallbacks
  // and are rendered only once it is here.
  const [config, setConfig] = useState<any>(null);
  // The frame-pair count GET /config answers beside the document (`computed`), held apart from
  // it; undefined until the config has loaded.
  const [computed, setComputed] = useState<unknown>(undefined);
  // Why the config is not shown: refused by the backend, backend not answering, or another error.
  const [loadFailure, setLoadFailure] = useState<ConfigLoadFailure | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [showValidationWarning, setShowValidationWarning] = useState(false);
  const [pendingTab, setPendingTab] = useState<string | null>(null);

  // Auto-validate when config changes
  const pathValidation = useAutoValidation(config);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Fetch config from backend and update state
  const fetchConfig = useCallback(async () => {
    try {
      const body = await fetchConfigBody();
      setConfig(body.config);
      setComputed(body.computed);
      setLoadFailure(null);
    } catch (e) {
      setLoadFailure(configLoadFailure(e));
    }
  }, []);

  // Load config on mount
  useEffect(() => {
    fetchConfig();
  }, [fetchConfig]);

  // Any request answering that config.yaml is refused (the file broke while the page
  // was open) brings up the refusal in place of the tabs. A running job's progress poll
  // repeats the same refusal every second: the same text keeps the state as it is.
  useEffect(() => onConfigRefused((refusal) => setLoadFailure((prev) => (
    prev?.kind === 'refused' && prev.refusal.text === refusal.text ? prev : { kind: 'refused', refusal }
  ))), []);

  // Read config.yaml again after the user has edited it, without restarting anything.
  const retryLoad = useCallback(async () => {
    setRetrying(true);
    try {
      await fetchConfig();
    } finally {
      setRetrying(false);
    }
  }, [fetchConfig]);
  const [activeTab, setActiveTab] = useState("setup");

  // Hook for updating backend config
  const { updateConfig: updateConfigBackend } = useConfigUpdate();

  // Function to update config state (memoized to avoid infinite effect loops in children)
  // When setting a plain object on a path where a plain object already exists,
  // performs a shallow merge (matching backend's recursive_update behavior).
  // This prevents hooks that manage a subset of keys from wiping unmanaged keys.
  const updateConfig = useCallback((path: string[], value: any) => {
    if (!Array.isArray(path) || path.length === 0) return;
    setConfig((prevConfig: any) => {
      const newConfig = JSON.parse(JSON.stringify(prevConfig));
      let current: any = newConfig;
      for (let i = 0; i < path.length - 1; i++) {
        const key = path[i];
        if (current[key] === undefined || current[key] === null || typeof current[key] !== 'object') {
          current[key] = {};
        }
        current = current[key];
      }
      const lastKey = path[path.length - 1];
      const existing = current[lastKey];
      // Shallow merge when both old and new values are plain objects (not arrays)
      if (
        value && typeof value === 'object' && !Array.isArray(value) &&
        existing && typeof existing === 'object' && !Array.isArray(existing)
      ) {
        current[lastKey] = { ...existing, ...value };
      } else {
        current[lastKey] = value;
      }
      return newConfig;
    });
  }, []);

  // Handle tab change with validation check and auto-toggle processing mode
  const handleTabChange = useCallback(async (newTab: string) => {
    // Leaving Setup for a tab that reads the particle images, with a source that failed
    // validation, asks first; Calibration, Results and Video open without asking.
    if (activeTab === 'setup' && asksBeforeLeavingSetup(newTab) && pathValidation.checked && !pathValidation.valid) {
      setPendingTab(newTab);
      setShowValidationWarning(true);
      return;
    }

    // Auto-toggle processing mode when switching between PIV and Ensemble tabs
    if (newTab === 'instantaneous' || newTab === 'ensemble') {
      const isEnsemble = newTab === 'ensemble';
      const processingUpdate = {
        processing: {
          instantaneous: !isEnsemble,
          ensemble: isEnsemble
        }
      };

      // The local mode follows only a saved one: a refused save leaves both as they were.
      const result = await updateConfigBackend(processingUpdate);
      if (result.success) {
        clearSaveError(PROCESSING_MODE_SETTING);
        updateConfig(['processing', 'instantaneous'], !isEnsemble);
        updateConfig(['processing', 'ensemble'], isEnsemble);
      } else {
        toastSaveError(PROCESSING_MODE_SETTING, result.error);
      }
    }

    setActiveTab(newTab);
  }, [activeTab, pathValidation, updateConfigBackend, updateConfig]);

  // The PIV tabs show the cameras to process read-only; their link opens Setup, where they are chosen.
  const goToSetup = useCallback(() => {
    void handleTabChange('setup');
  }, [handleTabChange]);

  // Confirm navigation despite validation errors
  const confirmNavigationWithErrors = useCallback(() => {
    if (pendingTab) {
      setActiveTab(pendingTab);
      setPendingTab(null);
    }
    setShowValidationWarning(false);
  }, [pendingTab]);

  // Cancel navigation
  const cancelNavigation = useCallback(() => {
    setPendingTab(null);
    setShowValidationWarning(false);
  }, []);

  return (
    <main className="min-h-screen bg-gray-50">
      {mounted && <Navigation />}

      { !mounted ? (
        <div className="max-w-7xl mx-auto px-4 pt-24 pb-16" />
      ) : config === null ? (
        loadFailure ? (
          <LoadFailureView failure={loadFailure} retrying={retrying} onRetry={retryLoad} />
        ) : (
          <div className="max-w-2xl mx-auto px-4 pt-24 pb-16">
            <p className="text-gray-700">Loading the configuration...</p>
          </div>
        )
      ) : (
      // Once a config has loaded the job providers stay mounted whatever happens to the
      // file, so a run in progress keeps its polling, logs and Cancel through a refusal.
      <PairCountProvider computed={computed} setComputed={setComputed}>
      <PivJobProvider config={config} activeTab={activeTab} onJobComplete={fetchConfig}>
      <CalibrationJobProvider paths={config.paths}>
      {loadFailure ? (
        <>
          <LoadFailureView failure={loadFailure} retrying={retrying} onRetry={retryLoad} />
          {loadFailure.kind === 'refused' && (
            <div className="max-w-7xl mx-auto px-4 pb-16 space-y-6">
              <RunsWhileRefused config={config} />
            </div>
          )}
        </>
      ) : (
          <div className="max-w-7xl mx-auto px-4 pt-24 pb-16">
            <div className="bg-white rounded-xl shadow-lg p-6 mb-6">
              <h1 className="text-3xl font-bold text-soton-blue mb-2">PIVTOOLS Configuration</h1>
              <p className="text-gray-600 mb-6">
                Configure your PIV processing pipeline with this intuitive interface. Changes are applied automatically.
              </p>
              
              <CameraIdentityProvider identities={pathValidation.cameraIdentities}>
              <SourceFillProvider config={config} updateConfig={updateConfig}>
              <RunFactsProvider config={config}>
              <SelfCalibrationProvider>
              <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
                <TabsList className="grid grid-cols-8 mb-6">
                  <TabsTrigger value="setup" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    Setup
                  </TabsTrigger>
                  <TabsTrigger value="masking" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    Masking
                  </TabsTrigger>
                  <TabsTrigger value="calibration" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    Calibration
                  </TabsTrigger>
                  <TabsTrigger value="self-calibration" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    Self-calibration
                  </TabsTrigger>
                  <TabsTrigger value="instantaneous" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    PIV
                  </TabsTrigger>
                  <TabsTrigger value="ensemble" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    Ensemble
                  </TabsTrigger>
                  <TabsTrigger value="results" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    Results
                  </TabsTrigger>
                  <TabsTrigger value="video" className="data-[state=active]:bg-soton-blue data-[state=active]:text-white">
                    Video
                  </TabsTrigger>
                </TabsList>
                
                {/* Environment tab content removed */}
                
                <TabsContent value="setup">
                  <SetupTab
                    config={config}
                    updateConfig={updateConfig}
                    validation={pathValidation}
                    reloadConfig={fetchConfig}
                  />
                </TabsContent>
                
                <TabsContent value="masking">
                  {/* Masking tab content */}
                  <Masking config={config} updateConfig={updateConfig} />
                </TabsContent>
                {/*
                <TabsContent value="pipeline">
                  <PipelineConfig config={config} updateConfig={updateConfig} />
                </TabsContent>
                */}
                
                <TabsContent value="instantaneous">
                  <div className="space-y-6">
                    {/* InstantaneousPIV section */}
                    <div>
                      <InstantaneousPIV config={config} updateConfig={updateConfig} onGoToSetup={goToSetup} />
                    </div>
                    
                  </div>
                </TabsContent>
                
                <TabsContent value="calibration">
                  <Calibration config={config} updateConfig={updateConfig} refetchConfig={fetchConfig} />
                </TabsContent>

                <TabsContent value="self-calibration">
                  <SelfCalibration config={config} />
                </TabsContent>

                <TabsContent value="ensemble">
                  <EnsemblePIV config={config} updateConfig={updateConfig} onGoToSetup={goToSetup} />
                </TabsContent>

                <TabsContent value="results">
                  <VectorViewer config={config} />
                </TabsContent>

                {/* <TabsContent value="viewer">
                  <ImagePairViewer config={config} />
                </TabsContent> */}

                <TabsContent value="video">
                  <VideoMaker config={config} />
                </TabsContent>

              </Tabs>
              </SelfCalibrationProvider>
              </RunFactsProvider>
              </SourceFillProvider>
              </CameraIdentityProvider>
            </div>
          </div>
      )}
      </CalibrationJobProvider>
      </PivJobProvider>
      </PairCountProvider>
        )}

      {/* Validation warning dialog */}
      <AlertDialog open={showValidationWarning} onOpenChange={setShowValidationWarning}>
        <AlertDialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>Image Path Validation Failed</AlertDialogTitle>
            <AlertDialogDescription className="space-y-3">
              <p>The configured image paths and patterns could not be validated.</p>
              {pathValidation.error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-md">
                  <p className="text-sm text-red-800 font-mono break-words">
                    {pathValidation.error}
                  </p>
                </div>
              )}
              <p className="text-sm">
                Do you want to continue anyway? It's recommended to fix the path configuration before proceeding.
              </p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col sm:flex-row gap-2">
            <AlertDialogCancel onClick={cancelNavigation} className="m-0">
              Stay and Fix Configuration
            </AlertDialogCancel>
            <AlertDialogAction onClick={confirmNavigationWithErrors}>
              Continue Anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}