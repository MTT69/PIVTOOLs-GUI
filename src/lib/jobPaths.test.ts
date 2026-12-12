import { describe, expect, it } from "vitest";
import {
  applyJobShown, jobPanelShown, launchedPaths, launchedPathsMatch, launchedPathLines,
} from "@/lib/jobPaths";

const config = (source_paths: string[], base_paths: string[]) => ({ source_paths, base_paths });
const twoDatasets = config(["/raw/a", "/raw/b"], ["/out/a", "/out/b"]);

describe("launchedPaths", () => {
  it("records the source and base path text of each dataset the job runs", () => {
    expect(launchedPaths([1], twoDatasets)).toEqual([{ index: 1, source: "/raw/b", base: "/out/b" }]);
  });

  it("records a missing entry as null, never as invented text", () => {
    expect(launchedPaths([1], config(["/raw/a", "/raw/b"], ["/out/a"])))
      .toEqual([{ index: 1, source: "/raw/b", base: null }]);
  });
});

describe("launchedPathsMatch", () => {
  const launched = launchedPaths([0, 1], twoDatasets);

  it("matches while the config holds the same text at the job's dataset indices", () => {
    expect(launchedPathsMatch(launched, twoDatasets)).toBe(true);
  });

  it("does not match once a job dataset's base path changed", () => {
    expect(launchedPathsMatch(launched, config(["/raw/a", "/raw/b"], ["/out/NEW", "/out/b"]))).toBe(false);
  });

  it("does not match once a job dataset's source changed", () => {
    expect(launchedPathsMatch(launched, config(["/raw/a", "/raw/NEW"], ["/out/a", "/out/b"]))).toBe(false);
  });

  it("ignores datasets the job did not run", () => {
    const onlyFirst = launchedPaths([0], twoDatasets);
    expect(launchedPathsMatch(onlyFirst, config(["/raw/a", "/raw/NEW"], ["/out/a", "/out/NEW"]))).toBe(true);
  });

  it("still matches when a dataset is added after the job's", () => {
    expect(launchedPathsMatch(launched, config(["/raw/a", "/raw/b", "/raw/c"], ["/out/a", "/out/b", "/out/c"])))
      .toBe(true);
  });

  it("does not match when a removal re-indexed the job's datasets", () => {
    // Dataset 0 removed: /raw/b is now dataset 0, and index 1 no longer exists.
    expect(launchedPathsMatch(launchedPaths([1], twoDatasets), config(["/raw/b"], ["/out/b"]))).toBe(false);
  });

  it("matches trivially for a job that never started (no datasets recorded)", () => {
    expect(launchedPathsMatch([], twoDatasets)).toBe(true);
  });
});

describe("jobPanelShown", () => {
  const launched = launchedPaths([0], twoDatasets);
  const moved = config(["/raw/a", "/raw/b"], ["/out/elsewhere", "/out/b"]);

  it("shows a running job whatever the config now says", () => {
    expect(jobPanelShown(true, launched, moved)).toBe(true);
  });

  it("hides a finished job once its paths changed", () => {
    expect(jobPanelShown(false, launched, moved)).toBe(false);
  });

  it("shows a finished job while its paths match, and again when they are set back", () => {
    expect(jobPanelShown(false, launched, twoDatasets)).toBe(true);
  });
});

describe("applyJobShown", () => {
  const launch = { calibrationSource: "/cal/day1", datasets: launchedPaths([0], twoDatasets) };

  it("shows a finished apply while the calibration source and dataset paths match", () => {
    expect(applyJobShown(false, launch, "/cal/day1", twoDatasets)).toBe(true);
  });

  it("hides a finished apply once the calibration source folder changed", () => {
    expect(applyJobShown(false, launch, "/cal/day2", twoDatasets)).toBe(false);
  });

  it("hides a finished apply once a target dataset's base path changed", () => {
    expect(applyJobShown(false, launch, "/cal/day1", config(["/raw/a", "/raw/b"], ["/out/x", "/out/b"]))).toBe(false);
  });

  it("shows a running apply whatever the config now says", () => {
    expect(applyJobShown(true, launch, "/cal/day2", config([], []))).toBe(true);
  });
});

describe("launchedPathLines", () => {
  it("names each dataset by its source and base path text", () => {
    expect(launchedPathLines(launchedPaths([0, 1], twoDatasets)))
      .toEqual(["/raw/a → /out/a", "/raw/b → /out/b"]);
  });

  it("says which entry was missing at launch", () => {
    expect(launchedPathLines([{ index: 2, source: "/raw/c", base: null }]))
      .toEqual(["/raw/c → (no base path 3)"]);
  });
});
