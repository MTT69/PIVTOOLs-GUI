import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { INTERPOLATORS, type Interpolator } from "@/hooks/calibration/shared";

/** The name shown for each kernel. */
export const INTERPOLATOR_LABEL: Record<Interpolator, string> = { cubic: "Cubic", lanczos3: "Lanczos-3", lanczos4: "Lanczos-4" };

/** Which kernel reads vectors or images between their points; `title` says which. Blank until its value loads. */
export function InterpolatorSelect({
  title,
  value,
  onValueChange,
  disabled,
}: {
  title: string;
  value: Interpolator | null;
  onValueChange: (v: Interpolator) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-xs text-muted-foreground whitespace-nowrap" title={title}>
        Interpolation
      </span>
      <Select value={value ?? undefined} onValueChange={(v) => onValueChange(v as Interpolator)} disabled={disabled}>
        <SelectTrigger className="w-[120px]" aria-label="Interpolation">
          <SelectValue placeholder="loading" />
        </SelectTrigger>
        <SelectContent>
          {INTERPOLATORS.map((k) => <SelectItem key={k} value={k}>{INTERPOLATOR_LABEL[k]}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}
