-- Rule-like fields on the company table that nothing reads: the Credit Policy (company_settings)
-- holds every rule. Dropped with the founder's go-ahead (2026-12-14). Their values were demo
-- defaults, never shown or used.
ALTER TABLE public.company
  DROP COLUMN IF EXISTS max_single_customer_exposure_pct,
  DROP COLUMN IF EXISTS review_trigger_days_overdue,
  DROP COLUMN IF EXISTS standard_payment_terms_days,
  DROP COLUMN IF EXISTS total_portfolio_limit,
  DROP COLUMN IF EXISTS watch_list_trigger_days_overdue;
