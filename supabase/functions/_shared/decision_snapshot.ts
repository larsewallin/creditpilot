// What the approver saw when they approved or rejected a proposed Action: the customer's figures
// at that moment, kept with the decision (IH feedback 2026-12-07: after a bad debt, the first thing
// a CFO or auditor asks is who decided, when, and on which numbers). Saved once; never changed.

// deno-lint-ignore no-explicit-any
type Row = Record<string, any> | null | undefined;

export interface DecisionSnapshot {
  taken_at: string;
  proposal: { current_value: number | null; proposed_value: number | null; rationale: string | null };
  customer: {
    credit_limit: number | null; exposure: number | null; utilization_pct: number | null;
    overdue: number | null; overdue_over_60: number | null;
    score: number | null; score_source: string | null;
    on_time_rate: number | null; avg_days_late: number | null; payment_trend: string | null;
  };
  last_7_days: {
    balance_change: number | null; overdue_change: number | null; payments: number | null; paid: number | null;
    alerts: number | null; alert_titles: string[]; score_before: number | null; score_now: number | null;
  } | null;
}

const n = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const sum = (...vs: unknown[]): number | null => vs.some((v) => n(v) != null) ? vs.reduce<number>((a, v) => a + (n(v) ?? 0), 0) : null;

export function buildDecisionSnapshot(
  a: { action: Row; customer: Row; aging: Row; week: Row; at: Date },
): DecisionSnapshot {
  const { action, customer: c, aging: g, week: w } = a;
  return {
    taken_at: a.at.toISOString(),
    proposal: { current_value: n(action?.current_value), proposed_value: n(action?.proposed_value), rationale: action?.rationale ?? null },
    customer: {
      credit_limit: n(c?.credit_limit),
      exposure: n(c?.current_exposure),
      utilization_pct: n(g?.utilization_pct),
      overdue: sum(g?.bucket_1_30, g?.bucket_31_60, g?.bucket_61_90, g?.bucket_over_90),
      overdue_over_60: sum(g?.bucket_61_90, g?.bucket_over_90),
      score: n(c?.credit_rating_score),
      score_source: c?.credit_rating_source ?? null,
      on_time_rate: n(c?.payment_on_time_rate),
      avg_days_late: n(c?.payment_avg_days_early_late),
      payment_trend: c?.payment_trend ?? null,
    },
    last_7_days: w ? {
      balance_change: n(w.balance_change), overdue_change: n(w.overdue_change), payments: n(w.payments_7d), paid: n(w.paid_7d),
      alerts: n(w.alerts_7d), alert_titles: Array.isArray(w.alert_titles) ? w.alert_titles.map(String) : [],
      score_before: n(w.score_before), score_now: n(w.score_now),
    } : null,
  };
}

// deno-lint-ignore no-explicit-any
export async function loadDecisionSnapshot(db: any, action: Row, at = new Date()): Promise<DecisionSnapshot> {
  const id = action?.customer_id;
  // The policy version live at the decision is stamped by the database (decision_policy_version).
  const [c, g, w] = id ? await Promise.all([
    db.from("customers").select("credit_limit, current_exposure, credit_rating_score, credit_rating_source, payment_on_time_rate, payment_avg_days_early_late, payment_trend").eq("id", id).maybeSingle(),
    db.from("v_ar_aging_current").select("utilization_pct, bucket_1_30, bucket_31_60, bucket_61_90, bucket_over_90").eq("customer_id", id).maybeSingle(),
    db.from("v_customer_week_change").select("*").eq("customer_id", id).maybeSingle(),
  ]) : [{ data: null }, { data: null }, { data: null }];
  return buildDecisionSnapshot({ action, customer: c.data, aging: g.data, week: w.data, at });
}
