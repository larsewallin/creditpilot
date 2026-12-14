-- When the public demo was last rebuilt (Reset Demo or the daily refresh). Reset Demo waits
-- 10 minutes after a rebuild, so visitors can't keep rerunning every agent. Additive.
ALTER TABLE public.instance_settings ADD COLUMN demo_rebuilt_at timestamptz;
COMMENT ON COLUMN public.instance_settings.demo_rebuilt_at IS 'Last rebuild of the public demo; Reset Demo has a cooldown after it';
