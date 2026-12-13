"use client";

/**
 * Calibration apply jobs that outlive the tab that started them.
 *
 * Radix `TabsContent` unmounts inactive tabs, so a job id held in a tab hook was lost on every
 * tab switch while the backend job kept running. This provider sits above the tabs (beside
 * `PivJobProvider` in `app/page.tsx`) and owns every calibration apply job:
 *
 *   - one job per *slot* (method + calibration source + cameras + target datasets, and the folder
 *     text they had at launch), keyed by {@link slotKey}. Slots sharing method, source index and
 *     cameras form a *family* (one tab's apply action): applying to dataset b while dataset a runs
 *     is a different slot, so both run;
 *   - a finished job is shown only while the calibration source folder and the target datasets'
 *     source and base paths still hold the text it was launched on (`applyJobShown`); a running
 *     job is always shown, named by the folders it was launched on;
 *   - polled here, so progress continues while the tab is hidden;
 *   - persisted to localStorage with its slot and launch folders, so a page reload resumes
 *     polling (same pattern and 24 h cutoff as `PivJobContext`);
 *   - cancellable through `POST /calibration/apply/cancel/<job_id>`.
 *
 * Starting a job while its slot is running is refused here; the backend's overlap guard in
 * `apply_model` (jobs whose output directories overlap) is the authority, and its refusal is shown
 * as the new slot's failed status.
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { ApiError, errorMessage, fetchJson, postJson } from "@/lib/api";
import {
  ApplyJobStatus,
  JobStart,
  POLL_INTERVAL_MS,
  isApplyJobActive,
  isStartRefusal,
  parseJobStart,
  readApplyJobStatus,
} from "@/lib/applyJob";
import { ApplyLaunch, ConfigPaths, applyJobShown, launchedPaths } from "@/lib/jobPaths";

const STALE_JOB_HOURS = 24;
const STORAGE_KEY = "pivtools_calibration_jobs";

/** Which model a job applies: one calibration method's model (planar, stereo, scale_factor) for one source and camera set. */
export interface CalibrationJobFamily {
  method: string;
  sourcePathIdx: number;
  /** The calibration source folder at `sourcePathIdx`, as the tab shows it. */
  calibrationSource: string;
  /** Stereo pair, or empty for a mono apply (the backend applies every camera of the method). */
  cameras?: number[];
}

/** One apply job: a family's model applied to these datasets. */
export interface CalibrationJobSlot extends CalibrationJobFamily {
  /** Indices into `paths.base_paths`, sorted ascending; sent as the request's `active_paths`. */
  datasets: number[];
}

/** A family member that has run this session and is shown: its target datasets and latest state. */
export interface CalibrationFamilyJob {
  /** The slot's key, which {@link CalibrationJobContextType.cancelApply} takes. */
  key: string;
  datasets: number[];
  /** The folders it was launched on. */
  launch: ApplyLaunch;
  /** The config and the tab still name those folders (false only for a running job). */
  pathsMatch: boolean;
  status: ApplyJobStatus;
  /** True between the cancel request and the backend reporting the job settled. */
  cancelRequested: boolean;
  /** Why the last cancel request failed. */
  cancelError: string | null;
}

interface SlotState {
  slot: CalibrationJobSlot;
  launch: ApplyLaunch;
  jobId: string | null;
  status: ApplyJobStatus | null;
  /** True between the cancel request and the backend reporting the job settled. */
  cancelRequested: boolean;
  /** Why the last cancel request failed; cleared by the next request or a new job. */
  cancelError: string | null;
}

interface StoredJob {
  jobId: string;
  timestamp: number;
  slot: CalibrationJobSlot;
  launch: ApplyLaunch;
}

interface CalibrationJobContextType {
  /**
   * Every slot of the family that has a status this session and is shown, in first-start
   * order: running ones always, finished ones while their folders match (`applyJobShown`).
   */
  jobsFor: (family: CalibrationJobFamily) => CalibrationFamilyJob[];
  /**
   * POST `/calibration/apply` with `payload` through `post` and poll the job under `slot`. The
   * route reads the source's settings file, so a tab whose settings save is debounced passes a
   * `post` that lands that save first; a `post` that throws is shown as the job's failure.
   */
  startApply: (slot: CalibrationJobSlot, payload: Record<string, unknown>, post: typeof postJson) => Promise<void>;
  /** Ask the backend to stop the job's run; polling reports the final state. */
  cancelApply: (job: CalibrationFamilyJob) => Promise<void>;
}

const CalibrationJobContext = createContext<CalibrationJobContextType | null>(null);

