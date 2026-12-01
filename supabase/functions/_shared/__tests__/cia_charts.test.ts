import { describe, expect, it } from "vitest";
import { buildCharts } from "../cia_charts";

const marlow = {
  companyMentions: ["Marlow Industrial Castings"],
  payment_trend_named: [{ company_name: "Marlow Industrial Castings Inc", prior_avg_days_late: 4, current_avg_days_late: 13, payment_terms_days: 45 }],
  customers: [{ company_name: "Marlow Industrial Castings Inc", credit_limit: 525000, current_exposure: 461500 }],
};

describe("buildCharts", () => {
  it("no charts for a question only about the score and its source (founder 2026-11-30)", () => {
    expect(buildCharts({ ...marlow, question: "What is Marlow Industrial Castings' current credit score source and rating agency?" })).toEqual([]);
  });
  it("still charts a payment question about the same customer", () => {
    expect(buildCharts({ ...marlow, question: "How late does Marlow Industrial Castings pay now?" }).length).toBeGreaterThan(0);
  });
});
