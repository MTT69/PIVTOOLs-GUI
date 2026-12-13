import { describe, expect, it } from "vitest";
import { NAN_REASON_ENS, NAN_REASON_INST, isNanReasonVar, nanReasonLabel } from "@/lib/nanReasonCodes";

describe("nanReasonLabel", () => {
  it("decodes an instantaneous code against the instantaneous table", () => {
    expect(nanReasonLabel(10, "instantaneous")).toBe("10 — outlier detection (primary peak)");
    expect(nanReasonLabel(12, "instantaneous")).toBe("12 — outlier detection (substituted secondary peak)");
  });

  it("decodes an ensemble code against the ensemble table", () => {
    expect(nanReasonLabel(11, "ensemble")).toBe("11 — stress outlier (median test / realizability violation)");
  });

  it("gives the same code a different meaning on each pipeline where the taxonomies diverge", () => {
    expect(nanReasonLabel(6, "instantaneous")).toBe(`6 — ${NAN_REASON_INST[6].meaning}`);
    expect(nanReasonLabel(6, "ensemble")).toBe(`6 — ${NAN_REASON_ENS[6].meaning}`);
    expect(NAN_REASON_INST[6].meaning).not.toBe(NAN_REASON_ENS[6].meaning);
  });

  it("decodes the masked code -1 on both pipelines", () => {
    expect(nanReasonLabel(-1, "instantaneous")).toBe("-1 — masked window");
    expect(nanReasonLabel(-1, "ensemble")).toBe("-1 — masked vector (outside ROI)");
  });

  it("reports a code missing from the table loudly, never as a bare number", () => {
    expect(nanReasonLabel(99, "instantaneous")).toBe("99 — UNKNOWN CODE (not in GUI table)");
    expect(nanReasonLabel(99, "ensemble")).toBe("99 — UNKNOWN CODE (not in GUI table)");
  });

  it("reports a code known only to the other pipeline as unknown", () => {
    // 2 is ensemble-only, 13 is instantaneous-only.
    expect(nanReasonLabel(2, "instantaneous")).toBe("2 — UNKNOWN CODE (not in GUI table)");
    expect(nanReasonLabel(13, "ensemble")).toBe("13 — UNKNOWN CODE (not in GUI table)");
  });

  it("refuses a value that is not an integer code", () => {
    expect(nanReasonLabel(Number.NaN, "instantaneous")).toBe("NaN — not a valid code");
    expect(nanReasonLabel(2.5, "ensemble")).toBe("2.5 — not a valid code");
    expect(nanReasonLabel(Number.POSITIVE_INFINITY, "ensemble")).toBe("Infinity — not a valid code");
  });
});

describe("isNanReasonVar", () => {
  it("recognises the nan_reason channel with or without a pipeline prefix", () => {
    expect(isNanReasonVar("nan_reason")).toBe(true);
    expect(isNanReasonVar("inst:nan_reason")).toBe(true);
    expect(isNanReasonVar("ens:nan_reason")).toBe(true);
    expect(isNanReasonVar(" NaN_Reason ")).toBe(true);
  });

  it("rejects other variables, including ones that only contain the name", () => {
    expect(isNanReasonVar("ux")).toBe(false);
    expect(isNanReasonVar("ens:uu_stress")).toBe(false);
    expect(isNanReasonVar("nan_reason_count")).toBe(false);
  });
});
