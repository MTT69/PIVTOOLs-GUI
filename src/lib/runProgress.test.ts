import { describe, expect, it } from "vitest";
import { endedCount, placeText, progressView, readRunProgress } from "@/lib/runProgress";

const reply = (r: Record<string, unknown> = {}) => ({
  job_id: "piv_1", mode: "instantaneous", test: null, phase: "processing", done: 240, total: 2000, percent: 12,
  elapsed_s: 90.5, remaining_s: 700.2, pass: null, total_passes: null, step_elapsed_s: null,
  dataset_number: 1, dataset_total: 1, dataset_label: "Speed_10", camera: 1, full_run_estimate_s: null, quiet_s: null, ...r,
});
const view = (r?: Record<string, unknown>) => progressView(readRunProgress(reply(r)));
const ensemble = (r: Record<string, unknown>) => view({ mode: "ensemble", pass: 2, total_passes: 4, step_elapsed_s: 31, ...r });

describe("readRunProgress", () => {
  it("refuses a reply that breaks the contract, naming the field", () => {
    expect(() => readRunProgress(reply({ phase: "waiting" }))).toThrow(/phase is "waiting"/);
    expect(() => readRunProgress(reply({ done: "240" }))).toThrow(/done/);
    expect(() => readRunProgress(reply({ remaining_s: undefined }))).toThrow(/remaining_s/);
    expect(() => readRunProgress(null)).toThrow(/piv_progress/);
  });
});

describe("progressView", () => {
  it("counts an instantaneous run's pairs, with its time left", () => {
    expect(view()).toEqual({ text: "240 of 2000 pairs", percent: 12, remainingS: 700.2, elapsedS: null });
  });

  it("says the run is finishing once every pair is in", () => {
    expect(view({ done: 2000, percent: 100, remaining_s: 0 }))
      .toEqual({ text: "2000 of 2000 pairs, finishing", percent: null, remainingS: null, elapsedS: null });
  });

  it("gives no time left before there is a rate", () => {
    expect(view({ remaining_s: null }).remainingS).toBeNull();
  });

  it("says how long nothing has finished, in place of the time left", () => {
    expect(view({ remaining_s: null, quiet_s: 725 }))
      .toEqual({ text: "240 of 2000 pairs, none finished for 12 m 05 s", percent: 12, remainingS: null, elapsedS: null });
    expect(ensemble({ phase: "correlating", done: 374, total: 1000, percent: 37.4, remaining_s: null, quiet_s: 95 }).text)
      .toBe("Pass 2 of 4, correlating, no progress for 1 m 35 s");
  });

  it("names an ensemble run's pass and step", () => {
    expect(ensemble({ phase: "correlating", done: 374, total: 1000, percent: 37.4, remaining_s: 60 }))
      .toEqual({ text: "Pass 2 of 4, correlating", percent: 37, remainingS: 60, elapsedS: null });
    expect(ensemble({ phase: "fitting", done: null, total: null, percent: null, remaining_s: null }))
      .toEqual({ text: "Pass 2 of 4, fitting", percent: null, remainingS: null, elapsedS: 31 });
  });

  it("does not sit at 100 % while the planes are added up, nor show 100 % early", () => {
    expect(ensemble({ phase: "correlating", done: 100, total: 100, percent: 100, remaining_s: null }))
      .toMatchObject({ text: "Pass 2 of 4, adding up the correlation planes", percent: null });
    expect(ensemble({ phase: "correlating", done: 2999, total: 3000, percent: 100, remaining_s: 1 }).percent).toBe(99);
  });

  it("says a run without progress is running, with its age", () => {
    expect(view({ phase: "starting", done: null, total: null, percent: null, remaining_s: null }))
      .toEqual({ text: "Running, no progress reported yet", percent: null, remainingS: null, elapsedS: 90.5 });
  });
});

it("names the dataset and camera only when there is more than one", () => {
  const p = readRunProgress(reply({ dataset_number: 2, dataset_total: 3, camera: 2 }));
  expect(placeText(p, 2)).toBe("Dataset 2 of 3 (Speed_10), camera 2");
  expect(placeText(readRunProgress(reply()), 2)).toBe("Camera 1");
  expect(placeText(readRunProgress(reply()), 1)).toBe("");
});

it("counts what an ended run processed", () => {
  expect(endedCount(readRunProgress(reply({ phase: "finished" })))).toBe("240 of 2000 pairs");
  expect(endedCount(readRunProgress(reply({ phase: "finished", done: null, total: null })))).toBeNull();
});
