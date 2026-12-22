import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api";
import {
  JOB_LOST, JOB_POLL_MS, JOB_STARTING, type JobStatus, detectProgressText, modelStepText, pollJob, readDetectViewsStart,
  readJobStatus, viewCount,
} from "@/lib/detectJob";

const ROUTE = "detect_views/status";

/** A status body as `_job_status_response` sends it. */
const body = (over: Record<string, unknown>) => ({
  job_type: "calibration_detect_views", progress: 0, stage: "starting", error: null, ...over,
});

describe("readJobStatus", () => {
  it("reads a job just started, before it counts anything", () => {
    expect(readJobStatus({ status: "starting" }, ROUTE)).toMatchObject({ status: "starting", processed: null, total: null, error: null });
  });

  it("reads a running job's count", () => {
    expect(readJobStatus(body({ status: "running", processed: 3, total: 14, stage: "cam1_frame3" }), ROUTE))
      .toMatchObject({ status: "running", processed: 3, total: 14, error: null });
  });

  it("keeps a completed job's whole body: it carries the detection", () => {
    const done = body({ status: "completed", processed: 14, total: 14, success: true, by_camera: { 1: {} } });
    expect(readJobStatus(done, ROUTE).body).toEqual(done);
  });

  it("reads a failed job's error", () => {
    expect(readJobStatus(body({ status: "failed", processed: 2, total: 14, error: "ViewDetectionFailed: camera 1 frame 2: x" }), ROUTE))
      .toMatchObject({ status: "failed", error: "ViewDetectionFailed: camera 1 frame 2: x" });
  });

  it("reads the job's stage, null when it sends none", () => {
    expect(readJobStatus(body({ status: "running", stage: "cam1_loading" }), ROUTE).stage).toBe("cam1_loading");
    expect(readJobStatus({ status: "starting" }, ROUTE).stage).toBeNull();
  });

  it("reads the time left and the time elapsed, null while the job has none", () => {
    expect(readJobStatus(body({ status: "running", estimated_remaining: 118.4, elapsed_time: 12.5 }), ROUTE))
      .toMatchObject({ remainingS: 118.4, elapsedS: 12.5 });
    expect(readJobStatus(body({ status: "running", estimated_remaining: null }), ROUTE))
      .toMatchObject({ remainingS: null, elapsedS: null });
    expect(() => readJobStatus(body({ status: "running", estimated_remaining: "soon" }), ROUTE)).toThrow(/estimated_remaining/);
    expect(() => readJobStatus(body({ status: "running", elapsed_time: -1 }), ROUTE)).toThrow(/elapsed_time/);
  });

  it("refuses a stage that is not text", () => {
    expect(() => readJobStatus(body({ status: "running", stage: 3 }), ROUTE)).toThrow(/stage/);
  });

  it("refuses a status it does not know, a count that is not a count, and a failure without its error", () => {
    expect(() => readJobStatus({ status: "paused" }, ROUTE)).toThrow(/detect_views\/status.*paused/);
    expect(() => readJobStatus(body({ status: "running", processed: -1, total: 14 }), ROUTE)).toThrow(/processed/);
    expect(() => readJobStatus(body({ status: "running", processed: 1, total: 1.5 }), ROUTE)).toThrow(/total/);
    expect(() => readJobStatus(body({ status: "failed", error: null }), ROUTE)).toThrow(/error/);
    expect(() => readJobStatus("nope", ROUTE)).toThrow(/detect_views\/status/);
  });
});

const status = (s: Partial<JobStatus>): JobStatus => ({
  status: "running", processed: null, total: null, stage: null, remainingS: null, elapsedS: null, error: null, body: {}, ...s,
});

