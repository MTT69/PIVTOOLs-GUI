import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import { type StoredJob, codeChangeOf, listedPairs, readStoredJob, startFailureText } from "@/lib/pivJob";

const HOUR = 3600 * 1000;
const job: StoredJob = {
  jobId: "piv_1", timestamp: 0, activePaths: [0], cameras: [1, 2],
  launchedPaths: [{ index: 0, source: "/raw/a", base: "/out/a" }],
  test: { end: "last", pairs: { from: 1996, to: 2000 } },
};

describe("readStoredJob", () => {
  it("gives a test back with its pairs", () => {
    expect(readStoredJob(JSON.stringify(job), HOUR)).toEqual(job);
    expect(readStoredJob(JSON.stringify({ ...job, test: null }), HOUR)?.test).toBeNull();
  });

  it("drops a job started over a day ago", () => {
    expect(readStoredJob(JSON.stringify(job), 25 * HOUR)).toBeNull();
  });

  it("drops a record without what the job was started on", () => {
    expect(readStoredJob(JSON.stringify({ ...job, cameras: undefined }), 0)).toBeNull();
    expect(readStoredJob(JSON.stringify({ ...job, test: undefined }), 0)).toBeNull();
    expect(readStoredJob("{", 0)).toBeNull();
  });
});

describe("a refused start", () => {
  it("shows the refusal as it comes", () => {
    const refusal = ["Refusing to start the test run.", "  - D:/out/test_first holds files"].join("\n");
    expect(startFailureText(new ApiError(refusal, 400, { success: false, error: refusal }))).toBe(refusal);
  });

  it("shows the sentence of a job already running", () => {
    const message = "PIV job piv_1 is still running.";
    expect(startFailureText(new ApiError('409 CONFLICT: {"message"', 409, { status: "busy", message }))).toBe(message);
  });

  it("tells a code change from any other refusal", () => {
    const body = { status: "code_version_changed", error: "x", old: "0.7.0", new: "0.8.0" };
    expect(codeChangeOf(new ApiError("x", 409, body))).toEqual({ old: "0.7.0", new: "0.8.0" });
    expect(codeChangeOf(new ApiError("x", 409, { status: "busy" }))).toBeNull();
  });
});

it("reads the pair numbers of the listed vector files", () => {
  expect(listedPairs(["02000.mat", "01996.mat", "coordinates.mat"])).toEqual([1996, 2000]);
  expect(() => listedPairs(undefined)).toThrow("no files list");
});
