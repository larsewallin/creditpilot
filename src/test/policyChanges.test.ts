import { describe, expect, it } from "vitest";
import { policyChangesSince } from "@/lib/policyChanges";
import { POLICY_DEFAULTS } from "../../supabase/functions/_shared/policy/defaults";

const grace = POLICY_DEFAULTS.payments.grace_days;

describe("policyChangesSince", () => {
  it("nothing changed after the version: no changes", () => {
    expect(policyChangesSince([{ id: 3, key: "policy.payments", value: { grace_days: 3 }, changed_at: "2026-12-01" }], 3)).toEqual([]);
  });
  it("a rule changed after the starting policy: before is the starting value", () => {
    const c = policyChangesSince([{ id: 4, key: "policy.payments", value: { ...POLICY_DEFAULTS.payments, grace_days: grace + 2 }, changed_at: "2026-12-06" }], 0);
    expect(c).toHaveLength(1);
    expect(c[0].before).toContain(String(grace));
    expect(c[0].after).toContain(String(grace + 2));
    expect(c[0].label).not.toMatch(/grace_days/);
  });
  it("compares with the value that was live at the version, not the starting one", () => {
    const c = policyChangesSince([
      { id: 2, key: "policy.payments", value: { grace_days: 10 }, changed_at: "2026-12-01" },
      { id: 5, key: "policy.payments", value: { grace_days: 0 }, changed_at: "2026-12-06" },
    ], 2);
    expect(c).toHaveLength(1);
    expect(c[0].before).toMatch(/^10\b/);
    expect(c[0].after).toMatch(/^0\b/);
  });
  it("a reset ({}) goes back to the starting values", () => {
    const c = policyChangesSince([
      { id: 2, key: "policy.payments", value: { grace_days: 10 }, changed_at: "2026-12-01" },
      { id: 6, key: "policy.payments", value: {}, changed_at: "2026-12-06" },
    ], 2);
    expect(c[0].after).toContain(String(grace));
  });
});
