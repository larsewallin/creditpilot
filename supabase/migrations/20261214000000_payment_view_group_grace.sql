-- The Payments page's 90-day on-time rate used the company's grace days for every customer; a
-- customer group can change them (High risk 0, Export 10). The AR agent already works out each
-- customer's rules from the Credit Policy (policyFor); it now records the grace days it used in
-- customers.payment_grace_days, and the view counts a payment on time against that number.
-- No copy of the group rules in SQL. Additive; NULL (not yet refreshed) = the company's grace days.
ALTER TABLE public.customers ADD COLUMN payment_grace_days numeric;
COMMENT ON COLUMN public.customers.payment_grace_days IS
  'Grace days the AR agent applied for this customer (Credit Policy with its group); written by the agent';

DO $$
DECLARE def text; n int;
BEGIN
  def := pg_get_viewdef('public.v_payment_behaviour_current'::regclass);
  n := (length(def) - length(replace(def, 'pol.grace)', ''))) / length('pol.grace)');
  IF n < 2 THEN
    RAISE EXCEPTION 'v_payment_behaviour_current: expected the grace-day filters, found % (definition changed?)', n;
  END IF;
  def := replace(def, 'pol.grace)', 'COALESCE(c.payment_grace_days, pol.grace))');
  EXECUTE 'CREATE OR REPLACE VIEW public.v_payment_behaviour_current WITH (security_invoker = true) AS ' || def;
END $$;
