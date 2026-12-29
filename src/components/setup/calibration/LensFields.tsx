"use client";

import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DISTORTION_MODELS, type DistortionModel, loaded } from "@/hooks/calibration/shared";
import type { CalibrationCore } from "@/hooks/calibration/useCalibrationCore";

const LENS_TEXT: Record<DistortionModel, string> = {
  full: "Full (k1, k2, p1, p2)",
  simple: "Simple (k1)",
  none: "None",
};

/** A pinhole's lens distortion, and for a full lens fitted to few views whether k2 is held. */
export function LensFields({ core, idPrefix, showFixK2 }: { core: CalibrationCore; idPrefix: string; showFixK2: boolean }) {
  const lens = loaded(core.distortionModel, "fit.distortion_model");
  return (
    <>
      <div className="max-w-md">
        <Label htmlFor={`${idPrefix}-lens`} className="text-sm font-medium">Lens distortion</Label>
        <Select value={lens} onValueChange={(v) => core.setDistortionModel(v as DistortionModel)}>
          <SelectTrigger id={`${idPrefix}-lens`}><SelectValue /></SelectTrigger>
          <SelectContent>
            {DISTORTION_MODELS.map((m) => <SelectItem key={m} value={m}>{LENS_TEXT[m]}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {showFixK2 && lens === "full" && (
        <div className="flex items-center gap-2">
          <Switch id={`${idPrefix}-fix-k2`} checked={loaded(core.fixK2, "fit.fix_k2")} onCheckedChange={core.setFixK2} />
          <Label htmlFor={`${idPrefix}-fix-k2`} className="text-sm">Hold k2 at 0 (the r⁴ radial distortion term)</Label>
        </div>
      )}
    </>
  );
}
