import { useState, useEffect, useRef, useCallback } from 'react';
import { postJson, saveErrorText } from '@/lib/api';
import { clearSaveError, toastSaveError } from '@/lib/saveErrorToast';
import { WHOLE_NUMBER, parseNumberField } from '@/lib/numberField';
import { PASS_RULES, overlapOfPass, passFieldErrors, type PassFieldError } from '@/lib/passFields';

/** The setting the pass auto-save writes (`ensemble_piv`), as its failure toast names it. */
const PASSES_SETTING = 'Ensemble PIV pass settings';

// --- Type Definitions ---
export interface EnsemblePass {
  windowX: number | string;
  windowY: number | string;
  overlap: number | string;
  type: 'std' | 'single';
  store: boolean;
}

/** The `ensemble_piv` keys this hook reads and saves, as the loaded config holds them. */
export interface EnsemblePivConfig {
  window_size: [number, number][];
  overlap: number[];
  type: ('std' | 'single')[];
  runs: number[];
  sum_window: [number, number];
  store_planes: boolean;
  save_diagnostics: boolean;
  resume_from_pass: number;
}

/** The error beside each ensemble number field; the hook holds `null` when every field reads. */
export interface EnsembleFieldErrors {
  passes: PassFieldError[] | null;
  /** Width (X), height (Y). */
  sumWindow: [string | null, string | null];
  resumeFromPass: string | null;
}

// --- Helper Functions ---
function passesEqual(a: EnsemblePass[], b: EnsemblePass[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      Number(a[i].windowX) !== Number(b[i].windowX) ||
      Number(a[i].windowY) !== Number(b[i].windowY) ||
      Number(a[i].overlap) !== Number(b[i].overlap) ||
      a[i].type !== b[i].type ||
      a[i].store !== b[i].store
    ) {
      return false;
    }
  }
  return true;
}

/** The pass rows of a loaded `ensemble_piv` block; the final pass is always stored. */
function passesFromConfig(config: EnsemblePivConfig): EnsemblePass[] {
  const passes = config.window_size.map((w, i) => ({
    windowX: w[1],  // w[1] is width (X) in backend (height, width) convention
    windowY: w[0],  // w[0] is height (Y) in backend (height, width) convention
    overlap: overlapOfPass(config.overlap, i) ?? '',
    type: config.type[i],
    store: config.runs.includes(i + 1),
  }));
  passes[passes.length - 1].store = true;
  return passes;
}

/** The fields this hook saves, as the loaded block holds them (the sum window as (X, Y)). */
interface SavedFields {
  passes: EnsemblePass[];
  sumWindow: [number | string, number | string];
  storePlanes: boolean;
  saveDiagnostics: boolean;
  resumeFromPass: number | string;
}

function savedFields(config: EnsemblePivConfig): SavedFields {
  return {
    passes: passesFromConfig(config),
    sumWindow: [config.sum_window[1], config.sum_window[0]],  // backend (height, width) to (X, Y)
    storePlanes: config.store_planes,
    saveDiagnostics: config.save_diagnostics,
    resumeFromPass: config.resume_from_pass,
  };
}

/**
 * Manages the state and backend synchronization for the Ensemble PIV configuration.
 * @param config The ensemble_piv section from the loaded config.
 * @param updateConfig A function to update the global config state.
 */
