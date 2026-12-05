-- What changed for each customer in the last 7 days, for the Actions page ("what changed since
-- last week" next to a proposal, IH feedback 2026-12-04). Changes only, computed the same way for
-- both dates from invoices and payments, so they never disagree with the balances on other pages:
--   owed on day x    = invoices dated on or before x, less the payments made on or before x
--   overdue on day x = the same, for invoices due before x
-- Plus payments received, new high/critical alerts and a score change in the 7 days. Ages against
-- private.app_today() like every other view; reads as the caller (security_invoker).
CREATE VIEW public.v_customer_week_change WITH (security_invoker = true) AS
WITH d AS (SELECT private.app_today() AS t),
inv AS (
  SELECT i.customer_id, i.id, i.invoice_amount, i.invoice_date, i.due_date,
         COALESCE((SELECT sum(p.amount_paid) FROM public.payment_transactions p
                   WHERE p.invoice_id = i.id AND p.payment_date <= d.t), 0) AS paid_now,
         COALESCE((SELECT sum(p.amount_paid) FROM public.payment_transactions p
                   WHERE p.invoice_id = i.id AND p.payment_date <= d.t - 7), 0) AS paid_then,
         d.t
  FROM public.invoices i, d
  WHERE i.status NOT IN ('written_off', 'pre_petition')
),
owed AS (
  SELECT customer_id,
    sum(CASE WHEN invoice_date <= t THEN greatest(invoice_amount - paid_now, 0) ELSE 0 END) AS owed_now,
    sum(CASE WHEN invoice_date <= t - 7 THEN greatest(invoice_amount - paid_then, 0) ELSE 0 END) AS owed_then,
    sum(CASE WHEN due_date < t THEN greatest(invoice_amount - paid_now, 0) ELSE 0 END) AS overdue_now,
    sum(CASE WHEN due_date < t - 7 AND invoice_date <= t - 7 THEN greatest(invoice_amount - paid_then, 0) ELSE 0 END) AS overdue_then
  FROM inv GROUP BY customer_id
),
paid AS (
  SELECT p.customer_id, count(*) AS payments_7d, sum(p.amount_paid) AS paid_7d
  FROM public.payment_transactions p, d
  WHERE p.payment_date > d.t - 7 AND p.payment_date <= d.t
  GROUP BY p.customer_id
),
ev AS (
  SELECT e.customer_id, count(*) AS alerts_7d,
         (array_agg(e.title ORDER BY CASE e.severity WHEN 'critical' THEN 0 ELSE 1 END, e.created_at DESC))[1:3] AS alert_titles
  FROM public.credit_events e, d
  WHERE e.customer_id IS NOT NULL AND e.severity IN ('high', 'critical')
    AND e.created_at::date > d.t - 7 AND e.source_agent <> 'cia-agent'
  GROUP BY e.customer_id
)
SELECT c.id AS customer_id,
       round(COALESCE(o.owed_now, 0) - COALESCE(o.owed_then, 0), 2) AS balance_change,
       round(COALESCE(o.overdue_now, 0) - COALESCE(o.overdue_then, 0), 2) AS overdue_change,
       COALESCE(p.payments_7d, 0) AS payments_7d,
       COALESCE(p.paid_7d, 0) AS paid_7d,
       COALESCE(ev.alerts_7d, 0) AS alerts_7d,
       COALESCE(ev.alert_titles, ARRAY[]::text[]) AS alert_titles,
       CASE WHEN c.credit_rating_updated_at::date > (SELECT t FROM d) - 7 THEN c.credit_rating_previous_score END AS score_before,
       CASE WHEN c.credit_rating_updated_at::date > (SELECT t FROM d) - 7 THEN c.credit_rating_score END AS score_now
FROM public.customers c
LEFT JOIN owed o ON o.customer_id = c.id
LEFT JOIN paid p ON p.customer_id = c.id
LEFT JOIN ev ON ev.customer_id = c.id;

GRANT SELECT ON public.v_customer_week_change TO anon, authenticated, service_role;
COMMENT ON VIEW public.v_customer_week_change IS 'Per customer, what changed in the last 7 days (balance, overdue, payments, high/critical alerts, score). Shown next to limit proposals.';
