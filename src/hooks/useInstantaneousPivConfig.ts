import { useState, useEffect, useRef, useCallback } from 'react';
import { postJson, saveErrorText } from '@/lib/api';
import { clearSaveError, toastSaveError } from '@/lib/saveErrorToast';
import { PASS_RULES, overlapOfPass, passFieldErrors, type PassFieldError } from '@/lib/passFields';

/** The setting the pass auto-save writes (`instantaneous_piv`), as its failure toast names it. */
const PASSES_SETTING = 'Instantaneous PIV pass settings';

// --- Type Definitions ---
export interface PivPass {
  windowX: number | string;
  windowY: number | string;
  overlap: number | string;
  store: boolean;
}

export interface InstantaneousPivConfig {
  window_size: [number, number][];
  overlap: number[];
  runs: number[];
}

// --- Helper Function ---
function passesEqual(a: PivPass[], b: PivPass[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Number(a[i].windowX) !== Number(b[i].windowX) || Number(a[i].windowY) !== Number(b[i].windowY) || Number(a[i].overlap) !== Number(b[i].overlap) || a[i].store !== b[i].store) {
      return false;
    }
  }
  return true;
}

/** The pass rows of a loaded `instantaneous_piv` block; the final pass is always stored. */
function passesFromConfig(config: InstantaneousPivConfig): PivPass[] {
  const passes = config.window_size.map((w, i) => ({
    windowX: w[1],  // w[1] is width (X) in backend (height, width) convention
    windowY: w[0],  // w[0] is height (Y) in backend (height, width) convention
    overlap: overlapOfPass(config.overlap, i) ?? '',
    store: config.runs.includes(i + 1),
  }));
  passes[passes.length - 1].store = true;
  return passes;
}

/**
 * Manages the state and backend synchronization for the Instantaneous PIV configuration.
 * @param config The instantaneous_piv section from the global config.
 * @param updateConfig A function to update the global config state.
 */
export function useInstantaneousPivConfig(
  config: InstantaneousPivConfig,
  updateConfig: (path: string[], value: any) => void
) {
  // --- State Initialization ---
  const initialPasses = passesFromConfig(config);

  const [passes, setPasses] = useState<PivPass[]>(initialPasses);
  // The error beside each field of each row; null when every field reads. Nothing is saved
  // while any field is in error.
  const [passErrors, setPassErrors] = useState<PassFieldError[] | null>(null);

  // --- Refs for Debouncing and Feedback Loop Prevention ---
  const saveTimerRef = useRef<number | null>(null);
  const suppressUntilRef = useRef<number>(0);
  const hasPendingEditRef = useRef(false);
  const lastSavedRef = useRef({ passes: initialPasses });
  // The saved block when a save answers, for putting the rows back after a refusal.
  const configRef = useRef(config);
  configRef.current = config;

  // --- Backend Synchronization ---
  const autoSave = useCallback((passesToSave: PivPass[]) => {
    // Checked before the comparison: Number('') is 0, so a cleared field compares equal to 0.
    const errors = passFieldErrors(passesToSave, PASS_RULES);
    setPassErrors(errors);
    if (errors) {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      // The rows hold an edit that is not saved: keep the incoming-config sync off them.
      hasPendingEditRef.current = true;
      return;
    }

    if (passesEqual(passesToSave, lastSavedRef.current.passes)) {
      // Back to what is saved: a save still pending would post a value the user undid.
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      hasPendingEditRef.current = false;
      return;
    }

    hasPendingEditRef.current = true;

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);

    saveTimerRef.current = window.setTimeout(async () => {
      saveTimerRef.current = null;
      // Convert store flags to runs array (1-indexed)
      const runsArray = passesToSave
        .map((p, i) => p.store ? i + 1 : null)
        .filter((n): n is number => n !== null);

      const payloadData: InstantaneousPivConfig = {
        // Every field has passed passFieldErrors, so Number() reads exactly what was typed.
        window_size: passesToSave.map(p => [Number(p.windowY), Number(p.windowX)]),  // Backend convention: (height/Y, width/X)
        overlap: passesToSave.map(p => Number(p.overlap)),
        runs: runsArray,
      };

      try {
        await postJson('/backend/update_config', { instantaneous_piv: payloadData });
        clearSaveError(PASSES_SETTING);
        // Recorded only now it has landed: a save cancelled or refused leaves the saved copy as it was.
        lastSavedRef.current = { passes: JSON.parse(JSON.stringify(passesToSave)) };
        updateConfig(['instantaneous_piv'], payloadData);
        // Only the incoming-config sync waits out the echo of this save; edits still save.
        suppressUntilRef.current = Date.now() + 1500;
        hasPendingEditRef.current = saveTimerRef.current !== null;
      } catch (e) {
        toastSaveError(PASSES_SETTING, saveErrorText(e));
        const savedPasses = passesFromConfig(configRef.current);
        lastSavedRef.current = { passes: JSON.parse(JSON.stringify(savedPasses)) };
        // Nothing was saved: the rows go back to the saved passes, so no later save re-posts
        // them, unless the user has edited again since (that edit is saved on its own).
        if (saveTimerRef.current === null) {
          hasPendingEditRef.current = false;
          setPasses(savedPasses);
        }
      }
    }, 400);
  }, [updateConfig]);

  // --- Effects ---
  // Auto-save when local state changes
  useEffect(() => {
    autoSave(passes);
  }, [passes, autoSave]);

  // Sync with incoming config changes, avoiding feedback loops
  useEffect(() => {
    if (Date.now() < suppressUntilRef.current) return;
    if (hasPendingEditRef.current) return;

    const newPasses = passesFromConfig(config);
    if (!passesEqual(newPasses, passes)) {
      lastSavedRef.current = { passes: JSON.parse(JSON.stringify(newPasses)) };
      setPasses(newPasses);
    }
  }, [config.window_size, config.overlap, config.runs]);

  // --- State Mutators ---
  const addPass = () => setPasses(p => {
    const last = p[p.length - 1];
    // Window sizes come from the FFT-size select, so they always read as numbers.
    const lastX = Number(last.windowX);
    const lastY = Number(last.windowY);
    const newPasses = p.map((pass, i) => 
      i === p.length - 1 ? { ...pass, store: false } : pass
    );
    return [...newPasses, { windowX: Math.max(8, Math.floor(lastX / 2)), windowY: Math.max(8, Math.floor(lastY / 2)), overlap: last.overlap, store: true }];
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

  const updatePassField = (i: number, field: keyof PivPass, val: number | string | boolean) => setPasses(p => {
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

  return { passes, passErrors, addPass, removePass, movePass, updatePassField, toggleStore };
}