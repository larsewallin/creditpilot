import { describe, expect, it } from "vitest";
import { weekChangeLines } from "@/lib/weekChange";

const base = { customer_id: "c", balance_change: 0, overdue_change: 0, payments_7d: 0, paid_7d: 0, alerts_7d: 0, alert_titles: [], score_before: null, score_now: null };

describe("weekChangeLines", () => {
  it("a quiet week says no payments and nothing else", () => {
    expect(weekChangeLines(base)).toEqual(["No payments received"]);
  });
  it("lists balance, overdue, payments, score and alerts in plain words", () => {
    const l = weekChangeLines({ ...base, balance_change: 45000, overdue_change: -12500, payments_7d: 2, paid_7d: 30000,
      alerts_7d: 1, alert_titles: ["Carrick Process Equipment Inc: Credit utilization at 123.9%"], score_before: 70, score_now: 52 });
    expect(l[0]).toMatch(/^Balance \+\$45,000/);
    expect(l[1]).toMatch(/^Overdue −\$12,500/);
    expect(l).toContain("Score 70 → 52");
    expect(l.join(" ")).toContain("Credit utilization at 123.9%");
    expect(l.join(" ")).not.toContain("Carrick Process Equipment Inc:");
  });
});
