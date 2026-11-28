"use client";

import { useState, useEffect, useRef, memo } from "react";
import type { UpdateConfigValue } from "@/hooks/useConfigUpdate";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useNumberField } from "@/hooks/useNumberField";
import { ANY_NUMBER, WHOLE_NUMBER, parseNumberField } from "@/lib/numberField";
import { MEMORY_UNITS, splitMemoryLimit } from "@/lib/memoryLimit";
import { FieldError, NumberInput } from "@/components/shared/NumberField";
import { cn } from "@/lib/utils";

/** `post_processing_workers`: a whole number, or blank for automatic (saved as null). */
const WORKERS_OR_AUTO = { kind: 'integer', blank: 'null' } as const;

interface PerformanceSettingsProps {
  config: any;
  updateConfigValue: UpdateConfigValue;
}

const PerformanceSettings = memo(function PerformanceSettings({
  config,
  updateConfigValue,
}: PerformanceSettingsProps) {
  // Numeric inputs with local buffering to prevent sticky value reversion
  const ompThreads = useNumberField({
    value: config.processing.omp_threads,
    rule: WHOLE_NUMBER,
    onCommit: (val) => updateConfigValue(['processing', 'omp_threads'], val),
  });

  const daskWorkers = useNumberField({
    value: config.processing.dask_workers_per_node,
    rule: WHOLE_NUMBER,
    onCommit: (val) => updateConfigValue(['processing', 'dask_workers_per_node'], val),
  });

  const daskMaxInFlight = useNumberField({
    value: config.processing.dask_max_in_flight_per_worker,
    rule: WHOLE_NUMBER,
    onCommit: (val) => updateConfigValue(['processing', 'dask_max_in_flight_per_worker'], val),
  });

  const batchSize = useNumberField({
    value: config.batches.size,
    rule: WHOLE_NUMBER,
    onCommit: (val) => updateConfigValue(['batches', 'size'], val),
  });

  const ppWorkers = useNumberField({
    value: config.processing.post_processing_workers,
    rule: WORKERS_OR_AUTO,
    onCommit: (val) => updateConfigValue(['processing', 'post_processing_workers'], val),
  });

  // Memory per worker: the amount as typed and the unit, shown as stored (a unit the select
  // does not list, such as GiB, is kept and offered).
  const stored = splitMemoryLimit(config.processing.dask_memory_limit);
  const [memoryAmount, setMemoryAmount] = useState<string>(stored.amount);
  const [memoryUnit, setMemoryUnit] = useState<string>(stored.unit);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [isEditingMemory, setIsEditingMemory] = useState(false);
  // The saved limit when a save answers, for putting a refused one back.
  const savedMemoryLimitRef = useRef(config.processing.dask_memory_limit);
  savedMemoryLimitRef.current = config.processing.dask_memory_limit;
  const unitOptions: string[] = (MEMORY_UNITS as readonly string[]).includes(stored.unit)
    ? [...MEMORY_UNITS]
    : [...MEMORY_UNITS, stored.unit];

  useEffect(() => {
    if (isEditingMemory) return;
    const { amount, unit } = splitMemoryLimit(config.processing.dask_memory_limit);
    setMemoryAmount(amount);
    setMemoryUnit(unit);
    setMemoryError(null);
  }, [config.processing.dask_memory_limit, isEditingMemory]);

  /**
   * Save amount + unit, or show the amount's error and save nothing. A refused save puts both
   * back to the saved limit (its toast says why), so a later edit never re-posts the refused one.
   */
  const saveMemory = async (amountText: string, unit: string) => {
    const parsed = parseNumberField(amountText, ANY_NUMBER);
    if (!parsed.ok) {
      setMemoryError(parsed.error);
      return;
    }
    setMemoryError(null);
    const saved = await updateConfigValue(['processing', 'dask_memory_limit'], `${amountText.trim()}${unit}`);
    if (!saved) {
      const { amount, unit: savedUnit } = splitMemoryLimit(savedMemoryLimitRef.current);
      setMemoryAmount(amount);
      setMemoryUnit(savedUnit);
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="space-y-2">
        <Label htmlFor="omp-threads">Threads (OMP)</Label>
        <NumberInput id="omp-threads" field={ompThreads} />
        <p className="text-xs text-muted-foreground">OpenMP threads for parallel processing</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="dask-workers">Dask Workers</Label>
        <NumberInput id="dask-workers" field={daskWorkers} />
        <p className="text-xs text-muted-foreground">Number of Dask workers per node</p>
      </div>

      <div className="space-y-2">
        <Label>Memory per Worker</Label>
        <div className="flex gap-2">
          <Input
            type="text"
            inputMode="decimal"
            value={memoryAmount}
            aria-invalid={memoryError !== null}
            onChange={(e) => {
              setMemoryAmount(e.target.value);
              setMemoryError(null);
            }}
            onFocus={() => setIsEditingMemory(true)}
            onBlur={() => {
              setIsEditingMemory(false);
              void saveMemory(memoryAmount, memoryUnit);
            }}
            className={cn("flex-1", memoryError && "border-red-500")}
          />
          <Select
            value={memoryUnit}
            onValueChange={(value) => {
              setMemoryUnit(value);
              void saveMemory(memoryAmount, value);
            }}
          >
            <SelectTrigger className="w-20">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {unitOptions.map((u) => (
                <SelectItem key={u} value={u}>{u}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <FieldError error={memoryError} />
        <p className="text-xs text-muted-foreground">Memory limit per worker</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="dask-max-in-flight">Max Tasks per Worker</Label>
        <NumberInput id="dask-max-in-flight" field={daskMaxInFlight} />
        <p className="text-xs text-muted-foreground">Max concurrent tasks queued per Dask worker. Higher values improve I/O pipelining on HPC with fast storage (try 4-6).</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="batch-size">Batch Size</Label>
        <NumberInput id="batch-size" field={batchSize} />
        <p className="text-xs text-muted-foreground">Number of image pairs per processing batch. Controls memory usage and I/O pipelining.</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="post-processing-workers">Post-Processing Workers</Label>
        <NumberInput id="post-processing-workers" field={ppWorkers} placeholder="auto" />
        <p className="text-xs text-muted-foreground">Max parallel workers for calibration, statistics, transforms, and merging. Leave empty for auto (min of CPU count and 16).</p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>Open Dask Dashboard</Label>
          <Button
            variant={(config.processing.open_dashboard) ? "default" : "outline"}
            size="sm"
            onClick={() => updateConfigValue(['processing', 'open_dashboard'], !config.processing.open_dashboard)}
          >
            {config.processing.open_dashboard ? "Enabled" : "Disabled"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Auto-open the Dask performance dashboard in your browser when processing starts.</p>
      </div>

      {/* Dask Nanny */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>Worker Nanny</Label>
          <Button
            variant={config.processing.dask_nanny ? "default" : "outline"}
            size="sm"
            onClick={() => updateConfigValue(['processing', 'dask_nanny'], !config.processing.dask_nanny)}
          >
            {config.processing.dask_nanny ? "Enabled" : "Disabled"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">Monitor worker processes via nanny. Captures exit codes and crash reasons. Disable if nanny causes issues with C library cleanup.</p>
      </div>
    </div>
  );
});

export default PerformanceSettings;
