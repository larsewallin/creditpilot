import { describe, expect, it } from "vitest";
import { applyWarningCut, warningsOf } from "../onboarding/warnings";

const limits = { rounding_usd: 5_000 };

describe("onboarding warnings", () => {
  it("picks the warnings out of the reason codes", () => {
    expect(warningsOf(["STATEMENT_QUALITY_REVIEWED", "TRADE_REFERENCES_SHORT", "NEGATIVE_NEWS"])).toEqual(["TRADE_REFERENCES_SHORT", "NEGATIVE_NEWS"]);
  });
  it("cuts nothing by default", () => {
    expect(applyWarningCut(200_000, ["TRADE_REFERENCES_SHORT"], "adequate", limits)).toEqual({ proposed: 200_000, cut_pct: 0 });
  });
  it("cuts per warning up to the maximum, Adequate or better only, rounded down", () => {
    const set = { ...limits, warning_cut_pct: 10, warning_cut_max_pct: 15 };
    expect(applyWarningCut(200_000, ["A"], "strong", set)).toEqual({ proposed: 180_000, cut_pct: 10 });
    expect(applyWarningCut(200_000, ["A", "B", "C"], "adequate", set)).toEqual({ proposed: 170_000, cut_pct: 15 });
    expect(applyWarningCut(203_000, ["A"], "adequate", set)).toEqual({ proposed: 180_000, cut_pct: 10 });
    expect(applyWarningCut(200_000, ["A"], "watch", set)).toEqual({ proposed: 200_000, cut_pct: 0 });
  });
});