/** Stable identity of a family: method, source index and the (ordered as given) cameras. */
function familyKey(family: CalibrationJobFamily): string {
  return `${family.method}|${family.sourcePathIdx}|${(family.cameras ?? []).join(",")}`;
}

/** Stable identity of a slot: its family key, the target datasets, then the folder text at launch. */
function slotKey(slot: CalibrationJobSlot, launch: ApplyLaunch): string {
  return `${familyKey(slot)}|${slot.datasets.join(",")}|${JSON.stringify(launch)}`;
}

function failedStatus(error: string): ApplyJobStatus {
  return { status: "failed", progress: 0, processed_units: 0, total_units: null, error };
}

/** The backend refused to start: no job exists and nothing was written. */
function refusedStatus(error: string): ApplyJobStatus {
  return { ...failedStatus(error), refused: true };
}

/*
 * localStorage only lets a running job be resumed after a page reload. It can be unavailable
 * (private window, blocked site data, quota), and that must never turn a started job into a
 * failed one or break a status poll: every access is guarded and logged.
 */
function readStored(): Record<string, StoredJob> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, StoredJob>) : {};
  } catch (e) {
    console.error("Unreadable stored calibration jobs; discarding:", errorMessage(e));
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (removeErr) {
      console.error("Could not clear stored calibration jobs:", errorMessage(removeErr));
    }
    return {};
  }
}

function writeStored(jobs: Record<string, StoredJob>): void {
  try {
    if (Object.keys(jobs).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(jobs));
  } catch (e) {
    console.error("Could not store calibration jobs; running jobs will not resume after a reload:",
      errorMessage(e));
  }
}

function storeJob(key: string, job: StoredJob): void {
  writeStored({ ...readStored(), [key]: job });
}

function forgetJob(key: string): void {
  const jobs = readStored();
  delete jobs[key];
  writeStored(jobs);
}

export function useCalibrationJobs(): CalibrationJobContextType {
  const ctx = useContext(CalibrationJobContext);
  if (!ctx) throw new Error("useCalibrationJobs must be used within a CalibrationJobProvider");
  return ctx;
}

interface CalibrationJobProviderProps {
  children: ReactNode;
  /** The config's dataset lists (`paths.source_paths`, `paths.base_paths`) as saved. */
  paths: ConfigPaths;
}

