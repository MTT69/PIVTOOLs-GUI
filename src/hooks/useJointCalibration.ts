"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { backendError, fetchJson, postJson, errorMessage } from "@/lib/api";
import { useCalibrationFailure } from "@/contexts/SettingsRefusalContext";
import { readClicksIgnored } from "@/lib/calibrationClicks";
import { type FiguresUnwritten, readFiguresUnwritten } from "@/lib/figuresUnwritten";

/** A joint request's fields; `source_path_idx` names the calibration source it is for. */
export type JointRequest = { source_path_idx: number } & Record<string, unknown>;

/**
 * Joint multi-camera calibration hook — drives the three /calibration/joint/* routes
 * (resolve_grid, generate + status, model).
 *
 * The joint solve ties every camera to ONE shared released board through a global dot
 * index, the DaVis-matching calibration. This hook owns the network + job-polling state;
 * the spec (which cameras, n_views, board params) is built by the component from the tab's
 * existing inputs and persisted config. State that belongs to a view (selected camera,
 * current frame) lives in the component, not here.
 */

const BASE = "/backend/calibration";

/** One (camera, view) entry from resolve_grid: detected dot pixels + resolved global index. */
export interface JointView {
  camera: number;
  view: number;
  n: number;
  points: number[][];
  /** Detector's LOCAL (col, row) index per dot — lets the overlay draw the mesh before anchoring. */
  grid_indices?: number[][] | null;
  /** Per-dot global (gx, gy) index, or null when this view is not yet resolvable. */
  global_index: number[][] | null;
  resolved: boolean;
  /** The joint detection's outcome for this view: what the joint solve sees, whatever other routes labelled. */
  status: JointViewStatus;
  /** Why an unresolved view could not be placed (no anchor, broken chain, …); null if resolved. */
  reason?: string | null;
  /**
   * The competing layouts a thin-overlap bridge leaves when the dots cannot break the mirror
   * ambiguity (empty for any view that resolves cleanly). Each carries the global-index `extend`
   * direction that, written back as `camera_extends[camera]`, reproduces that choice headlessly.
   * The GUI shows one chip per candidate (footprint = gx/gy range) and the user picks the real one.
   */
  candidates?: OrientationCandidate[];
}

/** A view's detection status: labelled, waiting for clicks, or refused. */
export type JointViewStatus = "ok" | "needs_clicks" | "refused";
const JOINT_VIEW_STATUSES: readonly string[] = ["ok", "needs_clicks", "refused"];

/** A joint view's detection outcome: ok, or not ok with the backend's reason. */
export type JointViewOutcome =
  | { status: "ok" }
  | { status: "needs_clicks" | "refused"; reason: string };

/**
 * The detection outcome of one resolve_grid view. A view that is not ok always carries the
 * backend's reason; one without it, or with a status outside the three, throws naming the view.
 */
export function jointViewOutcome(v: JointView): JointViewOutcome {
  const where = `resolve_grid's camera ${v.camera}, frame ${v.view + 1}`;
  if (!JOINT_VIEW_STATUSES.includes(v.status)) {
    throw new Error(`${where} has status ${JSON.stringify(v.status)}, not one of ${JOINT_VIEW_STATUSES.join(", ")}`);
  }
  if (v.status === "ok") return { status: "ok" };
  if (typeof v.reason !== "string" || v.reason === "") {
    throw new Error(`${where} is ${v.status} without saying why`);
  }
  return { status: v.status, reason: v.reason };
}

/** One orientation a thin bridge allows, for the confirm-on-overlay picker (see JointView). */
export interface OrientationCandidate {
  extend: [number, number];
  gx_range: [number, number];
  gy_range: [number, number];
  n: number;
  rms: number;
}

export interface JointResolveResult {
  success: boolean;
  board: string;
  cameras: number[];
  n_views: number;
  spacing_mm: number;
  datum_camera: number;
  datum_view: number;
  views: JointView[];
  n_resolved: number;
  n_views_total: number;
  errors: string[];
  error?: string;
  /** "no_cached_detections" when a cached_only probe missed — a quiet non-error. */
  reason?: string;
  /**
   * On a success: why a `refresh` (Re-detect) did not use the stored joint inputs, because the
   * inputs.mat was made by an older PIVTOOLs or is damaged; null otherwise.
   */
  clicks_ignored?: unknown;
}

/**
 * Generate-job status. While running it carries progress/processed/total; on completion the
 * driver's result fields are merged in at the top level (job_manager.complete_job stores
 * **final_data flat), so per_camera_rms etc. read straight off the status payload.
 */
