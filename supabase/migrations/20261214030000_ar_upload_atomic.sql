-- AR file upload: replacing a customer's open invoices was a delete, then an insert, then a
-- snapshot refresh, three calls. A failure in between left customers with no open invoices.
-- One function does all three in one transaction: everything lands, or nothing changes.
-- Called by the ar-csv-upload function with the service role only.
CREATE OR REPLACE FUNCTION public.fn_replace_open_invoices(
  p_customer_ids uuid[], p_is_demo boolean, p_rows jsonb, p_as_of date
) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE n integer; cid uuid;
BEGIN
  DELETE FROM public.invoices
   WHERE customer_id = ANY (p_customer_ids)
     AND status IN ('open', 'overdue')
     AND is_demo = p_is_demo;

  INSERT INTO public.invoices (customer_id, invoice_number, invoice_date, due_date, invoice_amount, amount_paid,
                               outstanding_amount, currency, days_overdue, status, uploaded_at, upload_source, is_demo)
  SELECT r.customer_id, r.invoice_number, r.invoice_date, r.due_date, r.invoice_amount, r.amount_paid,
         r.outstanding_amount, COALESCE(r.currency, 'USD'), r.days_overdue, r.status::public.invoice_status,
         r.uploaded_at, r.upload_source, p_is_demo
    FROM jsonb_to_recordset(p_rows) AS r(
      customer_id uuid, invoice_number text, invoice_date date, due_date date, invoice_amount bigint, amount_paid bigint,
      outstanding_amount numeric, currency text, days_overdue integer, status text, uploaded_at timestamptz, upload_source text);
  GET DIAGNOSTICS n = ROW_COUNT;

  FOREACH cid IN ARRAY p_customer_ids LOOP
    PERFORM public.fn_refresh_ar_aging(cid, p_as_of);
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.fn_replace_open_invoices(uuid[], boolean, jsonb, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_replace_open_invoices(uuid[], boolean, jsonb, date) TO service_role;
