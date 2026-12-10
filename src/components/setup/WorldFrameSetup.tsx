"use client";

/**
 * World-frame (coordinate-system) picker for calibration.
 *
 * The user clicks origin / +X / +Y on the datum view; each click snaps to the
 * nearest DETECTED feature (`/calibration/snap_fiducial`, which needs the datum
 * detection cached first via `/calibration/detect_datum`). The three snapped
 * pixels become the `clicks` payload passed to `generate_model`. With no clicks,
 * the backend falls back to the board's grid-corner default — so picking is an
 * optional refinement, not a required step.
 *
 * Used by the joint multi-camera calibration (its grid spec and its viewer markers). The joint
 * solve reads the world frame from its OWN detection of the datum view, which applies no stored
 * clicks, so picking follows that detection's outcome (`jointDatum`), not only detect_datum's.
 */

import { useState, useCallback, useEffect } from "react";
import type { MarkerPoint } from "@/components/viewer/zoomableCanvas";
import { postJson } from "@/lib/api";
import { useCalibrationFailure } from "@/contexts/SettingsRefusalContext";
import type { JointViewOutcome } from "@/hooks/useJointCalibration";

/**
 * Why a datum view that needs clicks cannot be picked on: the joint solve labels its datum from
 * the board's fiducials only, so clicks on such a view would be saved and then refused.
 */
const JOINT_DATUM_RULE =
  "The joint world frame is read from a datum view whose board was detected from its fiducials; pick another datum view.";

/** The backend's reason for a view that needs clicks, closed as a sentence, then the joint rule. */
const withJointRule = (reason: string): string =>
  `${/[.!?]$/.test(reason) ? reason : `${reason}.`} ${JOINT_DATUM_RULE}`;

export type WorldFrameRole = "origin" | "x_axis" | "y_axis";

export interface WorldFrameClicks {
  origin: [number, number];
  x_axis: [number, number];
  y_axis: [number, number];
  origin_mm: [number, number];
}

interface UseWorldFrameArgs {
  /** The tab's calibration method (planar or stereo); the board is the settings file's. */
  method: string;
  camera: number;
  sourcePathIdx: number;
  datumFrame: number;
  imageFormat: string;
  imageType: string;
  /** The joint detection's outcome for the datum view (its resolve_grid entry); null while none is loaded. */
  jointDatum: JointViewOutcome | null;
}

/** A typed mm coordinate: the number, or null when blank / not a number (never a silent 0). */
const mmOrNull = (s: string): number | null => {
  const t = s.trim();
  if (t === "") return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
};

const ROLE_STYLE: Record<WorldFrameRole, { label: string; color: string }> = {
  origin: { label: "Origin", color: "#22c55e" },
  x_axis: { label: "+X", color: "#ef4444" },
  y_axis: { label: "+Y", color: "#3b82f6" },
};