export function useEnsemblePivConfig(
  config: EnsemblePivConfig,
  updateConfig: (path: string[], value: any) => void
) {
  // --- State Initialization ---
  const initialPasses = passesFromConfig(config);

  const [passes, setPasses] = useState<EnsemblePass[]>(initialPasses);

  // Sum window state - sumWindow[0] is X (width), sumWindow[1] is Y (height)
  const [sumWindow, setSumWindow] = useState<[number | string, number | string]>([
    config.sum_window[1],  // sum_window[1] is width (X) in backend (height, width) convention
    config.sum_window[0]   // sum_window[0] is height (Y) in backend (height, width) convention
  ]);

  // Additional ensemble options
  const [storePlanes, setStorePlanes] = useState<boolean>(config.store_planes);
  const [saveDiagnostics, setSaveDiagnostics] = useState<boolean>(config.save_diagnostics);
  // As typed (text) while edited; checked as a whole number before every save.
  const [resumeFromPass, setResumeFromPass] = useState<number | string>(config.resume_from_pass);
  // The error beside each number field; null when every field reads. Nothing is saved while
  // any field is in error.
  const [fieldErrors, setFieldErrors] = useState<EnsembleFieldErrors | null>(null);

  // --- Refs for Debouncing and Feedback Loop Prevention ---
  const saveTimerRef = useRef<number | null>(null);
  const suppressUntilRef = useRef<number>(0);
  const hasPendingEditRef = useRef(false);
  const lastSavedRef = useRef<SavedFields>(savedFields(config));
  // The saved block when a save answers, for putting the fields back after a refusal.
  const configRef = useRef(config);
  configRef.current = config;

  // --- Backend Synchronization ---
  const autoSave = useCallback((
    passesToSave: EnsemblePass[],
    sumWindowToSave: [number | string, number | string],
    storePlanesToSave: boolean,
    saveDiagnosticsToSave: boolean,
    resumeFromPassToSave: number | string
  ) => {
    // Checked before the comparison: Number('') is 0, so a cleared field compares equal to 0.
    const passErrors = passFieldErrors(passesToSave, PASS_RULES);
    const sumX = parseNumberField(String(sumWindowToSave[0]), WHOLE_NUMBER);
    const sumY = parseNumberField(String(sumWindowToSave[1]), WHOLE_NUMBER);
    const resume = parseNumberField(String(resumeFromPassToSave), WHOLE_NUMBER);
    if (passErrors !== null || !sumX.ok || !sumY.ok || !resume.ok) {
      setFieldErrors({
        passes: passErrors,
        sumWindow: [sumX.ok ? null : sumX.error, sumY.ok ? null : sumY.error],
        resumeFromPass: resume.ok ? null : resume.error,
      });
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      // The rows hold an edit that is not saved: keep the incoming-config sync off them.
      hasPendingEditRef.current = true;
      return;
    }
    setFieldErrors(null);

    // Check if anything changed
    const passesChanged = !passesEqual(passesToSave, lastSavedRef.current.passes);
    const sumWindowChanged =
      sumX.value !== Number(lastSavedRef.current.sumWindow[0]) ||
      sumY.value !== Number(lastSavedRef.current.sumWindow[1]);
    const storePlanesChanged = storePlanesToSave !== lastSavedRef.current.storePlanes;
    const saveDiagnosticsChanged = saveDiagnosticsToSave !== lastSavedRef.current.saveDiagnostics;
    const resumeFromPassChanged = resume.value !== Number(lastSavedRef.current.resumeFromPass);

    if (!passesChanged && !sumWindowChanged && !storePlanesChanged && !saveDiagnosticsChanged && !resumeFromPassChanged) {
      // Back to what is saved: a save still pending would post a value the user undid.
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      hasPendingEditRef.current = false;
      return;
    }

    hasPendingEditRef.current = true;
    const posted: SavedFields = {
      passes: JSON.parse(JSON.stringify(passesToSave)),
      sumWindow: [sumX.value, sumY.value],
      storePlanes: storePlanesToSave,
      saveDiagnostics: saveDiagnosticsToSave,
      resumeFromPass: resume.value
    };

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);

    saveTimerRef.current = window.setTimeout(async () => {
      saveTimerRef.current = null;
      // Convert store flags to runs array (1-indexed)
      const runsArray = passesToSave
        .map((p, i) => p.store ? i + 1 : null)
        .filter((n): n is number => n !== null);

      const payloadData: EnsemblePivConfig = {
        // Every field has passed the checks above, so Number() reads exactly what was typed.
        window_size: passesToSave.map(p => [Number(p.windowY), Number(p.windowX)]),  // Backend convention: height (Y) first
        overlap: passesToSave.map(p => Number(p.overlap)),
        type: passesToSave.map(p => p.type),
        runs: runsArray,
        sum_window: [sumY.value, sumX.value],  // Backend convention: height (Y) first
        store_planes: storePlanesToSave,
        save_diagnostics: saveDiagnosticsToSave,
        resume_from_pass: resume.value,
      };

      try {
        await postJson('/backend/update_config', { ensemble_piv: payloadData });
        clearSaveError(PASSES_SETTING);
        // Recorded only now it has landed: a save cancelled or refused leaves the saved copy as it was.
        lastSavedRef.current = posted;
        updateConfig(['ensemble_piv'], payloadData);
        // Only the incoming-config sync waits out the echo of this save; edits still save.
        suppressUntilRef.current = Date.now() + 1500;
        hasPendingEditRef.current = saveTimerRef.current !== null;
      } catch (e) {
        toastSaveError(PASSES_SETTING, saveErrorText(e));
        const saved = savedFields(configRef.current);
        lastSavedRef.current = saved;
        // Nothing was saved: every field goes back to the saved block, so no later save
        // re-posts it, unless the user has edited again since (that edit is saved on its own).
        if (saveTimerRef.current === null) {
          hasPendingEditRef.current = false;
          setPasses(JSON.parse(JSON.stringify(saved.passes)));
          setSumWindow(saved.sumWindow);
          setStorePlanes(saved.storePlanes);
          setSaveDiagnostics(saved.saveDiagnostics);
          setResumeFromPass(saved.resumeFromPass);
        }
      }
    }, 400);
  }, [updateConfig]);

  // --- Effects ---
  // Auto-save when local state changes
  useEffect(() => {
    autoSave(passes, sumWindow, storePlanes, saveDiagnostics, resumeFromPass);
  }, [passes, sumWindow, storePlanes, saveDiagnostics, resumeFromPass, autoSave]);

  // Sync with incoming config changes, avoiding feedback loops
  useEffect(() => {
    if (Date.now() < suppressUntilRef.current) return;
    if (hasPendingEditRef.current) return;

    const newPasses = passesFromConfig(config);
    if (!passesEqual(newPasses, passes)) {
      lastSavedRef.current = {
        ...lastSavedRef.current,
        passes: JSON.parse(JSON.stringify(newPasses)),
      };
      setPasses(newPasses);
    }

    // Sync sum_window - swap from backend (height, width) to frontend (X, Y) convention
    const newSumWindow: [number | string, number | string] = [
      config.sum_window[1],  // width (X) from backend index 1
      config.sum_window[0]   // height (Y) from backend index 0
    ];
    if (Number(newSumWindow[0]) !== Number(sumWindow[0]) || Number(newSumWindow[1]) !== Number(sumWindow[1])) {
      setSumWindow(newSumWindow);
      lastSavedRef.current = { ...lastSavedRef.current, sumWindow: newSumWindow };
    }

    // Sync other options
    if (config.store_planes !== storePlanes) {
      setStorePlanes(config.store_planes);
      lastSavedRef.current = { ...lastSavedRef.current, storePlanes: config.store_planes };
    }
    if (config.save_diagnostics !== saveDiagnostics) {
      setSaveDiagnostics(config.save_diagnostics);
      lastSavedRef.current = { ...lastSavedRef.current, saveDiagnostics: config.save_diagnostics };
    }
    if (config.resume_from_pass !== Number(resumeFromPass)) {
      setResumeFromPass(config.resume_from_pass);
      lastSavedRef.current = { ...lastSavedRef.current, resumeFromPass: config.resume_from_pass };
    }
  }, [config.window_size, config.overlap, config.runs, config.type, config.sum_window, config.store_planes, config.save_diagnostics, config.resume_from_pass]);

  // --- State Mutators ---
  const addPass = () => setPasses(p => {
    const last = p[p.length - 1];
    // Window sizes come from the window-size select, so they always read as numbers.
    const lastX = Number(last.windowX);
    const lastY = Number(last.windowY);
    const newPasses = p.map((pass, i) =>
      i === p.length - 1 ? { ...pass, store: false } : pass
    );
    return [...newPasses, {
      windowX: Math.max(8, Math.floor(lastX / 2)),
      windowY: Math.max(8, Math.floor(lastY / 2)),
      overlap: last.overlap,
      type: 'std' as const,
      store: true
    }];
  });

  const removePass = (idx: number) => setPasses(p => {
    if (p.length <= 1) return p;
    const newPasses = p.filter((_, i) => i !== idx);
    // Ensure last pass is always set to store
    if (newPasses.length > 0) {
      newPasses[newPasses.length - 1].store = true;
    }
    return newPasses;
  });

  const movePass = (idx: number, dir: -1 | 1) => setPasses(p => {
    const newIndex = idx + dir;
    if (newIndex < 0 || newIndex >= p.length) return p;
    const copy = [...p];
    [copy[idx], copy[newIndex]] = [copy[newIndex], copy[idx]];
    // Ensure last pass is always set to store
    if (copy.length > 0) {
      copy.forEach((pass, i) => {
        if (i === copy.length - 1) {
          pass.store = true;
        }
      });
    }
    return copy;
  });

  const updatePassField = (i: number, field: keyof EnsemblePass, val: number | string | boolean) => setPasses(p => {
    const copy = [...p];
    copy[i] = { ...copy[i], [field]: val };
    // Ensure last pass is always set to store
    if (field === 'store' && copy.length > 0) {
      copy[copy.length - 1].store = true;
    }
    return copy;
  });

  const toggleStore = (i: number) => setPasses(p => {
    // Don't allow toggling the last pass
    if (i === p.length - 1) return p;
    const copy = [...p];
    copy[i] = { ...copy[i], store: !copy[i].store };
    return copy;
  });

  const updateSumWindow = (idx: 0 | 1, val: number | string) => {
    setSumWindow(prev => {
      const newWindow: [number | string, number | string] = [...prev];
      newWindow[idx] = val;
      return newWindow;
    });
  };

  const toggleStorePlanes = () => setStorePlanes(prev => !prev);
  const toggleSaveDiagnostics = () => setSaveDiagnostics(prev => !prev);
  const updateResumeFromPass = (val: string) => setResumeFromPass(val);

  // Check if any pass has type 'single' (to show sum_window input)
  const hasSinglePass = passes.some(p => p.type === 'single');

  return {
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
  };
}
