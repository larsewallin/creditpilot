import { describe, it, expect } from "vitest";
import { detectRiskSignals, fetchSecFilings } from "../fetch-sec-filing";

describe("detectRiskSignals", () => {
  it("going concern text → returns going_concern_warning", () => {
    const result = detectRiskSignals(
      "There is substantial doubt about the company's ability to continue as a going concern."
    );
    expect(result).toContain("going_concern_warning");
  });

  it("covenant waiver text → returns covenant_waiver", () => {
    const result = detectRiskSignals(
      "The company obtained a covenant waiver from its lenders in Q3."
    );
    expect(result).toContain("covenant_waiver");
  });

  it("clean text → returns empty array", () => {
    const result = detectRiskSignals(
      "The company reported strong revenue growth and increased cash flow from operations."
    );
    expect(result).toHaveLength(0);
  });

  it("multiple signals → returns all detected signals", () => {
    const result = detectRiskSignals(
      "Material weakness identified in internal controls. The CEO resigned effective immediately. " +
      "There is substantial doubt about the ability to continue as a going concern."
    );
    expect(result).toContain("material_weakness");
    expect(result).toContain("CEO_departure");
    expect(result).toContain("going_concern_warning");
    expect(result.length).toBeGreaterThanOrEqual(3);
  });
});

describe("fetchSecFilings", () => {
  it("empty providers array → returns []", async () => {
    const result = await fetchSecFilings({
      cik: "1021162",
      company_name: "Granitefold Engineering",
      providers: [],
    });
    expect(result).toEqual([]);
  });
});

describe("detectRiskSignals ignores boilerplate", () => {
  it("'prepared on a going concern basis' is not a going-concern doubt", () => {
    expect(detectRiskSignals("The financial statements have been prepared on a going concern basis.")).toEqual([]);
  });
  it("'no material weakness' and 'may identify material weaknesses' are not findings", () => {
    expect(detectRiskSignals("Management concluded there were no material weaknesses. In the future we may identify material weaknesses.")).toEqual([]);
    expect(detectRiskSignals("No material weaknesses were identified during the year.")).toEqual([]);
  });
  it("a sufficient cash runway is not a short one; a short one is", () => {
    expect(detectRiskSignals("We believe our cash runway is sufficient for at least the next twelve months.")).toEqual([]);
    expect(detectRiskSignals("Our cash runway extends to less than six months.")).toContain("cash_runway_<3_quarters");
  });
  it("a risk factor about covenants is not a breach; a waiver obtained is", () => {
    expect(detectRiskSignals("If we fail to comply with our covenants, our lenders could accelerate the debt.")).toEqual([]);
    expect(detectRiskSignals("On May 3 we obtained a waiver from the lenders of the leverage covenant.")).toContain("covenant_waiver");
  });
  it("a CEO stepping down is found in different wordings", () => {
    expect(detectRiskSignals("John Smith, our Chief Executive Officer, will step down effective June 30.")).toContain("CEO_departure");
  });
});
