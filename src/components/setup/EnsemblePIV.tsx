"use client";

import { useState, useCallback } from "react";
import { Card, CardHeader, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { X, Plus, ChevronUp, ChevronDown, Save, Settings, ChevronRight, Cpu, HardDrive, Filter, Sliders, Crosshair } from "lucide-react";
import { useEnsemblePivConfig } from "@/hooks/useEnsemblePivConfig";
import { useConfigUpdate, type UpdateConfigValue } from "@/hooks/useConfigUpdate";
import { clearSaveError, toastSaveError } from "@/lib/saveErrorToast";
import { useFftSizes } from "@/hooks/useFftSizes";
import { WindowSizeSelect } from "./WindowSizeSelect";
import ImagePairViewer from "@/components/viewer/ImagePairViewer";
import RunPIV from "./RunPIV";
import ConvertCard from "./ConvertCard";
import OutlierDetectionSettings from "@/components/shared/OutlierDetectionSettings";
import InfillingSettings from "@/components/shared/InfillingSettings";
import PerformanceSettings from "@/components/shared/PerformanceSettings";
import GainNormalisationToggle from "@/components/shared/GainNormalisationToggle";
import FilterPicturesToggle from "@/components/shared/FilterPicturesToggle";
import CameraSelectionSummary from "@/components/shared/CameraSelectionSummary";
import { useNumberField } from "@/hooks/useNumberField";
import { WHOLE_NUMBER } from "@/lib/numberField";
import { FieldError, NumberInput } from "@/components/shared/NumberField";
import { cn } from "@/lib/utils";

interface EnsemblePIVProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  /** Open the Setup tab, where the cameras to process are chosen. */
  onGoToSetup: () => void;
}

