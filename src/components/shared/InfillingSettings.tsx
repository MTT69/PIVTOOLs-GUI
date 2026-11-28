"use client";

import { useState, memo, useRef } from "react";
import type { UpdateConfigValue } from "@/hooks/useConfigUpdate";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage } from "@/lib/api";
import { fetchEntryDefaults } from "@/lib/configDefaults";
import {
  GRIDDATA_METHODS, INFILL_METHOD_LABELS, KNN_ALGORITHMS, KNN_WEIGHTS, RBF_KERNELS,
  type Choice, type InfillPass, infillPassForMethod, withInfillParameter,
} from "@/lib/infillPass";
import { ANY_NUMBER, ANY_NUMBER_OR_AUTO, WHOLE_NUMBER } from "@/lib/numberField";
import { NumberField } from "@/components/shared/NumberField";

type PassKey = 'mid_pass' | 'final_pass';

/** An `infilling` or `ensemble_infilling` block as the loaded config holds it (always complete). */
interface InfillingBlock {
  mid_pass: InfillPass;
  final_pass: InfillPass & { enabled: boolean };
}

interface InfillingSettingsProps {
  config: any;
  updateConfigValue: UpdateConfigValue;
  configPath?: 'infilling' | 'ensemble_infilling';
}

/** A choice parameter of the pass's method, saved on change. */
function ParamSelect({ label, value, choices, onChange }: {
  label: string;
  value: string;
  choices: ReadonlyArray<Choice>;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="h-8 text-sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

/** The method choice and the parameters that method takes, for one pass. */
function PassMethodFields({ pass, error, onMethod, onParam }: {
  pass: InfillPass;
  error: string | null;
  onMethod: (method: string) => void;
  onParam: (param: string, value: unknown) => Promise<boolean>;
}) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <div className="space-y-1">
        <Label className="text-xs">Method</Label>
        <Select value={pass.method} onValueChange={onMethod}>
          <SelectTrigger className="h-8 text-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {INFILL_METHOD_LABELS.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
          </SelectContent>
        </Select>
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>

      {pass.method === 'griddata_linear' && (
        <ParamSelect
          label="Interpolation"
          value={pass.parameters.method as string}
          choices={GRIDDATA_METHODS}
          onChange={(v) => onParam('method', v)}
        />
      )}

      {pass.method === 'rbf_local' && (
        <>
          <div className="space-y-1">
            <Label className="text-xs">Neighbors</Label>
            <NumberField
              className="h-8 text-sm"
              value={pass.parameters.neighbors as number}
              rule={WHOLE_NUMBER}
              onCommit={(v) => onParam('neighbors', v)}
            />
          </div>
          <ParamSelect
            label="Kernel"
            value={pass.parameters.kernel as string}
            choices={RBF_KERNELS}
            onChange={(v) => onParam('kernel', v)}
          />
          <div className="space-y-1">
            <Label className="text-xs">Shape Parameter ε (blank = none)</Label>
            <NumberField
              className="h-8 text-sm"
              value={pass.parameters.epsilon as number | null}
              rule={ANY_NUMBER_OR_AUTO}
              onCommit={(v) => onParam('epsilon', v)}
            />
            <p className="text-xs text-muted-foreground">Required by the Gaussian, multiquadric and inverse kernels.</p>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Smoothing</Label>
            <NumberField
              className="h-8 text-sm"
              value={pass.parameters.smoothing as number}
              rule={ANY_NUMBER}
              onCommit={(v) => onParam('smoothing', v)}
            />
          </div>
        </>
      )}

      {pass.method === 'knn' && (
        <>
          <div className="space-y-1">
            <Label className="text-xs">Neighbors</Label>
            <NumberField
              className="h-8 text-sm"
              value={pass.parameters.n_neighbors as number}
              rule={WHOLE_NUMBER}
              onCommit={(v) => onParam('n_neighbors', v)}
            />
          </div>
          <ParamSelect
            label="Weights"
            value={pass.parameters.weights as string}
            choices={KNN_WEIGHTS}
            onChange={(v) => onParam('weights', v)}
          />
          <ParamSelect
            label="Algorithm"
            value={pass.parameters.algorithm as string}
            choices={KNN_ALGORITHMS}
            onChange={(v) => onParam('algorithm', v)}
          />
        </>
      )}
    </div>
  );
}

const InfillingSettings = memo(function InfillingSettings({
  config,
  updateConfigValue,
  configPath = 'infilling'
}: InfillingSettingsProps) {
  const infillingConfig: InfillingBlock = config[configPath];

  // A method change fetches the new method's parameters; a failed fetch is shown, and
  // only the latest change per pass may write (an earlier fetch can resolve later).
  const [methodError, setMethodError] = useState<Record<PassKey, string | null>>({ mid_pass: null, final_pass: null });
  const methodSeqRef = useRef<Record<PassKey, number>>({ mid_pass: 0, final_pass: 0 });
  // The block as saved when a fetch answers: the new method lands on it, so an edit made
  // during the fetch (the final pass's Enabled toggle) is kept.
  const latestRef = useRef(infillingConfig);
  latestRef.current = infillingConfig;

  const savePass = (pass: PassKey, value: InfillPass) => updateConfigValue([configPath, pass], value);

  const changeMethod = async (pass: PassKey, method: string) => {
    const seq = ++methodSeqRef.current[pass];
    setMethodError((e) => ({ ...e, [pass]: null }));
    try {
      const defaults = await fetchEntryDefaults('infill', method);
      if (seq !== methodSeqRef.current[pass]) return;
      savePass(pass, infillPassForMethod(latestRef.current[pass], defaults));
    } catch (e) {
      if (seq !== methodSeqRef.current[pass]) return;
      setMethodError((prev) => ({ ...prev, [pass]: `Could not switch to ${method}: ${errorMessage(e)}` }));
    }
  };

  const updateParam = (pass: PassKey, param: string, value: unknown) => {
    return savePass(pass, withInfillParameter(infillingConfig[pass], param, value));
  };

  const finalPass = infillingConfig.final_pass;

  return (
    <div className="space-y-6">
      {/* Mid-Pass Infilling */}
      <div className="space-y-3">
        <Label className="text-sm font-semibold">Mid-Pass Infilling</Label>
        <PassMethodFields
          pass={infillingConfig.mid_pass}
          error={methodError.mid_pass}
          onMethod={(m) => void changeMethod('mid_pass', m)}
          onParam={(p, v) => updateParam('mid_pass', p, v)}
        />
      </div>

      {/* Final Pass Infilling */}
      <div className="space-y-3 pt-3 border-t">
        <div className="flex items-center justify-between">
          <Label className="text-sm font-semibold">Final Pass Infilling</Label>
          <Button
            variant={finalPass.enabled ? "default" : "outline"}
            size="sm"
            onClick={() => savePass('final_pass', { ...finalPass, enabled: !finalPass.enabled })}
          >
            {finalPass.enabled ? "Enabled" : "Disabled"}
          </Button>
        </div>

        {finalPass.enabled && (
          <PassMethodFields
            pass={finalPass}
            error={methodError.final_pass}
            onMethod={(m) => void changeMethod('final_pass', m)}
            onParam={(p, v) => updateParam('final_pass', p, v)}
          />
        )}
      </div>
    </div>
  );
});

export default InfillingSettings;