export interface JointJobStatus {
  status: "starting" | "running" | "completed" | "failed";
  progress?: number;
  processed?: number;
  total?: number;
  // Completion fields (pinhole + polynomial)
  model_type?: "pinhole" | "polynomial";
  cameras?: number[];
  per_camera_rms?: Record<string, number>;
  rms_units?: "px" | "mm";
  rms_px?: number;
  converged?: boolean;
  cross_camera_board_agreement_mm?: number;
  n_board_dots?: number;
  paths?: string[];
  /** Pinhole only; null for polynomial. */
  pose_diversity?: JointPoseDiversity | null;
  /** [camera, 1-based frame] views outside the solve (no detection, or not anchored to the global grid). */
  excluded_views?: [number, number][];
  /**
   * On completion: camera number (as a string) -> "<Type>: <message>" for each camera whose
   * views could not be read again for the proof figures, so its detection overlay and dewarp
   * figures were not written; empty when every camera's were. The calibration is unaffected.
   */
  figures_skipped?: Record<string, string>;
  /**
   * On completion: figure file (or figure folder) -> "<Type>: <message>" for each proof figure
   * that could not be written; empty when every one was. Checked when the job completes.
   */
  figures_unwritten?: FiguresUnwritten;
  /** Why the job failed; every failed status carries it (the poll refuses one that does not). */
  error?: string;
}

/**
 * Pose-diversity diagnostic from the joint pinhole solve (a detector, not a grade). `null`
 * on the model payload means the record predates the diagnostic -- show nothing, never an
 * all-clear. Metric maps are keyed by camera number as a string; NaN arrives as null.
 */
export interface JointPoseDiversity {
  degenerate: boolean;
  cameras: number[];
  flag_low_tilt: Record<string, boolean>;
  flag_single_azimuth: Record<string, boolean>;
  flag_constant_standoff: Record<string, boolean>;
  tilt_deg_median: Record<string, number | null>;
  tilt_anisotropy: Record<string, number | null>;
  standoff_range_fraction: Record<string, number | null>;
  /** [camera, view] pairs whose rms exceeds 2x their camera's median. */
  flagged_views: [number, number][];
  view_rms_px: Record<string, number | null>;
  board_planarity_rms_mm: number | null;
  /** The CLI's plain-text report, verbatim. */
  report: string;
}

/** Per-camera polynomial parameters for the joint results panel (the actual fitted cubic). */
export interface JointPolynomialParams {
  model_type: "polynomial";
  /** 10-term cubic coefficients, basis [1, s, s², s³, t, t², t³, s·t, s²·t, s·t²]. */
  coeffs_x: number[];
  coeffs_y: number[];
  /** Pixel normalisation: s = (x - x0) / sx, t = (y - y0) / sy. */
  x0: number;
  sx: number;
  y0: number;
  sy: number;
  rms_x_mm: number;
  rms_y_mm: number;
  image_width: number;
  image_height: number;
}

/** Per-camera pinhole parameters for the joint results panel (intrinsics + extrinsics). */
export interface JointCameraParams {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** [k1, k2, p1, p2, k3] */
  dist: number[];
  image_size: [number, number];
  rms_px: number;
  /** Camera centre in the world/board frame, mm (C = -R^T t). */
  position_mm: [number, number, number];
  /** World->camera orientation, Tait-Bryan euler degrees (cv2.RQDecomp3x3). */
  rotation_deg: [number, number, number];
}

export interface JointModel {
  exists: boolean;
  /** With `exists: false`: a saved model is there but refused (older PIVTOOLs, unreadable), and why. */
  error?: string;
  model_type?: "pinhole" | "polynomial";
  board?: string;
  cameras?: number[];
  // Pinhole
  per_camera_rms?: Record<string, number>;
  rms_px?: number;
  spacing_mm?: number;
  board_release?: string;
  converged?: boolean;
  cross_camera_board_agreement_mm?: number;
  n_board_dots?: number;
  image_sizes?: Record<string, [number, number]>;
  /** Pinhole: full per-camera intrinsics + extrinsics. Polynomial: fitted cubic + per-axis mm RMS. */
  per_camera?: Record<string, JointCameraParams | JointPolynomialParams>;
  /** Pinhole only: pairwise camera-centre distances, keyed "a-b". */
  baselines_mm?: Record<string, number>;
  /** Pinhole only. null = record predates the diagnostic; absent for polynomial. */
  pose_diversity?: JointPoseDiversity | null;
  /** [camera, 1-based frame] views outside the solve (no detection, or not anchored to the global grid). */
  excluded_views?: [number, number][];
  /** Polynomial only: configured cameras with no saved per-camera record (model is partial). */
  missing_cameras?: number[];
}

const POLL_MS = 700;

function qs(o: Record<string, unknown>): string {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  });
  return p.toString();
}

