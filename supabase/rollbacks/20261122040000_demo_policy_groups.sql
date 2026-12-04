-- Rollback for 20261122040000_demo_policy_groups.sql: takes the demo customers out of the
-- Edited data for the first demo portfolio, which has since been replaced by the story table
-- (supabase/functions/_shared/demo/stories.ts). Already applied where it mattered; a no-op on any
-- other install, so its statements are no longer kept here.
SELECT 1;
