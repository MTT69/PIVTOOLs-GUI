'use client';

import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { useRunFacts } from '@/contexts/RunFactsContext';
import { useNumberField } from '@/hooks/useNumberField';
import { saveErrorText } from '@/lib/api';
import { everydayTime, TIME_STEP_RULE, type RunFacts } from '@/lib/runFacts';

/**
 * One run's time between its two images, in seconds. Saved beside the run's raw images when
 * the box is left. A recording that carries its own shows it and cannot be edited.
 * `run` is null for a row not saved yet.
 */
export function TimeStepField({ run, row }: { run: RunFacts | null; row: number }) {
  const { saveTimeStep } = useRunFacts();
  const [saveError, setSaveError] = useState<string | null>(null);
  const field = useNumberField({
    value: run?.dt_s,
    rule: TIME_STEP_RULE,
    onCommit: async (dtS) => {
      if (run === null || dtS === run.dt_s) return true;
      try {
        await saveTimeStep([run.index], dtS);
        setSaveError(null);
        return true;
      } catch (e) {
        setSaveError(saveErrorText(e));
        return false;
      }
    },
  });
  const recorded = run?.dt_origin === 'recording';
  const error = field.error ?? saveError ?? run?.error ?? null;
  return (
    <div className="min-w-0">
      <Input
        inputMode="decimal"
        value={field.value}
        onChange={field.onChange}
        onFocus={field.onFocus}
        onBlur={field.onBlur}
        disabled={run === null || recorded || run.error !== null}
        placeholder="e.g. 5e-6"
        aria-label={`Time between images of dataset ${row}, in seconds`}
        aria-invalid={error !== null}
      />
      {error !== null ? (
        <p role="alert" className="mt-1 text-xs text-red-600 whitespace-pre-wrap break-words">{error}</p>
      ) : run !== null && run.dt_s !== null ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {everydayTime(run.dt_s)}{recorded && ', from the recording'}
        </p>
      ) : null}
    </div>
  );
}
