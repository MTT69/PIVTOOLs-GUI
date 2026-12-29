import { describe, expect, it } from "vitest";
import { asksBeforeLeavingSetup } from "@/lib/tabGate";

describe("asksBeforeLeavingSetup", () => {
  it("asks on the way to the tabs that read the particle images", () => {
    for (const tab of ["masking", "self-calibration", "instantaneous", "ensemble"]) {
      expect(asksBeforeLeavingSetup(tab)).toBe(true);
    }
  });

  it("opens Calibration, Results and Video without asking", () => {
    for (const tab of ["calibration", "results", "video"]) {
      expect(asksBeforeLeavingSetup(tab)).toBe(false);
    }
  });

  it("never asks for Setup itself", () => {
    expect(asksBeforeLeavingSetup("setup")).toBe(false);
  });
});
