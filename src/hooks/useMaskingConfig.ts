import { useState, useEffect, useCallback, useRef } from 'react';
import { postJson, saveErrorText } from '@/lib/api';
import { clearSaveError, toastSaveError } from '@/lib/saveErrorToast';

/** The setting the masking save writes (`masking`), as its failure toast names it. */
const MASKING_SETTING = 'Masking';

/** The `masking` block as the loaded config holds it (every key present). */
export interface MaskingConfig {
  enabled: boolean;
  mode: 'file' | 'rectangular';
  mask_file_pattern: string;
  rectangular: {
    top: number;
    bottom: number;
    left: number;
    right: number;
  };
  predictor_fill: PredictorFill;
}

export type PredictorFill = 'harmonic' | 'nearest' | 'none';

export function useMaskingConfig(
  initialConfig: MaskingConfig,
  updateConfig: (path: string[], value: any) => void
) {
  const [enabled, setEnabled] = useState(initialConfig.enabled);
  const [mode, setMode] = useState<'polygon' | 'pixel_border'>(
    initialConfig.mode === 'rectangular' ? 'pixel_border' : 'polygon'
  );
  const [rectangularTop, setRectangularTop] = useState(initialConfig.rectangular.top);
  const [rectangularBottom, setRectangularBottom] = useState(initialConfig.rectangular.bottom);
  const [rectangularLeft, setRectangularLeft] = useState(initialConfig.rectangular.left);
  const [rectangularRight, setRectangularRight] = useState(initialConfig.rectangular.right);
  const [predictorFill, setPredictorFill] = useState<PredictorFill>(initialConfig.predictor_fill);
  // /backend/update_config echoes only the subset it was sent, and that echo
  // replaces the local masking object. Every save therefore resends the current
  // predictor_fill (read from a ref so memoised updaters never send a stale one).
  const predictorFillRef = useRef<PredictorFill>(predictorFill);
  // The saved block, for putting the fields back after a refused save.
  const savedRef = useRef(initialConfig);
  savedRef.current = initialConfig;

  // Sync with config changes
  useEffect(() => {
    setEnabled(initialConfig.enabled);
  }, [initialConfig.enabled]);

  useEffect(() => {
    setMode(initialConfig.mode === 'rectangular' ? 'pixel_border' : 'polygon');
  }, [initialConfig.mode]);

  useEffect(() => {
    setRectangularTop(initialConfig.rectangular.top);
    setRectangularBottom(initialConfig.rectangular.bottom);
    setRectangularLeft(initialConfig.rectangular.left);
    setRectangularRight(initialConfig.rectangular.right);
  }, [initialConfig.rectangular]);

  useEffect(() => {
    setPredictorFill(initialConfig.predictor_fill);
    predictorFillRef.current = initialConfig.predictor_fill;
  }, [initialConfig.predictor_fill]);

  /** Every field as the saved block holds it: a refused save leaves no field showing its value. */
  const showSaved = useCallback(() => {
    const saved = savedRef.current;
    setEnabled(saved.enabled);
    setMode(saved.mode === 'rectangular' ? 'pixel_border' : 'polygon');
    setRectangularTop(saved.rectangular.top);
    setRectangularBottom(saved.rectangular.bottom);
    setRectangularLeft(saved.rectangular.left);
    setRectangularRight(saved.rectangular.right);
    setPredictorFill(saved.predictor_fill);
    predictorFillRef.current = saved.predictor_fill;
  }, []);

  // A failed save is shown as a toast here and puts the fields back, so the updaters below only
  // pass on whether it saved.
  const saveMaskingConfig = useCallback(async (config: Partial<MaskingConfig>): Promise<boolean> => {
    try {
      const payload = {
        masking: { predictor_fill: predictorFillRef.current, ...config }
      };

      const json = await postJson('/backend/update_config', payload);
      clearSaveError(MASKING_SETTING);

      // Update local state with the response
      if (json.updated?.masking) {
        updateConfig(['masking'], json.updated.masking);
      }
      return true;
    } catch (error) {
      toastSaveError(MASKING_SETTING, saveErrorText(error));
      showSaved();
      return false;
    }
  }, [updateConfig, showSaved]);

  const updateEnabled = useCallback(async (newEnabled: boolean): Promise<boolean> => {
    setEnabled(newEnabled);
    return saveMaskingConfig({
      enabled: newEnabled,
      mode: mode === 'polygon' ? 'file' : 'rectangular',
      ...(mode === 'pixel_border' && {
        rectangular: {
          top: rectangularTop,
          bottom: rectangularBottom,
          left: rectangularLeft,
          right: rectangularRight
        }
      })
    });
  }, [mode, rectangularTop, rectangularBottom, rectangularLeft, rectangularRight, saveMaskingConfig]);

  const updateMode = useCallback(async (newMode: 'polygon' | 'pixel_border'): Promise<boolean> => {
    setMode(newMode);
    return saveMaskingConfig({
      enabled,
      mode: newMode === 'polygon' ? 'file' : 'rectangular',
      ...(newMode === 'pixel_border' && {
        rectangular: {
          top: rectangularTop,
          bottom: rectangularBottom,
          left: rectangularLeft,
          right: rectangularRight
        }
      })
    });
  }, [enabled, rectangularTop, rectangularBottom, rectangularLeft, rectangularRight, saveMaskingConfig]);

  const updateRectangular = useCallback(async (rectangular: { top: number; bottom: number; left: number; right: number }): Promise<boolean> => {
    setRectangularTop(rectangular.top);
    setRectangularBottom(rectangular.bottom);
    setRectangularLeft(rectangular.left);
    setRectangularRight(rectangular.right);

    if (mode === 'pixel_border') {
      return saveMaskingConfig({
        enabled,
        mode: 'rectangular',
        rectangular
      });
    }
    return true;
  }, [enabled, mode, saveMaskingConfig]);

  // Individual update functions that save to backend
  const updateRectangularTop = useCallback(async (value: number): Promise<boolean> => {
    setRectangularTop(value);
    if (mode === 'pixel_border') {
      return saveMaskingConfig({
        enabled,
        mode: 'rectangular',
        rectangular: {
          top: value,
          bottom: rectangularBottom,
          left: rectangularLeft,
          right: rectangularRight
        }
      });
    }
    return true;
  }, [enabled, mode, rectangularBottom, rectangularLeft, rectangularRight, saveMaskingConfig]);

  const updateRectangularBottom = useCallback(async (value: number): Promise<boolean> => {
    setRectangularBottom(value);
    if (mode === 'pixel_border') {
      return saveMaskingConfig({
        enabled,
        mode: 'rectangular',
        rectangular: {
          top: rectangularTop,
          bottom: value,
          left: rectangularLeft,
          right: rectangularRight
        }
      });
    }
    return true;
  }, [enabled, mode, rectangularTop, rectangularLeft, rectangularRight, saveMaskingConfig]);

  const updateRectangularLeft = useCallback(async (value: number): Promise<boolean> => {
    setRectangularLeft(value);
    if (mode === 'pixel_border') {
      return saveMaskingConfig({
        enabled,
        mode: 'rectangular',
        rectangular: {
          top: rectangularTop,
          bottom: rectangularBottom,
          left: value,
          right: rectangularRight
        }
      });
    }
    return true;
  }, [enabled, mode, rectangularTop, rectangularBottom, rectangularRight, saveMaskingConfig]);

  const updateRectangularRight = useCallback(async (value: number): Promise<boolean> => {
    setRectangularRight(value);
    if (mode === 'pixel_border') {
      return saveMaskingConfig({
        enabled,
        mode: 'rectangular',
        rectangular: {
          top: rectangularTop,
          bottom: rectangularBottom,
          left: rectangularLeft,
          right: value
        }
      });
    }
    return true;
  }, [enabled, mode, rectangularTop, rectangularBottom, rectangularLeft, saveMaskingConfig]);

  const updatePredictorFill = useCallback(async (value: PredictorFill): Promise<boolean> => {
    setPredictorFill(value);
    predictorFillRef.current = value;
    return saveMaskingConfig({
      enabled,
      mode: mode === 'polygon' ? 'file' : 'rectangular',
      predictor_fill: value,
      ...(mode === 'pixel_border' && {
        rectangular: {
          top: rectangularTop,
          bottom: rectangularBottom,
          left: rectangularLeft,
          right: rectangularRight
        }
      })
    });
  }, [enabled, mode, rectangularTop, rectangularBottom, rectangularLeft, rectangularRight, saveMaskingConfig]);

  return {
    enabled,
    mode,
    rectangularTop,
    rectangularBottom,
    rectangularLeft,
    rectangularRight,
    predictorFill,
    setRectangularTop,
    setRectangularBottom,
    setRectangularLeft,
    setRectangularRight,
    updateRectangularTop,
    updateRectangularBottom,
    updateRectangularLeft,
    updateRectangularRight,
    updateEnabled,
    updateMode,
    updateRectangular,
    updatePredictorFill
  };
}
