-- The form as filed (e.g. "8-K/A") and the 8-K items it reports (e.g. {2.05,9.01}).
-- The SEC agent raises signals from the items and recognises amendments, so one event does not
-- fire twice. Additive: existing rows keep NULL.
ALTER TABLE public.sec_filings ADD COLUMN form text;
ALTER TABLE public.sec_filings ADD COLUMN items text[];
COMMENT ON COLUMN public.sec_filings.form IS 'EDGAR form as filed, e.g. 8-K/A';
COMMENT ON COLUMN public.sec_filings.items IS '8-K items reported, e.g. {2.05,9.01}';