describe("detectProgressText", () => {
  it("says nothing when no job runs", () => {
    expect(detectProgressText(null)).toBeNull();
  });

  it("says the detection is starting before the job exists, and while it starts", () => {
    expect(detectProgressText(JOB_STARTING)).toBe("Starting detection…");
    expect(detectProgressText(status({ status: "starting", processed: 0, total: 14, stage: "starting" }))).toBe("Starting detection…");
  });

  it("says the images are being read while nothing is detected yet, not a count stuck at 0", () => {
    // Flat Detect: every image of the set first; stepped Detect: every pose's image first.
    expect(detectProgressText(status({ processed: 0, total: 14, stage: "loading" }))).toBe("Reading 14 images…");
    expect(detectProgressText(status({ processed: null, total: null, stage: "loading" }))).toBe("Reading images…");
    expect(detectProgressText(status({ processed: 0, total: 14, stage: "cam1_loading" }))).toBe("Reading camera 1's images…");
  });

  it("says detection is starting once the images are read, before the first view lands", () => {
    expect(detectProgressText(status({ processed: 0, total: 14, stage: "cam1_detecting" }))).toBe("Starting detection on camera 1…");
    expect(detectProgressText(status({ processed: 0, total: 14, stage: "detecting" }))).toBe("Starting detection…");
  });

  it("keeps the count beside the words once views are done (a second camera being read)", () => {
    expect(detectProgressText(status({ processed: 7, total: 14, stage: "cam2_loading" })))
      .toBe("Reading camera 2's images… (7 of 14 done)");
    expect(detectProgressText(status({ processed: 7, total: 14, stage: "cam2_detecting" })))
      .toBe("Starting detection on camera 2… (7 of 14 done)");
  });

  it("counts under a stage that stays the same while views land (a multi-camera Detect)", () => {
    expect(detectProgressText(status({ processed: 3, total: 14, stage: "detecting" }))).toBe("Detecting 3 of 14");
    expect(detectProgressText(status({ processed: 7, total: 14, stage: "loading" }))).toBe("Reading images… (7 of 14 done)");
  });

  it("says the detection is starting while the job has named no stage and counted nothing", () => {
    expect(detectProgressText(status({ processed: 0, total: 14, stage: null }))).toBe("Starting detection…");
  });

  it("counts the views detected so far as they land", () => {
    expect(detectProgressText(status({ processed: 3, total: 14, stage: "cam1_frame3" }))).toBe("Detecting 3 of 14");
    expect(detectProgressText(status({ processed: 9, total: 16, stage: "cam2_frame1" }))).toBe("Detecting 9 of 16");
  });

  it("says the detections are being saved at the end", () => {
    expect(detectProgressText(status({ processed: 14, total: 14, stage: "saving" }))).toBe("Saving…");
  });

  it("falls back to the count on a stage it does not know, never to nothing", () => {
    expect(detectProgressText(status({ processed: 3, total: 14, stage: "fitting" }))).toBe("Detecting 3 of 14");
    expect(detectProgressText(status({ processed: 0, total: 14, stage: "cam1_framex" }))).toBe("Detecting 0 of 14");
    expect(detectProgressText(status({ processed: 3, total: 14, stage: null }))).toBe("Detecting 3 of 14");
    expect(detectProgressText(status({ stage: "mystery" }))).toBe("Starting detection…");
  });

  it("says when every view is detected", () => {
    expect(detectProgressText(status({ status: "completed", processed: 14, total: 14, stage: "saving" }))).toBe("Detected 14 of 14");
  });

  it("says how far a failed detection got", () => {
    expect(detectProgressText(status({ status: "failed", processed: 2, total: 14, error: "x" }))).toBe("Detection failed after 2 of 14");
    expect(detectProgressText(status({ status: "failed", error: "x" }))).toBe("Detection failed");
  });
});

describe("modelStepText", () => {
  it("says each step of a model build in plain words", () => {
    expect(modelStepText(JOB_STARTING)).toBe("Starting…");
    expect(modelStepText(status({ stage: null }))).toBe("Starting…");
    expect(modelStepText(status({ stage: "loading" }))).toBe("Reading the images");
    expect(modelStepText(status({ stage: "detecting", processed: 0, total: 14 }))).toBe("Starting detection…");
    expect(modelStepText(status({ stage: "detecting", processed: 3, total: 14 }))).toBe("Detecting 3 of 14");
    expect(modelStepText(status({ stage: "fitting" }))).toBe("Fitting the camera model");
    expect(modelStepText(status({ stage: "figures" }))).toBe("Drawing the figures");
    expect(modelStepText(status({ stage: "saving" }))).toBe("Saving the model");
  });

  it("names a step it does not know as the job does, never nothing", () => {
    expect(modelStepText(status({ stage: "warping" }))).toBe("Working (warping)");
  });
});

describe("viewCount", () => {
  it("is the views done of how many, null while the job has not counted", () => {
    expect(viewCount(status({ processed: 12, total: 60 }))).toEqual({ done: 12, total: 60, percent: 20 });
    expect(viewCount(status({ processed: null, total: 60 }))).toBeNull();
    expect(viewCount(status({ processed: 0, total: 0 }))).toBeNull();
  });
});