interface JointGenerateStart {
  success: boolean;
  job_id?: string;
  error?: string;
}

export function useJointCalibration() {
  const [resolveData, setResolveData] = useState<JointResolveResult | null>(null);
  const [resolving, setResolving] = useState(false);
  // Why the last Re-detect did not use the stored joint inputs, or null. Only a refresh reads
  // past an unusable inputs.mat, so the other resolves leave it as it is.
  const [clicksIgnored, setClicksIgnored] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<JointJobStatus | null>(null);
  const [model, setModel] = useState<JointModel | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Monotonic token: only the latest loadModel call may write `model` (older in-flight
  // responses that resolve later are discarded), so a fast model_type/camera switch can't
  // land a stale model.
  const modelReqRef = useRef(0);
  const calibrationFailure = useCalibrationFailure();

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  /** Detect-all (cached server-side) + resolve the global grid for the live overlay. */
  const resolveGrid = useCallback(
    async (body: JointRequest): Promise<JointResolveResult | null> => {
      const refresh = body.refresh === true;
      setResolving(true);
      setError(null);
      if (refresh) setClicksIgnored(null);
      try {
        const data = await postJson<JointResolveResult>(`${BASE}/joint/resolve_grid`, body);
        if (data.success && refresh) setClicksIgnored(readClicksIgnored(data.clicks_ignored, "resolve_grid"));
        if (!data.success) {
          if (data.reason === "no_cached_detections") {
            // Automatic cached-only probe missed — nothing detected yet. Quiet by design:
            // the viewer-bar hint tells the user to press Detect, no error banner.
            setResolveData(null);
            return null;
          }
          if (typeof data.error !== "string" || data.error === "") {
            throw new Error(`resolve_grid answered success false with neither an error nor a reason (${JSON.stringify(data.reason)})`);
          }
          setError(data.error);
          setResolveData(null);
          return null;
        }
        // Each view's outcome is read where the world-frame picker needs it; check them all here
        // so a malformed reply is refused once, visibly, instead of breaking a later render.
        data.views.forEach(jointViewOutcome);
        setResolveData(data);
        return data;
      } catch (e) {
        setError(calibrationFailure(body.source_path_idx, e));
        setResolveData(null);
        return null;
      } finally {
        setResolving(false);
      }
    },
    [calibrationFailure],
  );

  /** Load the saved joint model (pinhole JointRecord or per-camera polynomial) for display. */
  const loadModel = useCallback(
    async (query: JointRequest): Promise<JointModel | null> => {
      const token = ++modelReqRef.current;
      try {
        const data = await fetchJson<JointModel>(`${BASE}/joint/model?${qs(query)}`);
        if (modelReqRef.current !== token) return data; // superseded — don't clobber a newer load
        setModel(data);
        setError(null); // a successful current load clears any stale error
        return data;
      } catch (e) {
        if (modelReqRef.current === token) setError(calibrationFailure(query.source_path_idx, e));
        return null;
      }
    },
    [calibrationFailure],
  );

  /**
   * Start the joint solve as a background job and poll until it ends. `onComplete` fires
   * once with the final status (use it to refresh the saved model). A new generate cancels
   * any in-flight poll so two runs never interleave.
   */
  const generate = useCallback(
    async (
      body: JointRequest,
      onComplete?: (status: JointJobStatus) => void,
    ): Promise<void> => {
      stopPolling();
      setError(null);
      setJobStatus({ status: "starting", progress: 0 });
      let jobId: string;
      try {
        const start = await postJson<JointGenerateStart>(`${BASE}/joint/generate`, body);
        if (!start.success) {
          setJobStatus({ status: "failed", error: backendError(start.error, "joint/generate answered success false") });
          return;
        }
        if (typeof start.job_id !== "string" || start.job_id === "") {
          throw new Error(`joint/generate answered success with job_id ${JSON.stringify(start.job_id)}, not a job`);
        }
        jobId = start.job_id;
      } catch (e) {
        setJobStatus({ status: "failed", error: calibrationFailure(body.source_path_idx, e) });
        return;
      }
      // Capture this interval's handle. A status fetch already in flight when the timer is
      // cleared (a newer generate, or unmount) still resolves and would otherwise setJobStatus
      // after its context was superseded — the handle check discards those late writes.
      const handle = setInterval(async () => {
        let status: JointJobStatus;
        try {
          status = await fetchJson<JointJobStatus>(`${BASE}/joint/generate/status/${jobId}`);
          if (status.status === "completed") {
            readFiguresUnwritten(status.figures_unwritten, "joint/generate/status");
          }
          // A failed job names why; one that does not throws here and is shown as the failure.
          if (status.status === "failed") backendError(status.error, "joint/generate/status answered a failed job");
        } catch (e) {
          status = { status: "failed", error: errorMessage(e) };
        }
        if (pollRef.current !== handle) return; // superseded by a newer generate / unmount
        setJobStatus(status);
        if (status.status === "completed" || status.status === "failed") {
          stopPolling();
          if (status.status === "completed") onComplete?.(status);
        }
      }, POLL_MS);
      pollRef.current = handle;
    },
    [stopPolling, calibrationFailure],
  );

  const clearResolve = useCallback(() => {
    setResolveData(null);
    setClicksIgnored(null);
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  return {
    resolveData,
    resolving,
    clicksIgnored,
    jobStatus,
    generating: jobStatus?.status === "running" || jobStatus?.status === "starting",
    model,
    error,
    setError,
    resolveGrid,
    generate,
    loadModel,
    clearResolve,
  };
}

/** The joint solve is the Planar tab's multi-camera route; its requests name that method. */
const JOINT_METHOD = "planar";

/**
 * The world X, Y (mm) of a joint ChArUco solve's origin, stored with the joint inputs: read from
 * `GET /calibration/joint/inputs` (`origin_mm`, [X, Y] or null for (0, 0)) and written by
 * `POST /calibration/joint/inputs/save`. The origin is the board's bottom-left corner as the
 * datum view shows it: the inner ChArUco corner with the least X and Y once +X is the board axis
 * nearest image-right and +Y the one nearest image-up. A dot board's origin is the datum clicks'
 * origin_mm instead (useJointGridSpec).
 */
export function useJointCharucoOrigin(sourcePathIdx: number, sourcePath: string, enabled: boolean) {
  const calibrationFailure = useCalibrationFailure();
  // The source the origin belongs to: its index and the directory that index resolves to (an
  // in-place path edit is a new source).
  const sourceKey = JSON.stringify([sourcePathIdx, sourcePath]);
  const [stored, setStored] = useState<[number, number] | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Bumped by Retry, to read the current source's origin again after a failed read.
  const [loadAttempt, setLoadAttempt] = useState(0);
  // The source on screen now: a save's reply for another source must not show as this one's.
  const sourceRef = useRef(sourceKey);
  useEffect(() => { sourceRef.current = sourceKey; }, [sourceKey]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    // Another source's origin is not this one's: nothing is shown, and nothing can be saved,
    // until this source's reads.
    setStored(null);
    setLoaded(false);
    setLoadError(null);
    setSaveError(null);
    (async () => {
      try {
        const data = await fetchJson<{ origin_mm?: unknown }>(
          `${BASE}/joint/inputs?method=${JOINT_METHOD}&source_path_idx=${sourcePathIdx}`,
        );
        if (!live) return;
        const o = data.origin_mm;
        if (o === undefined) throw new Error("the joint inputs reply carries no origin_mm");
        if (o !== null && !(Array.isArray(o) && o.length === 2 && o.every((v) => typeof v === "number"))) {
          throw new Error(`the joint inputs reply's origin_mm is ${JSON.stringify(o)}, not [X, Y] or null`);
        }
        setStored(o as [number, number] | null);
        setLoaded(true);
      } catch (e) {
        if (live) setLoadError(`The ChArUco origin could not be read: ${calibrationFailure(sourcePathIdx, e)}`);
      }
    })();
    return () => { live = false; };
  }, [enabled, sourceKey, sourcePathIdx, loadAttempt, calibrationFailure]);

  /** Read the current source's origin again (after a failed read). */
  const retry = useCallback(() => setLoadAttempt((n) => n + 1), []);

  /** Store `originMm` ([X, Y] mm, or null for (0, 0)); resolves whether it was stored. */
  const save = useCallback(async (originMm: [number, number] | null): Promise<boolean> => {
    const savedFor = sourceKey;
    setSaving(true);
    setSaveError(null);
    try {
      const data = await postJson(`${BASE}/joint/inputs/save`, {
        method: JOINT_METHOD, source_path_idx: sourcePathIdx, origin_mm: originMm,
      });
      if (!data.success) throw new Error(backendError(data.error, "joint/inputs/save answered success false"));
      // Stored in the source it was saved for; shown only while that source is still on screen.
      if (sourceRef.current === savedFor) setStored(originMm);
      return true;
    } catch (e) {
      // Named by its folder: a reply that lands after a source switch shows on the new source.
      setSaveError(`The ChArUco origin for ${sourcePath} was not saved: ${calibrationFailure(sourcePathIdx, e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }, [sourceKey, sourcePathIdx, sourcePath, calibrationFailure]);

  return { stored, loaded, loadError, saveError, saving, save, retry };
}
