"use client";

import { useCallback, useState } from "react";
import { backendError, fetchJson, type postJson } from "@/lib/api";
import { useCalibrationFailure } from "@/contexts/SettingsRefusalContext";
import { type FiguresUnwritten, readFiguresUnwritten } from "@/lib/figuresUnwritten";
import type { ModelData } from "@/hooks/calibration/shared";

const BASE = "/backend/calibration";

/** Which model a request is for: the calibration method, camera and calibration source. */
export interface ModelLocator {
  method: string;
  camera: number;
  source_path_idx: number;
}

/** A saved scale-factor model as the generate answered it, and the proof figures it could not write. */
export interface ScaleFactorGenerated {
  model: ModelData;
  figuresUnwritten: FiguresUnwritten;
}

function qs(o: Record<string, unknown>): string {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  });
  return p.toString();
}

/**
 * The scale-factor tab's model requests: generate a scale-factor model and load a saved one.
 * A failure shows in `error`; a refused settings.yaml goes to the panel above the tabs.
 */
export function useCalibrationApi() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const calibrationFailure = useCalibrationFailure();

  /**
   * Generate a scale-factor model through `post`, which the tab passes so the request waits for
   * its pending settings save (the route reads the source and its image settings from the files).
   */
  const generateScaleFactor = useCallback(async (
    body: ModelLocator & Record<string, unknown>, post: typeof postJson,
  ): Promise<ScaleFactorGenerated | null> => {
    setBusy(true);
    setError(null);
    try {
      const data = await post(`${BASE}/scale_factor/generate`, body);
      if (!data.success) {
        setError(backendError(data.error, "scale_factor/generate answered success false"));
        return null;
      }
      return { model: data, figuresUnwritten: readFiguresUnwritten(data.figures_unwritten, "scale_factor/generate") };
    } catch (e) {
      setError(calibrationFailure(body.source_path_idx, e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [calibrationFailure]);

  const loadModel = useCallback(async (query: ModelLocator): Promise<any> => {
    try {
      return await fetchJson(`${BASE}/model?${qs({ ...query })}`);
    } catch (e) {
      setError(calibrationFailure(query.source_path_idx, e));
      return null;
    }
  }, [calibrationFailure]);

  return { busy, error, setError, generateScaleFactor, loadModel };
}
