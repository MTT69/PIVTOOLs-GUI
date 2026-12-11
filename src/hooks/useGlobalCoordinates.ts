import { useState, useEffect, useCallback, useRef } from 'react';
import { backendError, fetchJson, postJson, saveErrorText } from '@/lib/api';
import { settingsFilePointer } from '@/lib/settingsFileRefusal';
import { useCalibrationFailure, useNoteSettingsAnswer } from '@/contexts/SettingsRefusalContext';
import { ANY_NUMBER, parseNumberPair, type NumberPairErrors } from '@/lib/numberField';
import {
  RefusedField, SettingsTree, putBack, putBackNumberText, putBackRefusedSave, restoreFields, sameSettingValue,
} from '@/hooks/calibration/refusedSave';

export interface OverlapPair {
  camera_a: number;
  camera_b: number;
  pixel_on_a: [number, number] | null;
  pixel_on_b: [number, number] | null;
  frame_a: number;
  frame_b: number;
}

export type SelectionMode =
  | 'none'
  | 'datum'
  | `pair_${number}_${number}_a`
  | `pair_${number}_${number}_b`;

export interface GlobalShiftResult {
  camera_shifts: Record<string, [number, number]>;
  datum_physical: [number, number];
  cameras_saved: number[];
}

/** The datum fields of a source's `global_coordinates` sidecar block, as the form loads them. */
export interface LoadedGlobalCoordinates {
  enabled: boolean;
  /** `null` until both coordinates are picked. */
  datumPixel: [number, number] | null;
  datumPhysical: [number, number];
  datumFrame: number;
}

/**
 * The datum fields of `settings.global_coordinates` (a `GET /calibration/settings` answer).
 * The server lays the stored sidecar over its defaults, so every key is present; a key that is
 * missing or `null` (a hand-edited settings.yaml) throws an error naming it, never a default.
 */
export function readGlobalCoordinates(settings: { global_coordinates?: unknown }): LoadedGlobalCoordinates {
  const gc = settings.global_coordinates;
  if (gc == null || typeof gc !== 'object') {
    throw new Error('settings.yaml has no global_coordinates block');
  }
  const block = gc as Record<string, unknown>;
  const required = <T,>(key: string): T => {
    if (block[key] == null) throw new Error(`settings.yaml global_coordinates.${key} is missing or null`);
    return block[key] as T;
  };
  const enabled = required<boolean>('enabled');
  const datumPhysical = required<[number, number]>('datum_physical');
  const datumFrame = required<number>('datum_frame');
  const pixel = block.datum_pixel as [number | null, number | null] | null | undefined;
  return {
    enabled,
    datumPixel: pixel && pixel[0] != null && pixel[1] != null ? [pixel[0], pixel[1]] : null,
    datumPhysical: [datumPhysical[0], datumPhysical[1]],
    datumFrame,
  };
}

function generatePairs(cameras: number[]): OverlapPair[] {
  const sorted = [...cameras].sort((a, b) => a - b);
  const pairs: OverlapPair[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    pairs.push({
      camera_a: sorted[i],
      camera_b: sorted[i + 1],
      pixel_on_a: null,
      pixel_on_b: null,
      frame_a: 1,
      frame_b: 1,
    });
  }
  return pairs;
}

/**
 * The adjacent-camera pairs of `cameras`: a pair picked in `shown` (a pixel on either side) as
 * shown, else as `saved` (a sidecar's overlap_pairs) holds it, else unpicked.
 */
function mergedPairs(cameras: number[], saved: unknown, shown: OverlapPair[]): OverlapPair[] {
  const savedPairs: OverlapPair[] | undefined = Array.isArray(saved) ? saved : undefined;
  return generatePairs(cameras).map(gp => {
    const live = shown.find(p => p.camera_a === gp.camera_a && p.camera_b === gp.camera_b);
    if (live && (live.pixel_on_a || live.pixel_on_b)) return live;
    const stored = savedPairs?.find(sp => sp.camera_a === gp.camera_a && sp.camera_b === gp.camera_b);
    return stored ? { ...gp, ...stored } : gp;
  });
}

/** The pairs with a pick on either side: what a save sends. */
const pickedPairs = (pairs: OverlapPair[]): OverlapPair[] =>
  pairs.filter(p => p.pixel_on_a !== null || p.pixel_on_b !== null);

