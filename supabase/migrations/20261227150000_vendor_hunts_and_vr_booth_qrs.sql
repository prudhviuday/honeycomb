BEGIN;

-- A business can operate multiple outlets, with a separate venue and QR per outlet.
CREATE TABLE public.qr_vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  name_key text GENERATED ALWAYS AS (lower(trim(name))) STORED UNIQUE
);
ALTER TABLE public.qr_vendors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.qr_vendors FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.qr_vendors TO authenticated;
CREATE POLICY qr_vendors_admin_read ON public.qr_vendors
  FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE POLICY qr_vendors_admin_create ON public.qr_vendors
  FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_admin()));

ALTER TABLE public.qr_codes ADD COLUMN vendor_id uuid REFERENCES public.qr_vendors(id);
ALTER TABLE public.scans ADD COLUMN task_vendor_id uuid REFERENCES public.qr_vendors(id);

-- Freeze business attribution at acceptance, so moving a code later cannot
-- change which vendor an earlier scan represents. Non-RPC scans carry no proof.
CREATE FUNCTION public.snapshot_qr_task_vendor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  NEW.task_vendor_id := NULL;
  IF NEW.accepted_by_scan_rpc AND NEW.status = 'accepted' THEN
    SELECT q.vendor_id INTO NEW.task_vendor_id
    FROM public.qr_codes q
    WHERE q.id = NEW.qr_id AND q.campaign_id = NEW.campaign_id AND q.purpose = 'vendor';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.snapshot_qr_task_vendor() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER scans_snapshot_qr_task_vendor BEFORE INSERT ON public.scans
  FOR EACH ROW EXECUTE FUNCTION public.snapshot_qr_task_vendor();

COMMIT;
