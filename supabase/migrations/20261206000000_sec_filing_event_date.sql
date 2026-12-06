-- The date of the earliest event on a filing's cover page (EDGAR's reportDate). An amendment
-- (8-K/A) keeps it, so company + event date + items find the filing it updates. Additive.
ALTER TABLE public.sec_filings ADD COLUMN event_date date;
COMMENT ON COLUMN public.sec_filings.event_date IS 'Date of the earliest event on the cover page (EDGAR reportDate); an amendment keeps it';
