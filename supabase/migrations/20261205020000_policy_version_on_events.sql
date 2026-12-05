-- Which version of the Credit Policy was live when an event fired or an action was proposed (IH
-- feedback 2026-12-04: read an old event against the rules in force at the time).
-- The version is the last change in company_settings_history to the policy, onboarding rules or a
-- customer's group; 0 means the starting policy, never changed. A trigger stamps every new row, so
-- no writer can forget it. Additive: existing rows keep NULL ("before versions were recorded").
ALTER TABLE public.credit_events ADD COLUMN policy_version bigint;
ALTER TABLE public.pending_actions ADD COLUMN policy_version bigint;

CREATE OR REPLACE FUNCTION private.current_policy_version()
RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(max(id), 0)::bigint FROM public.company_settings_history
  WHERE key LIKE 'policy.%' OR key LIKE 'onboarding.%' OR key LIKE 'customer_group:%'
$$;
REVOKE ALL ON FUNCTION private.current_policy_version() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.current_policy_version() TO service_role;

CREATE OR REPLACE FUNCTION private.stamp_policy_version()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.policy_version IS NULL THEN
    NEW.policy_version := private.current_policy_version();
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.stamp_policy_version() FROM PUBLIC;

CREATE TRIGGER stamp_policy_version BEFORE INSERT ON public.credit_events
  FOR EACH ROW EXECUTE FUNCTION private.stamp_policy_version();
CREATE TRIGGER stamp_policy_version BEFORE INSERT ON public.pending_actions
  FOR EACH ROW EXECUTE FUNCTION private.stamp_policy_version();

COMMENT ON COLUMN public.credit_events.policy_version IS 'company_settings_history id of the last policy change when this fired; 0 = starting policy';
COMMENT ON COLUMN public.pending_actions.policy_version IS 'company_settings_history id of the last policy change when this was proposed; 0 = starting policy';
