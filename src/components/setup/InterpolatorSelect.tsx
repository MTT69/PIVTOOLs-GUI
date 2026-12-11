import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { INTERPOLATORS, type Interpolator } from "@/hooks/calibration/shared";

/** The name shown for each of the settings file's `rig.interpolator` choices. */
const LABEL: Record<Interpolator, string> = { linear: "Linear", cubic: "Cubic", lanczos: "Lanczos" };

/**
 * Stereo 3C reconstruction resample kernel (`rig.interpolator`): how both cameras'
 * displacement fields are resampled onto the regular world grid. Blank until the settings
 * file loads.
 */
export function InterpolatorSelect({
  value,
  onValueChange,
  disabled,
}: {
  value: Interpolator | null;
  onValueChange: (v: Interpolator) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground whitespace-nowrap" title="Resample kernel for 3C reconstruction">
        Interpolation
      </span>
      <Select value={value ?? undefined} onValueChange={(v) => onValueChange(v as Interpolator)} disabled={disabled}>
        <SelectTrigger className="w-[120px]">
          <SelectValue placeholder="loading" />
        </SelectTrigger>
        <SelectContent>
          {INTERPOLATORS.map((k) => <SelectItem key={k} value={k}>{LABEL[k]}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
