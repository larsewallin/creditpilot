-- A record of every Action decision that cannot be changed afterwards (IH feedback 2026-12-07:
-- after a bad debt, a CFO or auditor asks who decided, when, and on which numbers).
--   * decision_snapshot: the customer's figures the approver saw when deciding (written by the app).
--   * decision_policy_version: the Credit Policy version live at the decision (stamped here).
--   * Once approved, rejected or expired, the decision fields are frozen, and outside the demo a
--     decided row cannot be deleted. Additive: earlier decisions keep NULL in the new columns.
ALTER TABLE public.pending_actions ADD COLUMN decision_snapshot jsonb;
ALTER TABLE public.pending_actions ADD COLUMN decision_policy_version bigint;
COMMENT ON COLUMN public.pending_actions.decision_snapshot IS 'The customer''s figures the approver saw when deciding; frozen once decided';
COMMENT ON COLUMN public.pending_actions.decision_policy_version IS 'company_settings_history id of the policy live at the decision';

CREATE OR REPLACE FUNCTION private.guard_action_decision()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'pending' AND NOT OLD.is_demo THEN
      RAISE EXCEPTION 'A decided action is part of the decision record and cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'pending' THEN
    IF NEW.status <> 'pending' THEN
      NEW.decision_policy_version := private.current_policy_version();
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
     OR NEW.reviewed_by_user IS DISTINCT FROM OLD.reviewed_by_user
     OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at
     OR NEW.review_note IS DISTINCT FROM OLD.review_note
     OR NEW.decided_value IS DISTINCT FROM OLD.decided_value
     OR NEW.current_value IS DISTINCT FROM OLD.current_value
     OR NEW.proposed_value IS DISTINCT FROM OLD.proposed_value
     OR NEW.decision_snapshot IS DISTINCT FROM OLD.decision_snapshot
     OR NEW.decision_policy_version IS DISTINCT FROM OLD.decision_policy_version THEN
    RAISE EXCEPTION 'This action was already %: its decision record cannot be changed', OLD.status;
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.guard_action_decision() FROM PUBLIC;

CREATE TRIGGER guard_action_decision BEFORE UPDATE OR DELETE ON public.pending_actions
  FOR EACH ROW EXECUTE FUNCTION private.guard_action_decision();
