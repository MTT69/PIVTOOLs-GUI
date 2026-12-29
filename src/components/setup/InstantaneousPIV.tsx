"use client";

import { useState, useCallback } from "react";
import { Card, CardHeader, CardContent, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { X, Plus, ChevronUp, ChevronDown, Save, Settings, ChevronRight, Cpu, HardDrive, Filter, CheckCircle, Sliders } from "lucide-react";
import { useInstantaneousPivConfig } from "@/hooks/useInstantaneousPivConfig";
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

interface InstantaneousPIVProps {
  config: any;
  updateConfig: (path: string[], value: any) => void;
  /** Open the Setup tab, where the cameras to process are chosen. */
  onGoToSetup: () => void;
}

export default function InstantaneousPIV({ config, updateConfig, onGoToSetup }: InstantaneousPIVProps) {
  const { passes, passErrors, addPass, removePass, movePass, updatePassField, toggleStore } =
    useInstantaneousPivConfig(config.instantaneous_piv, updateConfig);

  const { updateConfig: updateConfigBackend } = useConfigUpdate();

  // Valid FFT window sizes (served by backend; codelet engine only supports these)
  const { sizes: fftSizes } = useFftSizes();

  // Collapsible sections state
  const [performanceOpen, setPerformanceOpen] = useState(false);
  const [outlierOpen, setOutlierOpen] = useState(false);
  const [infillingOpen, setInfillingOpen] = useState(false);
  const [peakFinderOpen, setPeakFinderOpen] = useState(false);
  const [predictorOpen, setPredictorOpen] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);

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

  const numPeaks = useNumberField({
    value: config.instantaneous_piv.num_peaks,
    rule: WHOLE_NUMBER,
    onCommit: (val) => updateConfigValue(['instantaneous_piv', 'num_peaks'], val),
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
          <CardTitle>Instantaneous PIV</CardTitle>
          <CardDescription>Configure processing passes and select cameras</CardDescription>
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
              <p className="text-sm text-muted-foreground">Configure passes and toggle which to store (final pass always stored)</p>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={addPass}><Plus className="h-4 w-4 mr-1" /> Add Pass</Button>
            </div>
          </div>

          <div className="grid grid-cols-12 gap-x-2 text-xs font-semibold text-muted-foreground px-2">
            <div className="col-span-2">Window X</div>
            <div className="col-span-2">Window Y</div>
            <div className="col-span-2">Overlap %</div>
            <div className="col-span-1 text-center">Store</div>
            <div className="col-span-3 text-center">Actions</div>
            <div className="col-span-2 text-right">Pass #</div>
          </div>
          
          <div className="space-y-2">
            {passes.map((p, i) => {
              const isLastPass = i === passes.length - 1;
              return (
                <div key={i} className="grid grid-cols-12 gap-x-2 items-start bg-gray-50 p-2 rounded-md">
                  <div className="col-span-2">
                    <WindowSizeSelect value={p.windowX} sizes={fftSizes} onChange={v => updatePassField(i, 'windowX', v)} />
                    <FieldError error={passErrors?.[i]?.windowX} />
                  </div>
                  <div className="col-span-2">
                    <WindowSizeSelect value={p.windowY} sizes={fftSizes} onChange={v => updatePassField(i, 'windowY', v)} />
                    <FieldError error={passErrors?.[i]?.windowY} />
                  </div>
                  <div className="col-span-2">
                    <Input
                      type="text"
                      inputMode="decimal"
                      value={p.overlap}
                      aria-invalid={passErrors?.[i]?.overlap !== undefined}
                      className={cn(passErrors?.[i]?.overlap && "border-red-500")}
                      onChange={e => updatePassField(i, 'overlap', e.target.value)}
                    />
                    <FieldError error={passErrors?.[i]?.overlap} />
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
                  <div className="col-span-3 flex justify-center gap-1">
                    <Button variant="ghost" size="icon" onClick={() => movePass(i, -1)} disabled={i === 0}><ChevronUp className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" onClick={() => movePass(i, 1)} disabled={i === passes.length - 1}><ChevronDown className="h-4 w-4" /></Button>
                    <Button variant="ghost" size="icon" onClick={() => removePass(i)} disabled={passes.length <= 1}><X className="h-4 w-4 text-red-500" /></Button>
                  </div>
                  <div className="col-span-2 text-sm font-medium text-muted-foreground text-right">Pass {i + 1}</div>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-gray-500 pt-2">
            {passErrors ? "Not saved: correct the field marked in red." : "Changes are saved automatically."}
          </p>
        </CardContent>
      </Card>

      {/* Advanced Settings Card */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Settings className="h-5 w-5" />
            Advanced PIV Settings
          </CardTitle>
          <CardDescription>Performance tuning, outlier detection, infilling, and peak finding</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          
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
                <PerformanceSettings config={config} updateConfigValue={updateConfigValue} />
              </div>
            )}
          </div>

          {/* Preprocessing: gain normalisation */}
          <div className="p-4 bg-gray-50 rounded-lg">
            <GainNormalisationToggle config={config} updateConfigValue={updateConfigValue} />
          </div>

          {/* Peak Finder Settings */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setPeakFinderOpen(!peakFinderOpen)}>
              <span className="flex items-center gap-2">
                <CheckCircle className="h-4 w-4" />
                Peak Finding Method
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${peakFinderOpen ? 'rotate-90' : ''}`} />
            </Button>
            {peakFinderOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <div className="space-y-2">
                  <Label htmlFor="peak-finder">Peak Finder Algorithm</Label>
                  <Select
                    value={config.instantaneous_piv.peak_finder}
                    onValueChange={(value) => updateConfigValue(['instantaneous_piv', 'peak_finder'], value)}
                  >
                    <SelectTrigger id="peak-finder">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="gauss3">Gaussian 3-parameter</SelectItem>
                      <SelectItem value="gauss4">Gaussian 4-parameter</SelectItem>
                      <SelectItem value="gauss5">Gaussian 5-parameter</SelectItem>
                      <SelectItem value="gauss6">Gaussian 6-parameter</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Subpixel peak detection method. Higher parameter counts provide better accuracy but slower processing.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Predictor & Peak Settings */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setPredictorOpen(!predictorOpen)}>
              <span className="flex items-center gap-2">
                <Sliders className="h-4 w-4" />
                Predictor & Peak Settings
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${predictorOpen ? 'rotate-90' : ''}`} />
            </Button>
            {predictorOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">Predictor Smoothing</Label>
                    <Button
                      variant={config.instantaneous_piv.predictor_smoothing ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['instantaneous_piv', 'predictor_smoothing'], !config.instantaneous_piv.predictor_smoothing)}
                    >
                      {config.instantaneous_piv.predictor_smoothing ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Gaussian-smooth the predictor field between multi-pass iterations. Reduces noise but blurs velocity gradients near walls. Recommended for instantaneous PIV where single-pair noise is significant.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label className="text-sm">Image Warp Interpolation</Label>
                  <Select
                    value={config.instantaneous_piv.image_warp_interpolation}
                    onValueChange={(value) => updateConfigValue(['instantaneous_piv', 'image_warp_interpolation'], value)}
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
                    Interpolation kernel for image warping during predictor-corrector passes. Lanczos-4 (default) keeps the warp bias at or below 0.003 px for 2–5 px particles and costs about 4–7 % run time. Cubic biases vectors by 0.04–0.09 px for 3–10 px particles.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">Secondary Peak Detection</Label>
                    <Button
                      variant={config?.instantaneous_piv?.secondary_peak ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['instantaneous_piv', 'secondary_peak'], !config?.instantaneous_piv?.secondary_peak)}
                    >
                      {config?.instantaneous_piv?.secondary_peak ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Extract the second-highest correlation peak per window. Useful for detecting reverse flow or regions with multiple particle populations.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="num-peaks">Number of Peaks</Label>
                  <NumberInput id="num-peaks" field={numPeaks} />
                  <p className="text-xs text-muted-foreground">
                    Number of correlation peaks to detect per interrogation window. Usually 1; increase for multi-peak analysis.
                  </p>
                </div>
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
                <OutlierDetectionSettings config={config} updateConfigValue={updateConfigValue} />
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
                <InfillingSettings config={config} updateConfigValue={updateConfigValue} />
              </div>
            )}
          </div>

          {/* Output Settings */}
          <div>
            <Button variant="outline" className="w-full justify-between" onClick={() => setOutputOpen(!outputOpen)}>
              <span className="flex items-center gap-2">
                <Save className="h-4 w-4" />
                Output Settings
              </span>
              <ChevronRight className={`h-4 w-4 transition-transform ${outputOpen ? 'rotate-90' : ''}`} />
            </Button>
            {outputOpen && (
              <div className="mt-4 space-y-4 p-4 bg-gray-50 rounded-lg">
                <div className="space-y-2">
                  <Label className="text-sm">Save Mode</Label>
                  <Select
                    value={config.instantaneous_piv.save_mode}
                    onValueChange={(value) => updateConfigValue(['instantaneous_piv', 'save_mode'], value)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="full">Full (all fields)</SelectItem>
                      <SelectItem value="minimal">Minimal (ux, uy, mask only)</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    Full saves all 13 fields per pass (including nan_reason invalidation codes). Minimal saves only ux, uy, and mask — sufficient for calibration, statistics, and most post-processing. Minimal is significantly faster.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">File Compression</Label>
                    <Button
                      variant={config.instantaneous_piv.save_compression ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['instantaneous_piv', 'save_compression'], !config.instantaneous_piv.save_compression)}
                    >
                      {config.instantaneous_piv.save_compression ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Zlib compression reduces file size but adds CPU overhead per frame. Disable for faster saves when disk space is not a concern.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label className="text-sm">Correlation-Plane Dump (debug)</Label>
                    <Button
                      variant={config.instantaneous_piv.dump_correlation_planes ? "default" : "outline"}
                      size="sm"
                      onClick={() => updateConfigValue(['instantaneous_piv', 'dump_correlation_planes'], !config.instantaneous_piv.dump_correlation_planes)}
                    >
                      {config.instantaneous_piv.dump_correlation_planes ? "Enabled" : "Disabled"}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Debug only: dumps every pair&apos;s correlation planes to debug_corr_planes/*.npz next to the .mat files, for inspection with manual_tools/inspect_corr_planes.py. Large output — gigabytes on a full run; restrict the dataset to the pair(s) of interest. CPU backend only.
                  </p>
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* PIV Runner */}
      <RunPIV config={config} mode="instantaneous" />

      <ConvertCard config={config} updateConfig={updateConfig} type="instantaneous" />
    </div>
  );
}