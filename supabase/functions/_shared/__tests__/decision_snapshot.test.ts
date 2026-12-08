import { describe, expect, it } from "vitest";
import { buildDecisionSnapshot } from "../decision_snapshot";

describe("buildDecisionSnapshot", () => {
  const at = new Date("2026-12-07T15:00:00Z");
  it("keeps the figures the approver saw", () => {
    const s = buildDecisionSnapshot({
      at,
      action: { current_value: 500000, proposed_value: 350000, rationale: "Paying later" },
      customer: { credit_limit: 500000, current_exposure: 420000, credit_rating_score: 38, credit_rating_source: "keen", payment_on_time_rate: 0.6, payment_avg_days_early_late: 12, payment_trend: "worsening" },
      aging: { utilization_pct: 84, bucket_1_30: 50000, bucket_31_60: 20000, bucket_61_90: 10000, bucket_over_90: 5000 },
      week: { balance_change: 30000, overdue_change: 15000, payments_7d: 1, paid_7d: 8000, alerts_7d: 2, alert_titles: ["Covenant waiver"], score_before: 45, score_now: 38 },
    });
    expect(s.taken_at).toBe("2026-12-07T15:00:00.000Z");
    expect(s.proposal).toEqual({ current_value: 500000, proposed_value: 350000, rationale: "Paying later" });
    expect(s.customer.overdue).toBe(85000);
    expect(s.customer.overdue_over_60).toBe(15000);
    expect(s.customer.score).toBe(38);
    expect(s.last_7_days?.alert_titles).toEqual(["Covenant waiver"]);
  });
  it("records missing figures as null, not zero", () => {
    const s = buildDecisionSnapshot({ at, action: null, customer: null, aging: null, week: null });
    expect(s.customer.overdue).toBeNull();
    expect(s.customer.exposure).toBeNull();
    expect(s.last_7_days).toBeNull();
  });
});