export default function EnsemblePIV({ config, updateConfig, onGoToSetup }: EnsemblePIVProps) {
  const {
    passes,
    fieldErrors,
    addPass,
    removePass,
    movePass,
    updatePassField,
    toggleStore,
    sumWindow,
    updateSumWindow,
    storePlanes,
    toggleStorePlanes,
    saveDiagnostics,
    toggleSaveDiagnostics,
    resumeFromPass,
    updateResumeFromPass,
    hasSinglePass
  } = useEnsemblePivConfig(config.ensemble_piv, updateConfig);

  const { updateConfig: updateConfigBackend } = useConfigUpdate();

  // Valid FFT window sizes (served by backend; codelet engine only supports these)
  const { sizes: fftSizes, singleModeSizes, singleModeError } = useFftSizes();

  // Collapsible sections state
  const [performanceOpen, setPerformanceOpen] = useState(false);
  const [outlierOpen, setOutlierOpen] = useState(false);
  const [infillingOpen, setInfillingOpen] = useState(false);
  const [ensembleOptionsOpen, setEnsembleOptionsOpen] = useState(false);
  const [predictorSettingsOpen, setPredictorSettingsOpen] = useState(false);
  const [correlationFittingOpen, setCorrelationFittingOpen] = useState(false);

  // Helper function to update config - memoized to prevent re-renders
  const updateConfigValue: UpdateConfigValue = useCallback(async (path: string[], value: unknown) => {
    const pathParts = [...path];
    const payload: any = {};
    let current = payload;

    for (let i = 0; i < pathParts.length - 1; i++) {
      current[pathParts[i]] = {};
      current = current[pathParts[i]];
    }
    current[pathParts[pathParts.length - 1]] = value;

    const result = await updateConfigBackend(payload);
    const setting = path.join('.');

    if (!result.success) {
      toastSaveError(setting, result.error);
      return false;
    }
    clearSaveError(setting);
    updateConfig(path, value);
    return true;
  }, [updateConfigBackend, updateConfig]);

  // sum_fitting_window is (height, width)
  const sumFitHeight = useNumberField({
    value: config.ensemble_piv.sum_fitting_window[0],
    rule: WHOLE_NUMBER,
    onCommit: (val) => {
      const current = config.ensemble_piv.sum_fitting_window;
      return updateConfigValue(['ensemble_piv', 'sum_fitting_window'], [val, current[1]]);
    },
  });

  const sumFitWidth = useNumberField({
    value: config.ensemble_piv.sum_fitting_window[1],
    rule: WHOLE_NUMBER,
    onCommit: (val) => {
      const current = config.ensemble_piv.sum_fitting_window;
      return updateConfigValue(['ensemble_piv', 'sum_fitting_window'], [current[0], val]);
    },
  });

  return (
    <div className="space-y-6">
      {/* Image Pre-Processing & Viewer */}
      <ImagePairViewer
        backendUrl="/backend"
        config={config}
        updateConfig={updateConfig}
        filterSettings={<FilterPicturesToggle config={config} updateConfigValue={updateConfigValue} />}
      />

      <Card>
        <CardHeader>
          <CardTitle>Ensemble PIV</CardTitle>
          <CardDescription>Configure ensemble processing passes and select cameras</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Camera Selection */}
          <CameraSelectionSummary
            cameraNumbers={config.paths.camera_numbers}
            cameraCount={config.paths.camera_count}
            onGoToSetup={onGoToSetup}
          />

          <div className="flex items-center gap-4 flex-wrap mb-6">
            <div className="flex items-center gap-3">
              <p className="text-sm text-muted-foreground">Configure passes, set type (std/single), and toggle which to store</p>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={addPass}><Plus className="h-4 w-4 mr-1" /> Add Pass</Button>
            </div>
          </div>

          <div className="grid grid-cols-12 gap-x-2 text-xs font-semibold text-muted-foreground px-2">
            <div className="col-span-2">Window X</div>
            <div className="col-span-2">Window Y</div>
            <div className="col-span-2">Overlap %</div>
            <div className="col-span-2">Type</div>
            <div className="col-span-1 text-center">Store</div>
            <div className="col-span-2 text-center">Actions</div>
            <div className="col-span-1 text-right">Pass #</div>
          </div>

          <div className="space-y-2">
            {passes.map((p, i) => {
              const isLastPass = i === passes.length - 1;
              return (
                <div key={i} className="grid grid-cols-12 gap-x-2 items-center bg-gray-50 p-2 rounded-md">
                  {/* Single passes admit the small Frame-A sizes (4, 6): their
                      window_size is the Frame-A mask support, not an FFT length
                      (the FFT runs at sum_window). Std passes stay FFT-only. */}
                  <div className="col-span-2">
                    <WindowSizeSelect
                      value={p.windowX}
                      sizes={p.type === 'single' ? singleModeSizes : fftSizes}
                      onChange={v => updatePassField(i, 'windowX', v)}
                    />
                    <FieldError error={fieldErrors?.passes?.[i]?.windowX} />
                  </div>
                  <div className="col-span-2">
                    <WindowSizeSelect
                      value={p.windowY}
                      sizes={p.type === 'single' ? singleModeSizes : fftSizes}
                      onChange={v => updatePassField(i, 'windowY', v)}
                    />
                    <FieldError error={fieldErrors?.passes?.[i]?.windowY} />
                  </div>
                  <div className="col-span-2">
                    <Input
                      type="text"
                      inputMode="decimal"
                      value={p.overlap}
                      aria-invalid={fieldErrors?.passes?.[i]?.overlap !== undefined}
                      className={cn(fieldErrors?.passes?.[i]?.overlap && "border-red-500")}
                      onChange={e => updatePassField(i, 'overlap', e.target.value)}
                    />
                    <FieldError error={fieldErrors?.passes?.[i]?.overlap} />
                  </div>
                  <div className="col-span-2">
                    <Select
                      value={p.type}
                      onValueChange={(value: 'std' | 'single') => updatePassField(i, 'type', value)}
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="std">Standard</SelectItem>
                        <SelectItem value="single">Single</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="col-span-1 flex justify-center">
                    <Button
                      variant={p.store ? "default" : "outline"}
                      size="sm"
                      onClick={() => toggleStore(i)}
                      disabled={isLastPass}
                      className="h-8 px-2"
                      title={isLastPass ? "Final pass always stored" : p.store ? "Click to disable storing" : "Click to enable storing"}
                    >
                      <Save className="h-3 w-3" />
                    </Button>
                  </div>
                  <div className="col-span-2 flex justify-center gap-1">
                    <Button variant="ghost" size="icon" onClick={() => movePass(i, -1)} disabled={i === 0}><ChevronUp className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" onClick={() => movePass(i, 1)} disabled={i === passes.length - 1}><ChevronDown className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" onClick={() => removePass(i)} disabled={passes.length <= 1}><X className="h-4 w-4 text-red-500" /></Button>
                  </div>
                  <div className="col-span-1 text-sm font-medium text-muted-foreground text-right">Pass {i + 1}</div>
                </div>
              );
            })}
          </div>

          {/* Sum Window - shown when any pass has type 'single' */}
          {hasSinglePass && (
            <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg space-y-4">
              {/* Make a stale backend visible: without single_mode_sizes the
                  Frame-A dropdown is empty and the reason is otherwise invisible. */}
              {singleModeError && (
                <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">
                  {singleModeError}
                </p>
              )}
              <div>
                <Label className="text-sm font-semibold text-blue-800">Sum Window (for single-type passes)</Label>
                <p className="text-xs text-blue-600 mb-2">
                  Defines the interrogation window used for summing correlation planes in single-type passes.
                </p>
                <div className="grid grid-cols-2 gap-4 mt-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Width (X)</Label>
                    <WindowSizeSelect
                      value={sumWindow[0]}
                      sizes={fftSizes}
                      onChange={v => updateSumWindow(0, v)}
                      className="h-8"
                    />
                    <FieldError error={fieldErrors?.sumWindow[0]} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Height (Y)</Label>
                    <WindowSizeSelect
                      value={sumWindow[1]}
                      sizes={fftSizes}
                      onChange={v => updateSumWindow(1, v)}
                      className="h-8"
                    />
                    <FieldError error={fieldErrors?.sumWindow[1]} />
                  </div>
                </div>
              </div>

              <div className="border-t border-blue-200 pt-3">
                <div className="flex items-center justify-between mb-1">
                  <Label className="text-sm font-semibold text-blue-800">Sum Fitting Window</Label>
                  <Button
                    variant={config.ensemble_piv.sum_fitting_window_enabled ? "default" : "outline"}
                    size="sm"
                    onClick={() => updateConfigValue(['ensemble_piv', 'sum_fitting_window_enabled'], !config.ensemble_piv.sum_fitting_window_enabled)}
                  >
                    {config.ensemble_piv.sum_fitting_window_enabled ? "Enabled" : "Disabled"}
                  </Button>
                </div>
                <p className="text-xs text-blue-600 mb-2">
                  Extract a central sub-region from the summed correlation plane before peak fitting. Reduces memory and speeds up fitting.
                </p>
                {config.ensemble_piv.sum_fitting_window_enabled && (
                  /* Displayed X-then-Y to match the pass table and Sum Window above;
                     storage stays backend-native [height, width] = [Y, X]. */
                  <div className="grid grid-cols-2 gap-4 mt-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Width (X)</Label>
                      <NumberInput field={sumFitWidth} className="h-8" />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Height (Y)</Label>
                      <NumberInput field={sumFitHeight} className="h-8" />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <p className="text-xs text-gray-500 pt-2">
            {fieldErrors ? "Not saved: correct the field marked in red." : "Changes are saved automatically."}
          </p>
        </CardContent>
      </Card>

      {/* Advanced Settings Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5" />
            Advanced Ensemble Settings
          </CardTitle>
          <CardDescription>Ensemble options, performance tuning, outlier detection, and infilling</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">

          {/* Ensemble-specific Options */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setEnsembleOptionsOpen(!ensembleOptionsOpen)}>
              <span className="flex items-center gap-2">
                <Settings className="h-4 w-4" />
                Ensemble Options
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${ensembleOptionsOpen ? 'rotate-90' : ''}`} />
            </Button>
            {ensembleOptionsOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-sm">Store Planes</Label>
                      <Button
                        variant={storePlanes ? "default" : "outline"}
                        size="sm"
                        onClick={toggleStorePlanes}
                      >
                        {storePlanes ? "Enabled" : "Disabled"}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">Save intermediate correlation planes</p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-sm">Save Diagnostics</Label>
                      <Button
                        variant={saveDiagnostics ? "default" : "outline"}
                        size="sm"
                        onClick={toggleSaveDiagnostics}
                      >
                        {saveDiagnostics ? "Enabled" : "Disabled"}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">Output diagnostic information</p>
                  </div>

                  <div className="space-y-2">
                    <Label className="text-sm">Resume From Pass</Label>
                    <Input
                      type="text"
                      inputMode="numeric"
                      value={resumeFromPass}
                      aria-invalid={Boolean(fieldErrors?.resumeFromPass)}
                      onChange={e => updateResumeFromPass(e.target.value)}
                      className={cn("h-8", fieldErrors?.resumeFromPass && "border-red-500")}
                      placeholder="0 = fresh start"
                    />
                    <FieldError error={fieldErrors?.resumeFromPass} />
                    <p className="text-xs text-muted-foreground">0 = fresh start, N = resume from pass N</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                  <div className="space-y-2">
                    <Label className="text-sm">Background Subtraction</Label>
                    <Select
                      value={config.ensemble_piv.background_subtraction_method}
                      onValueChange={(value) => {
                        updateConfigValue(['ensemble_piv', 'background_subtraction_method'], value);
                        // Per-pair normalization only composes with pure window_mean:
                        // any ensemble-level background term is built from raw mean
                        // images, inconsistent with normalized sums.
                        if (value !== 'window_mean' && config.ensemble_piv.per_pair_normalization) {
                          updateConfigValue(['ensemble_piv', 'per_pair_normalization'], false);
                        }
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="correlation">Correlation</SelectItem>
                        <SelectItem value="image">Image</SelectItem>
                        <SelectItem value="window_mean">Window Mean</SelectItem>
                        <SelectItem value="correlation+window_mean">Correlation + Window Mean</SelectItem>
                        <SelectItem value="image+window_mean">Image + Window Mean</SelectItem>
                        <SelectItem value="correlation+dc_zero">Correlation + DC Zero</SelectItem>
                        <SelectItem value="image+dc_zero">Image + DC Zero</SelectItem>
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      {"How background is removed before the stresses are fitted. Correlation and Image remove a stationary background such as reflections; Window Mean removes each window's own mean per pair and is robust to brightness fluctuation between pairs. The combined modes do both, and the DC Zero modes are a cheaper alternative for clean or gain-normalised data. See the manual for the formulae and when each applies."}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-sm">Per-Pair Normalization</Label>
                      <Button
                        variant={config.ensemble_piv.per_pair_normalization ? "default" : "outline"}
                        size="sm"
                        disabled={(config.ensemble_piv.background_subtraction_method) !== 'window_mean'}
                        onClick={() => updateConfigValue(['ensemble_piv', 'per_pair_normalization'], !config.ensemble_piv.per_pair_normalization)}
                      >
                        {config.ensemble_piv.per_pair_normalization ? "Enabled" : "Disabled"}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Normalize each pair&apos;s correlation planes by its zero-lag auto energies so every pair carries equal weight to the stress. Requires Window Mean background subtraction (exactly — not the combined modes).
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-sm">Gradient Correction</Label>
                      <Button
                        variant={config?.ensemble_piv?.gradient_correction ? "default" : "outline"}
                        size="sm"
                        onClick={() => updateConfigValue(['ensemble_piv', 'gradient_correction'], !config.ensemble_piv.gradient_correction)}
                      >
                        {config?.ensemble_piv?.gradient_correction ? "Enabled" : "Disabled"}
                      </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Apply velocity gradient correction to Reynolds stress estimates. Important near walls in boundary layer flows where gradients are strong.
                    </p>
                  </div>

                  <GainNormalisationToggle config={config} updateConfigValue={updateConfigValue} />
                </div>
              </div>
            )}
          </div>

          {/* Predictor Settings */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setPredictorSettingsOpen(!predictorSettingsOpen)}>
              <span className="flex items-center gap-2">
                <Sliders className="h-4 w-4" />
                Predictor Settings
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${predictorSettingsOpen ? 'rotate-90' : ''}`} />
            </Button>
            {predictorSettingsOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">Predictor Smoothing</Label>
                    <Button
                      variant={config?.ensemble_piv?.predictor_smoothing ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['ensemble_piv', 'predictor_smoothing'], !config.ensemble_piv.predictor_smoothing)}
                    >
                      {config.ensemble_piv.predictor_smoothing ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Gaussian-smooth the predictor field between passes. For ensemble PIV where the predictor converges over many pairs, smoothing destroys real gradients — leave disabled unless data is very noisy.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">Predictor Rounding</Label>
                    <Button
                      variant={config.ensemble_piv.predictor_rounding ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['ensemble_piv', 'predictor_rounding'], !config.ensemble_piv.predictor_rounding)}
                    >
                      {config.ensemble_piv.predictor_rounding ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Round the predictor to the nearest 2 px so warp shifts are integer per frame — no sub-pixel interpolation, no interpolation attenuation of the noise floor. Costs unremoved sub-pixel shear near strong gradients.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label className="text-sm">Image Warp Interpolation</Label>
                  <Select
                    value={config.ensemble_piv.image_warp_interpolation}
                    onValueChange={(value) => updateConfigValue(['ensemble_piv', 'image_warp_interpolation'], value)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="lanczos4">Lanczos-4 (8×8, default)</SelectItem>
                      <SelectItem value="lanczos3">Lanczos-3 (6×6)</SelectItem>
                      <SelectItem value="cubic">Cubic (4×4)</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Interpolation for image warping. Lanczos-4 (default) keeps the warp bias at or below 0.003 px for 2–5 px particles and costs about 4–7 % run time; cubic biases vectors by 0.04–0.09 px for 3–10 px particles. Predictor-field upscaling between passes is always cubic.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Correlation & Fitting */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setCorrelationFittingOpen(!correlationFittingOpen)}>
              <span className="flex items-center gap-2">
                <Crosshair className="h-4 w-4" />
                Correlation & Fitting
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${correlationFittingOpen ? 'rotate-90' : ''}`} />
            </Button>
            {correlationFittingOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <div className="space-y-2">
                  <Label className="text-sm">Fitter Shape</Label>
                  <Select
                    value={config.ensemble_piv.kspace_shape}
                    onValueChange={(value) => updateConfigValue(['ensemble_piv', 'kspace_shape'], value)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="gaussian">Gaussian (standard)</SelectItem>
                      <SelectItem value="kx4">Gaussian + kx&#8308; (streamwise kurtosis)</SelectItem>
                      <SelectItem value="ky4">Gaussian + ky&#8308; (wall-normal kurtosis)</SelectItem>
                      <SelectItem value="kx4+ky4">Gaussian + kx&#8308; + ky&#8308; (both)</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Shape used to fit the correlation peak. Gaussian is the standard choice. The quartic options absorb non-Gaussian velocity statistics that would otherwise bias the reported stresses, and they cost nothing where the flow is Gaussian, so kx&#8308; + ky&#8308; is the safe pick if you suspect kurtosis. See the manual for how to tell.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label className="text-sm">Noise Floor Model</Label>
                  <Select
                    value={config.ensemble_piv.kspace_floor}
                    onValueChange={(value) => updateConfigValue(['ensemble_piv', 'kspace_floor'], value)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="coloured">Coloured (analytic pipeline floor)</SelectItem>
                      <SelectItem value="flat">Flat (legacy)</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    How the sensor-noise floor is modelled during fitting. Leave on Coloured &mdash; it matches the noise actually reaching the fitter, whereas Flat inflates the wall-normal stresses on noisy data. Flat is kept only for reproducing older runs.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">Envelope Divide</Label>
                    <Button
                      variant={config.ensemble_piv.envelope_divide ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['ensemble_piv', 'envelope_divide'], !config.ensemble_piv.envelope_divide)}
                    >
                      {config.ensemble_piv.envelope_divide ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Divides the correlation planes by the pair-count envelope before fitting. Leave disabled &mdash; this is kept only for reproducing runs made before July 2026.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">Persist Images in RAM</Label>
                    <Button
                      variant={config?.ensemble_piv?.persist_images ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['ensemble_piv', 'persist_images'], !config?.ensemble_piv?.persist_images)}
                    >
                      {config?.ensemble_piv?.persist_images ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Keep all filtered images in worker RAM across passes. Faster on HPC with lots of memory, but uses significantly more RAM.
                  </p>
                </div>

              </div>
            )}
          </div>

          {/* Performance Settings */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setPerformanceOpen(!performanceOpen)}>
              <span className="flex items-center gap-2">
                <Cpu className="h-4 w-4" />
                Performance & Compute Settings
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${performanceOpen ? 'rotate-90' : ''}`} />
            </Button>
            {performanceOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <PerformanceSettings
                  config={config}
                  updateConfigValue={updateConfigValue}
                />
              </div>
            )}
          </div>

          {/* Outlier Detection Settings */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setOutlierOpen(!outlierOpen)}>
              <span className="flex items-center gap-2">
                <Filter className="h-4 w-4" />
                Outlier Detection
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${outlierOpen ? 'rotate-90' : ''}`} />
            </Button>
            {outlierOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <OutlierDetectionSettings
                  config={config}
                  updateConfigValue={updateConfigValue}
                  configPath="ensemble_outlier_detection"
                />
              </div>
            )}
          </div>

          {/* Infilling Settings */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setInfillingOpen(!infillingOpen)}>
              <span className="flex items-center gap-2">
                <HardDrive className="h-4 w-4" />
                Infilling Methods
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${infillingOpen ? 'rotate-90' : ''}`} />
            </Button>
            {infillingOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <InfillingSettings
                  config={config}
                  updateConfigValue={updateConfigValue}
                  configPath="ensemble_infilling"
                />
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* PIV Runner - Simplified for Ensemble */}
      <RunPIV
        config={config}
        mode="ensemble"
        title="Run Ensemble PIV"
      />

      <ConvertCard config={config} updateConfig={updateConfig} type="ensemble" />
    </div>
  );
}
