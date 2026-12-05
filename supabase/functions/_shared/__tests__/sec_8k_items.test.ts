import { describe, expect, it } from "vitest";
import { isAmendment, itemSignals, newInAmendment, parseItems, secSeverity } from "../sec_8k_items";

describe("8-K items", () => {
  it("maps the items that matter and ignores the rest", () => {
    expect(itemSignals("2.05,9.01")).toEqual(["exit_costs_layoffs"]);
    expect(itemSignals("1.03, 2.04")).toEqual(["bankruptcy_filing", "debt_acceleration"]);
    expect(itemSignals("")).toEqual([]);
    expect(parseItems("2.02,9.01, x")).toEqual(["2.02", "9.01"]);
  });
  it("bankruptcy, acceleration and non-reliance are critical; layoffs, impairment, auditor change high", () => {
    expect(secSeverity(["bankruptcy_filing"])).toBe("critical");
    expect(secSeverity(["non_reliance_restatement"])).toBe("critical");
    expect(secSeverity(["auditor_change"])).toBe("high");
    expect(secSeverity(["exit_costs_layoffs", "material_impairment"])).toBe("high");
    expect(secSeverity(["revenue_miss"])).toBe("medium");
  });
});

describe("amendments", () => {
  it("recognises /A forms", () => {
    expect(isAmendment("8-K/A")).toBe(true);
    expect(isAmendment("10-K/A")).toBe(true);
    expect(isAmendment("8-K")).toBe(false);
  });
  it("an amendment that repeats an earlier filing raises nothing new", () => {
    expect(newInAmendment(["exit_costs_layoffs"], [["exit_costs_layoffs"]])).toEqual([]);
    expect(newInAmendment(["exit_costs_layoffs", "material_impairment"], [["exit_costs_layoffs"]])).toEqual(["material_impairment"]);
    expect(newInAmendment(["auditor_change"], [])).toEqual(["auditor_change"]);
  });
});