export function useWorldFrame({
  method, camera, sourcePathIdx, datumFrame, imageFormat, imageType, jointDatum,
}: UseWorldFrameArgs) {
  const [mode, setMode] = useState<WorldFrameRole | "none">("none");
  const calibrationFailure = useCalibrationFailure();
  const [clicks, setClicks] = useState<Partial<Record<WorldFrameRole, [number, number]>>>({});
  const [originMmX, setOriginMmX] = useState("0");
  const [originMmY, setOriginMmY] = useState("0");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // True once detect_datum has cached the datum view, so snap_fiducial has dots to snap against.
  const [detected, setDetected] = useState(false);

  // Why the loaded joint detection cannot give a world frame from this datum view, or null. A
  // refused view gives the backend's sentence; one that needs clicks gives its reason and the rule.
  // Derived, never copied into `error`, so it goes the moment a re-detect labels the view.
  const jointBlock: string | null =
    jointDatum === null || jointDatum.status === "ok"
      ? null
      : jointDatum.status === "refused"
        ? jointDatum.reason
        : withJointRule(jointDatum.reason);
  // A pick tried before any joint detection was loaded; said only while none is.
  const [pickedUnloaded, setPickedUnloaded] = useState(false);
  const unloadedNote = jointDatum === null && pickedUnloaded
    ? `The joint detection of camera ${camera}, frame ${datumFrame} is not loaded: press Preview Image & Grid.`
    : null;

  // Detect the datum view so snap_fiducial has a cached detection to snap to. A loaded joint
  // detection that already refuses the view stops here, without a detection nobody can pick on.
  const prepare = useCallback(async (): Promise<boolean> => {
    if (jointBlock !== null) return false;
    setBusy(true);
    setError(null);
    try {
      const data = await postJson("/backend/calibration/detect_datum", {
        method, camera, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
        image_format: imageFormat, image_type: imageType,
      });
      if (!data.success) {
        // The backend's own words: a refused view's `error` says why the board was not
        // found, a view that needs clicks has none and its `reason` says what to click,
        // which the joint solve does not take, so the rule follows it.
        const why = data.status === "refused" ? data.error : data.reason;
        if (typeof why !== "string" || why === "") {
          throw new Error(`detect_datum answered status ${JSON.stringify(data.status)} without saying why`);
        }
        setError(data.status === "refused" ? why : withJointRule(why));
      }
      setDetected(!!data.success);
      return !!data.success;
    } catch (e) {
      setError(calibrationFailure(sourcePathIdx, e));
      return false;
    } finally {
      setBusy(false);
    }
  }, [jointBlock, method, camera, sourcePathIdx, datumFrame, imageFormat, imageType, calibrationFailure]);

  const startPick = useCallback(async (role: WorldFrameRole) => {
    if (jointBlock !== null) { setMode("none"); return; }
    if (jointDatum === null) { setMode("none"); setPickedUnloaded(true); return; }
    if (detected) { setMode(role); return; }
    const ok = await prepare();
    if (ok) setMode(role);
  }, [jointBlock, jointDatum, detected, prepare]);

  // A joint detection that comes to refuse the datum view ends any pick in progress.
  useEffect(() => {
    if (jointBlock !== null) setMode("none");
  }, [jointBlock]);

  const handlePoint = useCallback(async (px: number, py: number) => {
    if (mode === "none") return;
    const role = mode;
    setMode("none");
    try {
      // The datum identity is sent so the backend can refuse a snap against another view's
      // cached detection.
      const data = await postJson("/backend/calibration/snap_fiducial", {
        method, camera, click_x: px, click_y: py, source_path_idx: sourcePathIdx, datum_frame: datumFrame,
      });
      // A click off every dot, or against no cached datum detection, is refused (400) and thrown
      // with the backend's error. A 200 says whether it snapped: a datum that needs clicks echoes
      // the click unsnapped with its reason, and the joint solve takes no clicks to label it.
      if (data.snapped === false) {
        if (typeof data.reason !== "string" || data.reason === "") {
          throw new Error("snap_fiducial answered snapped false without a reason");
        }
        setError(withJointRule(data.reason));
        return;
      }
      if (data.snapped !== true || typeof data.snapped_x !== "number" || typeof data.snapped_y !== "number") {
        throw new Error(
          `snap_fiducial answered snapped ${JSON.stringify(data.snapped)} at `
          + `(${JSON.stringify(data.snapped_x)}, ${JSON.stringify(data.snapped_y)}), not a snapped pixel`,
        );
      }
      setClicks(prev => ({ ...prev, [role]: [data.snapped_x, data.snapped_y] }));
      // Auto-advance origin -> +X -> +Y so a single "Set Origin" starts the sequence.
      if (role === "origin") setMode("x_axis");
      else if (role === "x_axis") setMode("y_axis");
    } catch (e) {
      setError(calibrationFailure(sourcePathIdx, e));
    }
  }, [mode, method, camera, sourcePathIdx, datumFrame, calibrationFailure]);

  const clear = useCallback(() => {
    setClicks({});
    setMode("none");
    setError(null);
  }, []);

  // Restore a saved frame (from a loaded model) so the picked origin/+X/+Y + origin mm
  // re-appear without re-picking. Marks the datum detected so the markers + mm inputs render.
  const restore = useCallback((wfData: {
    mode?: string;
    origin?: [number, number] | null;
    x_axis?: [number, number] | null;
    y_axis?: [number, number] | null;
    origin_mm?: [number, number] | null;
  } | null) => {
    if (!wfData || wfData.mode !== "clicks" || !wfData.origin) return;
    const c: Partial<Record<WorldFrameRole, [number, number]>> = { origin: wfData.origin };
    if (wfData.x_axis) c.x_axis = wfData.x_axis;
    if (wfData.y_axis) c.y_axis = wfData.y_axis;
    setClicks(c);
    if (wfData.origin_mm) {
      setOriginMmX(String(wfData.origin_mm[0]));
      setOriginMmY(String(wfData.origin_mm[1]));
    }
    setDetected(true);
    setMode("none");
    setError(null);
  }, []);

  // Reset picked points + readiness when the view they were picked on changes.
  useEffect(() => {
    setClicks({});
    setMode("none");
    setError(null);
    setDetected(false);
    setPickedUnloaded(false);
  }, [camera, sourcePathIdx, datumFrame]);

  // The origin's world mm, once the origin is placed. Invalid input blocks the frame: it is
  // never sent as 0.
  const mmX = mmOrNull(originMmX);
  const mmY = mmOrNull(originMmY);
  const originMmError = clicks.origin && (mmX === null || mmY === null)
    ? `Origin ${mmX === null ? "X" : "Y"} must be a number in mm`
    : null;
  // Complete = all three picks AND a valid origin mm, so Generate stays blocked otherwise.
  const picksComplete = !!(clicks.origin && clicks.x_axis && clicks.y_axis);
  const complete = picksComplete && originMmError === null;
  const payload: WorldFrameClicks | null = complete && mmX !== null && mmY !== null
    ? {
        origin: clicks.origin!, x_axis: clicks.x_axis!, y_axis: clicks.y_axis!,
        origin_mm: [mmX, mmY],
      }
    : null;

  return {
    mode, setMode, clicks, startPick, handlePoint, clear, restore, prepare,
    // The joint detection's refusal outranks an older message; it lasts exactly as long as the refusal.
    error: jointBlock ?? unloadedNote ?? error,
    busy, complete, payload,
    // Picks are allowed: the datum is detected for snapping, and the joint solve's detection reads it.
    ready: detected && jointDatum?.status === "ok",
    originMmX, originMmY, setOriginMmX, setOriginMmY, originMmError,
  };
}

export type WorldFrameState = ReturnType<typeof useWorldFrame>;

/** Markers for the viewer overlay (always shown so the picked frame is visible). */
export function getWorldFrameMarkers(wf: WorldFrameState): MarkerPoint[] {
  const out: MarkerPoint[] = [];
  (Object.keys(ROLE_STYLE) as WorldFrameRole[]).forEach(role => {
    const p = wf.clicks[role];
    if (p) out.push({ x: p[0], y: p[1], color: ROLE_STYLE[role].color, label: ROLE_STYLE[role].label });
  });
  return out;
}
