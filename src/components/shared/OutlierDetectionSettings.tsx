"use client";

import { useState, memo, useRef } from "react";
import type { UpdateConfigValue } from "@/hooks/useConfigUpdate";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { X, Plus } from "lucide-react";
import { errorMessage } from "@/lib/api";
import { fetchEntryDefaults } from "@/lib/configDefaults";
import { ANY_NUMBER, ANY_NUMBER_OR_AUTO, ODD_KERNEL_SIZE, type NumberFieldRule } from "@/lib/numberField";
import { NumberField } from "@/components/shared/NumberField";

interface OutlierDetectionSettingsProps {
  config: any;
  updateConfigValue: UpdateConfigValue;
  configPath?: 'outlier_detection' | 'ensemble_outlier_detection';
}

/** The outlier tests the config schema accepts. */
type OutlierType = 'peak_mag' | 'median_2d' | 'sigma' | 'div_vort';

/** One `methods` entry: its type and that type's parameters (`null` = worked out from the field). */
interface OutlierMethod {
  type: OutlierType;
  [param: string]: number | null | string;
}

/** An `outlier_detection` or `ensemble_outlier_detection` block as the loaded config holds it. */
interface OutlierBlock {
  enabled: boolean;
  methods: OutlierMethod[];
}

/** The test a new entry starts as. */
const NEW_METHOD_TYPE: OutlierType = 'peak_mag';

const TYPE_LABELS: Record<OutlierType, string> = {
  peak_mag: 'Peak Magnitude',
  median_2d: 'Median 2D',
  sigma: 'Sigma (Local Std Dev)',
  div_vort: 'Divergence / Vorticity',
};

interface ParamField {
  key: string;
  label: string;
  rule: NumberFieldRule;
  placeholder?: string;
}

/** The parameters each test shows, in order. Their values (and a new entry's) come from the config. */
const PARAM_FIELDS: Record<OutlierType, ParamField[]> = {
  peak_mag: [{ key: 'threshold', label: 'Threshold', rule: ANY_NUMBER }],
  median_2d: [
    { key: 'epsilon', label: 'Epsilon', rule: ANY_NUMBER },
    { key: 'threshold', label: 'Threshold', rule: ANY_NUMBER },
    { key: 'size', label: 'Window Size (odd)', rule: ODD_KERNEL_SIZE },
  ],
  sigma: [{ key: 'sigma_threshold', label: 'Sigma Threshold', rule: ANY_NUMBER }],
  div_vort: [
    { key: 'div_thresh', label: 'Divergence Threshold', rule: ANY_NUMBER_OR_AUTO, placeholder: 'auto (6 × MAD)' },
    { key: 'vort_thresh', label: 'Vorticity Threshold', rule: ANY_NUMBER_OR_AUTO, placeholder: 'auto (6 × MAD)' },
  ],
};

const OutlierDetectionSettings = memo(function OutlierDetectionSettings({
  config,
  updateConfigValue,
  configPath = 'outlier_detection'
}: OutlierDetectionSettingsProps) {
  const outlierConfig: OutlierBlock = config[configPath];
  const methods = outlierConfig.methods;

  // A new entry or a type change fetches the test's defaults. A failed fetch is shown (under
  // the list for an add, under the entry for a type change) and changes nothing. Every Add
  // adds; of the type changes of one entry only the latest may write. Each writes onto the
  // list as saved when its fetch answers, so an edit made meanwhile is kept.
  const [listError, setListError] = useState<string | null>(null);
  const [typeError, setTypeError] = useState<{ index: number; message: string } | null>(null);
  const typeSeqRef = useRef<Record<number, number>>({});
  const methodsRef = useRef(methods);
  methodsRef.current = methods;

  const saveMethods = (newMethods: OutlierMethod[]) => updateConfigValue([configPath, 'methods'], newMethods);

  const addOutlierMethod = async () => {
    setListError(null);
    try {
      const entry = await fetchEntryDefaults('outlier', NEW_METHOD_TYPE);
      saveMethods([...methodsRef.current, entry as OutlierMethod]);
    } catch (e) {
      setListError(`Could not add a method: ${errorMessage(e)}`);
    }
  };

  const changeType = async (index: number, type: OutlierType) => {
    const seq = (typeSeqRef.current[index] ?? 0) + 1;
    typeSeqRef.current[index] = seq;
    const typeBefore = methods[index].type;
    setTypeError(null);
    try {
      const entry = await fetchEntryDefaults('outlier', type);
      if (seq !== typeSeqRef.current[index]) return;
      const latest = methodsRef.current;
      // A removal or reorder during the fetch put another entry at this position (or none):
      // said under the list, since the entry it was asked of may be gone.
      if (latest[index]?.type !== typeBefore) {
        setListError(`Method ${index + 1} changed while its new type's defaults loaded, so its type was not changed: choose it again`);
        return;
      }
      saveMethods(latest.map((m, i) => (i === index ? (entry as OutlierMethod) : m)));
    } catch (e) {
      if (seq !== typeSeqRef.current[index]) return;
      setTypeError({ index, message: `Could not switch to ${TYPE_LABELS[type]}: ${errorMessage(e)}` });
    }
  };

  const removeOutlierMethod = (index: number) => {
    saveMethods(methods.filter((_, i) => i !== index));
  };

  const updateParam = (index: number, key: string, value: number | null) =>
    saveMethods(methods.map((m, i) => (i === index ? { ...m, [key]: value } : m)));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Label>Enable Outlier Detection</Label>
        <Button
          variant={outlierConfig.enabled ? "default" : "outline"}
          size="sm"
          onClick={() => updateConfigValue([configPath, 'enabled'], !outlierConfig.enabled)}
        >
          {outlierConfig.enabled ? "Enabled" : "Disabled"}
        </Button>
      </div>

      {outlierConfig.enabled && (
        <>
          <div className="flex items-center justify-between">
            <Label className="text-sm font-semibold">Detection Methods</Label>
            <Button variant="outline" size="sm" onClick={() => void addOutlierMethod()}>
              <Plus className="h-3 w-3 mr-1" /> Add Method
            </Button>
          </div>
          {listError && <p className="text-xs text-red-600">{listError}</p>}

          <div className="space-y-3">
            {methods.map((method, i) => (
              <div key={i} className="p-3 bg-white border rounded-lg space-y-3">
                <div className="flex items-center justify-between">
                  <Label className="text-xs font-medium">Method {i + 1}</Label>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeOutlierMethod(i)}
                  >
                    <X className="h-3 w-3 text-red-500" />
                  </Button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Type</Label>
                    <Select
                      value={method.type}
                      onValueChange={(value) => void changeType(i, value as OutlierType)}
                    >
                      <SelectTrigger className="h-8 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(TYPE_LABELS) as OutlierType[]).map((t) => (
                          <SelectItem key={t} value={t}>{TYPE_LABELS[t]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {typeError?.index === i && <p className="text-xs text-red-600">{typeError.message}</p>}
                  </div>

                  {PARAM_FIELDS[method.type].map((field) => (
                    <div key={field.key} className="space-y-1">
                      <Label className="text-xs">{field.label}</Label>
                      <NumberField
                        className="h-8 text-sm"
                        value={method[field.key] as number | null}
                        rule={field.rule}
                        placeholder={field.placeholder}
                        onCommit={(v) => updateParam(i, field.key, v)}
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {methods.length === 0 && (
            <p className="text-xs text-muted-foreground text-center py-2">
              No detection methods configured. Click "Add Method" to add one.
            </p>
          )}
        </>
      )}
    </div>
  );
});

export default OutlierDetectionSettings;
