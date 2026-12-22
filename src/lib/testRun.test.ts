import { describe, expect, it } from "vitest";
import { type TestSettings, spanPairs, spanText, testFolder, testPairs } from "@/lib/testRun";

const run = (s: Partial<TestSettings> = {}): TestSettings => (
  { pairs: 2000, perLoop: 2000, workers: 5, batchSize: 25, filterTypes: [], ...s });

// The expected spans are what the backend's run_pairs answers for the same settings.
describe("testPairs", () => {
  it("gives each of four or more workers one pair", () => {
    expect(testPairs("first", run())).toEqual({ from: 1, to: 5 });
    expect(testPairs("last", run())).toEqual({ from: 1996, to: 2000 });
  });

  it("gives each of fewer workers two", () => {
    expect(testPairs("last", run({ workers: 3 }))).toEqual({ from: 1995, to: 2000 });
  });

  it("never takes more pairs than the run holds", () => {
    expect(testPairs("last", run({ pairs: 3, perLoop: 3 }))).toEqual({ from: 1, to: 3 });
    expect(testPairs("first", run({ pairs: 0, perLoop: 0 }))).toBeNull();
  });

  it("takes the first or last full batch with a time or POD filter", () => {
    const pod = run({ pairs: 110, perLoop: 110, filterTypes: ["gaussian", "pod"] });
    expect(testPairs("first", pod)).toEqual({ from: 1, to: 25 });
    expect(testPairs("last", pod)).toEqual({ from: 76, to: 100 });
  });

  it("takes the last loop's last full batch, since a batch never spans two loops", () => {
    expect(testPairs("last", run({ pairs: 220, perLoop: 110, filterTypes: ["time"] }))).toEqual({ from: 186, to: 210 });
  });

  it("takes a whole loop that is shorter than one batch", () => {
    expect(testPairs("last", run({ pairs: 20, perLoop: 10, filterTypes: ["time"] }))).toEqual({ from: 11, to: 20 });
  });
});

it("words a span and lists its pairs", () => {
  expect(spanText({ from: 1996, to: 2000 })).toBe("pairs 1996 to 2000");
  expect(spanText({ from: 1, to: 1 })).toBe("pair 1");
  expect(spanPairs({ from: 1998, to: 2000 })).toEqual([1998, 1999, 2000]);
});

it("names the folder a test writes", () => {
  expect(testFolder("D:\\out\\Speed_10\\", "last")).toBe("D:\\out\\Speed_10/test_last");
});