describe("readDetectViewsStart", () => {
  it("reads a started job: its id and the views it will detect", () => {
    expect(readDetectViewsStart({ success: true, job_id: "abc", total: 14 })).toEqual({ kind: "started", jobId: "abc", total: 14 });
  });

  it("reads a refusal before any job started, with its sentence", () => {
    expect(readDetectViewsStart({ success: false, error: "No board chosen" })).toEqual({ kind: "refused", error: "No board chosen" });
  });

  it("refuses a start without a job id or count, and a refusal without its sentence", () => {
    expect(() => readDetectViewsStart({ success: true, total: 14 })).toThrow(/job_id/);
    expect(() => readDetectViewsStart({ success: true, job_id: "abc" })).toThrow(/total/);
    expect(() => readDetectViewsStart({ success: false })).toThrow(/error/);
    expect(() => readDetectViewsStart({})).toThrow(/success/);
  });
});

describe("pollJob", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("polls until the job completes, reporting every status, and answers the completed one", async () => {
    vi.useFakeTimers();
    const replies = [
      body({ status: "starting", processed: 0, total: 2 }),
      body({ status: "running", processed: 1, total: 2, stage: "cam1_frame1" }),
      body({ status: "completed", processed: 2, total: 2, stage: "saving", success: true }),
    ];
    const fetcher = vi.fn(async () => replies.shift());
    const seen: string[] = [];
    const done = pollJob("/s", ROUTE, { isCurrent: () => true, onStatus: (s) => seen.push(detectProgressText(s) ?? ""), fetcher });
    await vi.advanceTimersByTimeAsync(JOB_POLL_MS * 3);
    await expect(done).resolves.toMatchObject({ status: "completed", processed: 2 });
    expect(seen).toEqual(["Starting detection…", "Detecting 1 of 2", "Detected 2 of 2"]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("answers a failed job and stops", async () => {
    const fetcher = vi.fn(async () => body({ status: "failed", processed: 1, total: 4, error: "OSError: unreadable" }));
    await expect(pollJob("/s", ROUTE, { isCurrent: () => true, onStatus: () => {}, fetcher }))
      .resolves.toMatchObject({ status: "failed", error: "OSError: unreadable" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reads a job the server no longer knows (404) as failed, in plain words", async () => {
    const fetcher = vi.fn(async () => { throw new ApiError("job not found", 404, { error: "job not found" }); });
    await expect(pollJob("/s", ROUTE, { isCurrent: () => true, onStatus: () => {}, fetcher }))
      .resolves.toMatchObject({ status: "failed", error: JOB_LOST });
  });

  it("reads any other failed poll as failed with its message", async () => {
    const fetcher = vi.fn(async () => { throw new Error("network down"); });
    await expect(pollJob("/s", ROUTE, { isCurrent: () => true, onStatus: () => {}, fetcher }))
      .resolves.toMatchObject({ status: "failed", error: "network down" });
  });

  it("reads a status body it cannot read as failed, naming the route", async () => {
    const fetcher = vi.fn(async () => ({ status: "paused" }));
    const done = await pollJob("/s", ROUTE, { isCurrent: () => true, onStatus: () => {}, fetcher });
    expect(done?.status).toBe("failed");
    expect(done?.error).toMatch(/detect_views\/status.*paused/);
  });

  it("stops, answering null, once it is no longer current (unmount, a new Detect, an input change)", async () => {
    vi.useFakeTimers();
    let current = true;
    const fetcher = vi.fn(async () => body({ status: "running", processed: 1, total: 9 }));
    const onStatus = vi.fn();
    const done = pollJob("/s", ROUTE, { isCurrent: () => current, onStatus, fetcher });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    current = false;
    await vi.advanceTimersByTimeAsync(JOB_POLL_MS * 5);
    await expect(done).resolves.toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledTimes(1);
  });

  it("drops a reply that lands after it stopped being current", async () => {
    let current = true;
    const fetcher = vi.fn(async () => { current = false; return body({ status: "completed", processed: 1, total: 1 }); });
    const onStatus = vi.fn();
    await expect(pollJob("/s", ROUTE, { isCurrent: () => current, onStatus, fetcher })).resolves.toBeNull();
    expect(onStatus).not.toHaveBeenCalled();
  });
});
