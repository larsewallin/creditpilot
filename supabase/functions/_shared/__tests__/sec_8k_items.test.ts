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

import { formSignals, mergeSignals, originalOf } from "../sec_8k_items";

describe("5.02 and the text scan confirm each other", () => {
  it("5.02 alone is an officer change (medium)", () => {
    const s = mergeSignals(itemSignals("5.02"), []);
    expect(s).toEqual(["officer_change"]);
    expect(secSeverity(s)).toBe("medium");
  });
  it("5.02 with the text saying the CEO left is a CEO departure (high)", () => {
    const s = mergeSignals(itemSignals("5.02,9.01"), ["CEO_departure"]);
    expect(s).toEqual(["CEO_departure"]);
    expect(secSeverity(s)).toBe("high");
  });
  it("delisting notices and late-filing notices are high", () => {
    expect(secSeverity(itemSignals("3.01"))).toBe("high");
    expect(formSignals("NT 10-K")).toEqual(["late_filing"]);
    expect(formSignals("10-K")).toEqual([]);
    expect(secSeverity(["late_filing"])).toBe("high");
  });
});

describe("an amendment updates the filing with the same event date and items", () => {
  const known = [
    { accession_number: "A1", event_date: "2026-10-01", items: ["2.05"], risk_signals: ["exit_costs_layoffs"], filing_date: "2026-10-03" },
    { accession_number: "A2", event_date: "2026-11-15", items: ["2.05"], risk_signals: ["exit_costs_layoffs"], filing_date: "2026-11-16" },
  ];
  it("finds the original by event date", () => {
    expect(originalOf({ accession_number: "A3", event_date: "2026-11-15", items: ["2.05"] }, known)?.accession_number).toBe("A2");
  });
  it("a second layoff months later is a new event, not an amendment of the first", () => {
    expect(originalOf({ accession_number: "A4", event_date: "2026-12-01", items: ["2.05"] }, known)).toBeNull();
  });
  it("same date but no item in common is not the same event", () => {
    expect(originalOf({ accession_number: "A5", event_date: "2026-11-15", items: ["4.01"] }, known)).toBeNull();
  });
});
