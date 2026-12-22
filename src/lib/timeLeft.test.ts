import { describe, expect, it } from "vitest";
import { nextTimeLeft, timeLeftText } from "@/lib/timeLeft";

/** The wordings shown while the estimates arrive one by one, each step kept from the last. */
function shown(estimates: number[]): string[] {
  let step: number | null = null;
  return estimates.map((s) => {
    step = nextTimeLeft(s, step);
    return timeLeftText(step);
  });
}

describe("time left", () => {
  it("says a rounded time in minutes or hours", () => {
    expect(shown([118])).toEqual(["about 2 min left"]);
    expect(shown([92])).toEqual(["about 1½ min left"]);
    expect(shown([11 * 60])).toEqual(["about 10 min left"]);
    expect(shown([3700])).toEqual(["about 1 h left"]);
    expect(shown([5500])).toEqual(["about 1½ h left"]);
    expect(shown([26 * 3600])).toEqual(["about 24 h left"]);
  });

  it("does not count the last minute", () => {
    expect(shown([59, 20, 3, 0])).toEqual(Array(4).fill("less than a minute left"));
  });

  it("says a very long time without a number it cannot know", () => {
    expect(shown([10 * 86400])).toEqual(["more than 2 days left"]);
  });

  it("does not flicker while the estimate wobbles by 15 % either way, whatever the time", () => {
    for (let truth = 30; truth < 3 * 86400; truth *= 1.03) {
      const texts = shown(Array.from({ length: 40 }, (_, i) => truth * (i % 2 ? 1.15 : 0.85)));
      const changes = texts.filter((t, i) => i > 0 && t !== texts[i - 1]).length;
      expect(changes, `at ${truth.toFixed(0)} s: ${[...new Set(texts)].join(" / ")}`).toBeLessThanOrEqual(1);
    }
  });

  it("only goes down as a steady job runs out", () => {
    let step: number | null = null;
    for (let s = 7200; s >= 0; s -= 1) {
      const next = nextTimeLeft(s, step);
      if (step !== null) expect(next).toBeLessThanOrEqual(step);
      step = next;
    }
  });

  it("settles at once: the step it answers is the step it keeps", () => {
    for (let s = 0; s < 3 * 86400; s = s * 1.01 + 1) {
      const step = nextTimeLeft(s, null);
      expect(nextTimeLeft(s, step)).toBe(step);
    }
  });

  it("refuses a time that is not one", () => {
    expect(() => nextTimeLeft(-1, null)).toThrow(/-1/);
    expect(() => nextTimeLeft(NaN, null)).toThrow(/NaN/);
  });
});