export function CalibrationJobProvider({ children, paths }: CalibrationJobProviderProps) {
  const [slots, setSlots] = useState<Record<string, SlotState>>({});
  // Read when a job starts, to record the folders it is launched on.
  const pathsRef = useRef(paths);
  useEffect(() => {
    pathsRef.current = paths;
  }, [paths]);
  // Mirror for the poll loop and the start guard, which must not read a stale closure.
  const slotsRef = useRef(slots);
  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  // A patch to a slot that exists; `create` names the slot and launch of a new one.
  const setSlot = useCallback((
    key: string, patch: Partial<SlotState>, create?: { slot: CalibrationJobSlot; launch: ApplyLaunch },
  ) => {
    setSlots(prev => {
      const base: SlotState | undefined = prev[key]
        ?? (create && { ...create, jobId: null, status: null, cancelRequested: false, cancelError: null });
      if (!base) throw new Error(`calibration job slot ${key} was patched before it was created`);
      return { ...prev, [key]: { ...base, ...patch } };
    });
  }, []);

  // One status read for a slot. Settled jobs are dropped from storage; an unknown job id
  // (backend restarted, in-memory registry gone) is shown as failed, never silently cleared.
  const pollOnce = useCallback(async (key: string, jobId: string) => {
    try {
      const data = await fetchJson(`/backend/calibration/apply/status/${jobId}`);
      if (slotsRef.current[key]?.jobId !== jobId) return; // superseded by a newer job
      const status = readApplyJobStatus(data);
      const settled = !isApplyJobActive(status);
      setSlot(key, { status, ...(settled ? { cancelRequested: false } : {}) });
      if (settled) forgetJob(key);
    } catch (e) {
      if (slotsRef.current[key]?.jobId !== jobId) return;
      const msg = e instanceof ApiError && e.status === 404
        ? `Apply job ${jobId} is no longer known to the backend (was it restarted?). Check the output before re-running.`
        : `Lost contact with apply job ${jobId}: ${errorMessage(e)}`;
      setSlot(key, { status: failedStatus(msg), cancelRequested: false });
      forgetJob(key);
    }
  }, [setSlot]);

  // Single poll loop over every active slot.
  const hasActive = Object.values(slots).some(s => s.jobId && s.status && isApplyJobActive(s.status));
  useEffect(() => {
    if (!hasActive) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const active = Object.entries(slotsRef.current).filter(
        ([, s]) => s.jobId && s.status && isApplyJobActive(s.status),
      );
      await Promise.all(active.map(([key, s]) => pollOnce(key, s.jobId as string)));
      if (!cancelled) timer = setTimeout(tick, POLL_INTERVAL_MS);
    };
    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [hasActive, pollOnce]);

  // Resume jobs persisted by an earlier page load.
  useEffect(() => {
    const stored = readStored();
    const fresh: Record<string, StoredJob> = {};
    for (const [key, job] of Object.entries(stored)) {
      const hours = (Date.now() - job.timestamp) / (1000 * 60 * 60);
      if (hours > STALE_JOB_HOURS) continue;
      // A record without its slot and launch folders cannot be named or matched to a tab.
      if (!job.slot || !job.launch) {
        console.warn(`Stored calibration job ${job.jobId} has no slot or launch folders; not resuming.`);
        continue;
      }
      fresh[key] = job;
    }
    writeStored(fresh);
    for (const [key, job] of Object.entries(fresh)) {
      // 'starting' marks the slot active so the poll loop picks it up and reads the real state.
      setSlot(key, {
        jobId: job.jobId,
        status: { status: "starting", progress: 0, processed_units: 0, total_units: null },
        cancelRequested: false,
        cancelError: null,
      }, { slot: job.slot, launch: job.launch });
    }
  }, [setSlot]);

  const jobsFor = useCallback((family: CalibrationJobFamily): CalibrationFamilyJob[] => {
    const wanted = familyKey(family);
    const out: CalibrationFamilyJob[] = [];
    for (const [key, s] of Object.entries(slots)) {
      if (familyKey(s.slot) !== wanted || !s.status) continue;
      const pathsMatch = applyJobShown(false, s.launch, family.calibrationSource, paths);
      if (!applyJobShown(isApplyJobActive(s.status), s.launch, family.calibrationSource, paths)) continue;
      out.push({
        key,
        datasets: s.slot.datasets,
        launch: s.launch,
        pathsMatch,
        status: s.status,
        cancelRequested: s.cancelRequested,
        cancelError: s.cancelError,
      });
    }
    return out;
  }, [slots, paths]);

  const startApply = useCallback(async (
    slot: CalibrationJobSlot, payload: Record<string, unknown>, post: typeof postJson,
  ) => {
    const launch: ApplyLaunch = {
      calibrationSource: slot.calibrationSource,
      datasets: launchedPaths(slot.datasets, pathsRef.current),
    };
    const key = slotKey(slot, launch);
    const current = slotsRef.current[key]?.status;
    if (current && isApplyJobActive(current)) return; // one job per slot; button is disabled too
    setSlot(key, {
      jobId: null,
      status: { status: "starting", progress: 0, processed_units: 0, total_units: null },
      cancelRequested: false,
      cancelError: null,
    }, { slot, launch });
    let start: JobStart;
    try {
      start = parseJobStart(await post("/backend/calibration/apply", payload), "calibration apply");
    } catch (e) {
      // A 400 is a refusal (e.g. a .pivraw run the reader refuses): its text says why.
      // Anything else failed outright.
      setSlot(key, { status: isStartRefusal(e) ? refusedStatus(errorMessage(e)) : failedStatus(errorMessage(e)) });
      return;
    }
    if (start.kind === "refused") {
      setSlot(key, { status: refusedStatus(start.error) });
      return;
    }
    storeJob(key, { jobId: start.jobId, timestamp: Date.now(), slot, launch });
    setSlot(key, {
      jobId: start.jobId,
      status: { status: "starting", progress: 0, processed_units: 0, total_units: null },
    });
  }, [setSlot]);

  const cancelApply = useCallback(async (job: CalibrationFamilyJob) => {
    const key = job.key;
    const jobId = slotsRef.current[key]?.jobId;
    if (!jobId) return;
    setSlot(key, { cancelRequested: true, cancelError: null });
    try {
      await postJson(`/backend/calibration/apply/cancel/${jobId}`, {});
    } catch (e) {
      setSlot(key, { cancelRequested: false, cancelError: `Cancel failed: ${errorMessage(e)}` });
    }
  }, [setSlot]);

  return (
    <CalibrationJobContext.Provider value={{ jobsFor, startApply, cancelApply }}>
      {children}
    </CalibrationJobContext.Provider>
  );
}
