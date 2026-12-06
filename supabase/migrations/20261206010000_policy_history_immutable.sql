-- A saved Credit Policy version is never changed or removed: events and proposals point at it
-- (policy_version) and are read against it. New versions are added; old ones stay as saved.
CREATE OR REPLACE FUNCTION private.policy_history_is_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'company_settings_history is append-only: save a new policy version instead';
END $$;

CREATE TRIGGER policy_history_immutable
  BEFORE UPDATE OR DELETE ON public.company_settings_history
  FOR EACH ROW EXECUTE FUNCTION private.policy_history_is_immutable();