/**
 * Multi-camera global coordinates: a datum (one camera's pixel -> physical mm) plus
 * an overlap-pair chain that places every camera in one shared rig frame.
 *
 * This hook owns the datum + overlap state and persists it to the per-source
 * settings sidecar (`global_coordinates` block) via GET/POST
 * `/calibration/settings`. Storage is per-source, so switching source swaps the
 * whole form — there is no reset-on-source-change bookkeeping. The shared frame
 * is BAKED INTO each camera's model.mat (world_offset_mm) by saveGlobalFrame()
 * -> POST /calibration/global/save; the calibrate step then reads it. The mirror
 * (a camera whose image x runs opposite the global +x) is handled by that
 * camera's calibration axis choice, not a flag here.
 */
export function useGlobalCoordinates(
  cameraOptions: number[],
  sourcePathIdx: number,
) {
  // A refused settings.yaml goes to the panel above the tabs, until its source reads cleanly.
  const noteSettingsAnswer = useNoteSettingsAnswer();
  const calibrationFailure = useCalibrationFailure();
  const [enabled, setEnabled] = useState(false);
  const [datumPixel, setDatumPixel] = useState<[number, number] | null>(null);
  const [datumPhysicalX, setDatumPhysicalX] = useState('0');
  const [datumPhysicalY, setDatumPhysicalY] = useState('0');
  // The datum (mm) boxes' errors; while either is set nothing that carries the datum is sent.
  const [datumPhysicalErrors, setDatumPhysicalErrors] = useState<NumberPairErrors>({});
  const [datumFrame, setDatumFrame] = useState(1);
  const [overlapPairs, setOverlapPairs] = useState<OverlapPair[]>([]);
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('none');

  // The last-loaded sidecar block, kept so the pair merge below can re-run when
  // the configured camera set changes without re-fetching.
  const [loadedGC, setLoadedGC] = useState<any>(null);

  // Result of the last "Compute + Save Global Frame" action (per-camera mm shifts).
  const [savedShifts, setSavedShifts] = useState<GlobalShiftResult | null>(null);
  const [savingGlobal, setSavingGlobal] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [autosaveError, setAutosaveError] = useState<string | null>(null);

  // Debounce timer ref
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // False while (re)hydrating from a source's sidecar — a pending save must never
  // write one source's picks into another source's sidecar.
  const readyRef = useRef(false);
  // Monotonic load sequence; a stale response must not overwrite a newer load.
  const seqRef = useRef(0);

  // Load the per-source global_coordinates block (server seeds when absent; GET
  // never writes) on mount and whenever the selected source changes.
  useEffect(() => {
    const seq = ++seqRef.current;
    readyRef.current = false;
    (async () => {
      try {
        const data = await fetchJson(`/backend/calibration/settings?source_path_idx=${sourcePathIdx}`);
        if (seq !== seqRef.current) return;  // superseded by a newer load
        // Every answer at 2xx carries the settings (a refused file answers 422, thrown above). The
        // catch keeps the guard CLOSED: the form still holds another source's picks and an open
        // guard would let the debounced save write them into THIS source's sidecar.
        if (!data.settings) throw new Error(backendError(data.error, 'calibration/settings answered no settings'));
        const loaded = readGlobalCoordinates(data.settings);
        setLoadedGC(data.settings.global_coordinates);
        setEnabled(loaded.enabled);
        setDatumPixel(loaded.datumPixel);
        setDatumPhysicalX(String(loaded.datumPhysical[0]));
        setDatumPhysicalY(String(loaded.datumPhysical[1]));
        setDatumPhysicalErrors({});
        setDatumFrame(loaded.datumFrame);
        // Drop the previous source's live picks so the pair merge below rebuilds
        // purely from this source's saved pairs (live-wins must not leak across
        // sources).
        setOverlapPairs([]);
        setSavedShifts(null);  // shifts shown belonged to the previous source
        setGlobalError(null);
        noteSettingsAnswer(sourcePathIdx, null);
        // A save scheduled before/during hydration captured the OLD picks —
        // cancel it; user actions after hydration reschedule.
        if (saveTimer.current) clearTimeout(saveTimer.current);
        readyRef.current = true;
      } catch (e) {
        if (seq !== seqRef.current) return;
        setGlobalError(`Failed to load global coordinates: ${calibrationFailure(sourcePathIdx, e)}`);
      }
    })();
  }, [sourcePathIdx, noteSettingsAnswer, calibrationFailure]);

  // Always generate pairs for adjacent cameras, merging saved values in. LIVE
  // picks win over the loaded snapshot: the parent re-renders with a fresh
  // cameraOptions identity, and rebuilding purely from loadedGC (a hydration-time
  // snapshot) would silently revert every pair picked since.
  useEffect(() => {
    setOverlapPairs(prev => mergedPairs(cameraOptions, loadedGC?.overlap_pairs, prev));
  }, [loadedGC, cameraOptions]);

  // After a refused save: put the sent controls back (`putBackRefusedSave`), read from the
  // file's block as loading reads it.
  const restoreSent = useCallback((fields: RefusedField[], stored: SettingsTree) => {
    const loaded = readGlobalCoordinates(stored);
    restoreFields(fields, {
      'global_coordinates.enabled': (f) => putBack(setEnabled, f.sent as boolean, loaded.enabled),
      // Always camera 1, sent with every save: no control shows it.
      'global_coordinates.datum_camera': () => {},
      'global_coordinates.datum_pixel': (f) => putBack(setDatumPixel, f.sent as [number, number] | null, loaded.datumPixel),
      'global_coordinates.datum_physical': (f) => {
        const [x, y] = f.sent as [number, number];
        putBackNumberText(setDatumPhysicalX, { path: `${f.path}[0]`, sent: x, stored: loaded.datumPhysical[0] });
        putBackNumberText(setDatumPhysicalY, { path: `${f.path}[1]`, sent: y, stored: loaded.datumPhysical[1] });
      },
      'global_coordinates.datum_frame': (f) => putBack(setDatumFrame, f.sent as number, loaded.datumFrame),
      'global_coordinates.overlap_pairs': (f) => {
        const block = stored.global_coordinates as Record<string, unknown>;
        setLoadedGC(block);
        setOverlapPairs(shown => (sameSettingValue(pickedPairs(shown), f.sent)
          ? mergedPairs(cameraOptions, block.overlap_pairs, [])
          : shown));
      },
    });
  }, [cameraOptions]);

  // Save the block to the source's sidecar (debounced).
  const saveToConfig = useCallback(
    (overrides?: Partial<{
      enabled: boolean;
      datum_pixel: [number, number] | null;
      datum_physical: [number, number];
      datum_frame: number;
      overlap_pairs: OverlapPair[];
    }>) => {
      if (saveTimer.current) clearTimeout(saveTimer.current);

      saveTimer.current = setTimeout(async () => {
        // Mid-hydration there is nothing user-driven to save, and writing would
        // put stale form state into the newly selected source's sidecar.
        if (!readyRef.current) return;
        // The form's source as this save starts; a newer load means it shows another source.
        const seq = seqRef.current;
        let datumPhysical = overrides?.datum_physical;
        if (datumPhysical === undefined) {
          const typed = parseNumberPair(datumPhysicalX, datumPhysicalY, ANY_NUMBER);
          if (!typed.ok) {
            setDatumPhysicalErrors(typed.errors);
            setAutosaveError('Global coordinates not saved: correct the datum (mm) marked in red.');
            return;
          }
          datumPhysical = typed.value;
        }

        const payload = {
          enabled: overrides?.enabled ?? enabled,
          datum_camera: 1,
          datum_pixel: overrides?.datum_pixel !== undefined ? overrides.datum_pixel : datumPixel,
          datum_physical: datumPhysical,
          datum_frame: overrides?.datum_frame ?? datumFrame,
          overlap_pairs: pickedPairs(overrides?.overlap_pairs ?? overlapPairs),
        };
        const sent = { global_coordinates: payload };

        try {
          await postJson('/backend/calibration/settings', {
            source_path_idx: sourcePathIdx,
            settings: sent,
          });
          setAutosaveError(null);
        } catch (e) {
          // A refused change wrote nothing: the controls it sent go back to what the file holds.
          const putBackProblem = await putBackRefusedSave(e, {
            sourcePathIdx, sent, isCurrent: () => seqRef.current === seq, restore: restoreSent,
          });
          // A file refused on disk goes to the panel above the tabs; this line points there.
          noteSettingsAnswer(sourcePathIdx, e);
          setAutosaveError([
            `Failed to save global coordinates: ${settingsFilePointer(e) ?? saveErrorText(e)}`, putBackProblem,
          ].filter(Boolean).join(' '));
        }
      }, 300);
    },
    [enabled, datumPixel, datumPhysicalX, datumPhysicalY, datumFrame, overlapPairs, sourcePathIdx, restoreSent,
      noteSettingsAnswer]
  );

  // Toggle enabled
  const handleSetEnabled = useCallback(
    (val: boolean) => {
      setEnabled(val);
      saveToConfig({ enabled: val });
    },
    [saveToConfig]
  );

  // Handle datum point selection from image click
  const handleDatumPointSelect = useCallback(
    (px: number, py: number) => {
      const pixel: [number, number] = [px, py];
      setDatumPixel(pixel);
      setSelectionMode('none');
      saveToConfig({ datum_pixel: pixel });
    },
    [saveToConfig]
  );

  // Handle pair point selection: sets one side of a specific pair
  const handlePairPointSelect = useCallback(
    (px: number, py: number, cameraA: number, cameraB: number, side: 'a' | 'b') => {
      setOverlapPairs(prev => {
        const updated = prev.map(pair => {
          if (pair.camera_a !== cameraA || pair.camera_b !== cameraB) return pair;
          if (side === 'a') {
            return { ...pair, pixel_on_a: [px, py] as [number, number] };
          } else {
            return { ...pair, pixel_on_b: [px, py] as [number, number] };
          }
        });
        saveToConfig({ overlap_pairs: updated });
        return updated;
      });
      setSelectionMode('none');
    },
    [saveToConfig]
  );

  // Clear datum point
  const clearDatum = useCallback(() => {
    setDatumPixel(null);
    saveToConfig({ datum_pixel: null });
  }, [saveToConfig]);

  /** The datum (mm) as typed, or null with each box's error shown. */
  const readDatumPhysical = useCallback((): [number, number] | null => {
    const typed = parseNumberPair(datumPhysicalX, datumPhysicalY, ANY_NUMBER);
    setDatumPhysicalErrors(typed.ok ? {} : typed.errors);
    return typed.ok ? typed.value : null;
  }, [datumPhysicalX, datumPhysicalY]);

  // Save physical coordinates on blur; a box in error saves nothing.
  const handlePhysicalBlur = useCallback(() => {
    const datumPhysical = readDatumPhysical();
    if (datumPhysical !== null) saveToConfig({ datum_physical: datumPhysical });
  }, [readDatumPhysical, saveToConfig]);

  // Save datum frame on blur
  const handleDatumFrameChange = useCallback(
    (frame: number) => {
      setDatumFrame(frame);
      saveToConfig({ datum_frame: frame });
    },
    [saveToConfig]
  );

  // Compute the datum-chain shifts AND bake them into each camera's model.mat, so the
  // calibrate step reads them. The method + source identify which models to update.
  const saveGlobalFrame = useCallback(
    async (method: string, srcIdx: number): Promise<GlobalShiftResult | null> => {
      if (!datumPixel) {
        setGlobalError('Set the datum point on the datum camera first.');
        return null;
      }
      const datumPhysical = readDatumPhysical();
      if (datumPhysical === null) {
        setGlobalError('Correct the datum (mm) marked in red first.');
        return null;
      }
      setSavingGlobal(true);
      setGlobalError(null);
      try {
        const data = await postJson('/backend/calibration/global/save', {
          method,
          source_path_idx: srcIdx,
          datum_camera: 1,
          datum_pixel: datumPixel,
          datum_physical: datumPhysical,
          overlap_pairs: overlapPairs.filter(p => p.pixel_on_a && p.pixel_on_b),
        });
        // A refusal answers 200 with its error and no success flag; it saved nothing.
        if (!data.success) {
          setGlobalError(backendError(data.error, 'calibration/global/save answered a refusal'));
          return null;
        }
        setSavedShifts(data as GlobalShiftResult);
        return data as GlobalShiftResult;
      } catch (e) {
        setGlobalError(calibrationFailure(srcIdx, e));
        return null;
      } finally {
        setSavingGlobal(false);
      }
    },
    [datumPixel, readDatumPhysical, overlapPairs, calibrationFailure]
  );

  return {
    enabled,
    setEnabled: handleSetEnabled,
    datumPixel,
    datumPhysicalX,
    datumPhysicalY,
    setDatumPhysicalX,
    setDatumPhysicalY,
    handlePhysicalBlur,
    datumPhysicalErrors,
    datumFrame,
    setDatumFrame: handleDatumFrameChange,
    overlapPairs,
    selectionMode,
    setSelectionMode,
    handleDatumPointSelect,
    handlePairPointSelect,
    clearDatum,
    saveGlobalFrame,
    savedShifts,
    savingGlobal,
    globalError,
    autosaveError,
  };
}
