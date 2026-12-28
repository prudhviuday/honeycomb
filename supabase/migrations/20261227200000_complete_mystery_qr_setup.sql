-- Let QR Manager prepare a dedicated General QR even when it requires a pin.
-- Stop scans of closed drops before they can consume the fan's only attempt.

CREATE OR REPLACE FUNCTION public.create_mystery_qr_drop(p_campaign uuid,p_qr uuid,p_clue text,p_prize text,
  p_instructions text,p_stock integer,p_starts timestamptz,p_ends timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE created uuid;
BEGIN
  IF public.is_admin() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Administrator access required.' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.qr_codes q
    JOIN public.campaigns c ON c.id = q.campaign_id AND c.active
    WHERE c.id = p_campaign AND q.id = p_qr AND q.purpose = 'general'
      AND q.is_active AND q.hunt_id IS NULL AND q.vendor_id IS NULL
    FOR UPDATE OF q;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a dedicated active General QR for this campaign.'; END IF;
  IF EXISTS (SELECT 1 FROM public.scans WHERE qr_id = p_qr AND status = 'accepted') THEN
    RAISE EXCEPTION 'Choose an unused QR so every participant has a fair first scan.';
  END IF;
  IF p_stock IS NULL OR p_stock NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'Enter stock between 1 and 100000.'; END IF;
  INSERT INTO public.mystery_qr_drops(campaign_id,qr_id,clue,prize,instructions,remaining,starts_at,ends_at)
  VALUES (p_campaign,p_qr,trim(p_clue),trim(p_prize),trim(p_instructions),p_stock,p_starts,p_ends)
  RETURNING id INTO created;
  -- The placeholder pin used in QR Manager must never be attributed to a
  -- mystery scan. Leave the shared map location and source intact.
  UPDATE public.qr_codes SET interaction_source_id = NULL, venue_id = NULL WHERE id = p_qr;
  RETURN created;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.reserve_mystery_qr_prize() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE drop_record public.mystery_qr_drops%ROWTYPE;
  won_prize boolean;
BEGIN
  IF NEW.accepted_by_scan_rpc IS DISTINCT FROM true OR NEW.status IS DISTINCT FROM 'accepted' THEN RETURN NEW; END IF;
  SELECT * INTO drop_record FROM public.mystery_qr_drops
  WHERE qr_id = NEW.qr_id AND campaign_id = NEW.campaign_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NOT drop_record.active OR drop_record.starts_at > statement_timestamp()
      OR drop_record.ends_at <= statement_timestamp() THEN
    -- Abort the entire accepted-scan transaction so fans can try again when open.
    RAISE EXCEPTION 'This mystery drop is currently closed.' USING ERRCODE = 'HB001';
  END IF;
  won_prize := drop_record.remaining > 0;
  INSERT INTO public.mystery_qr_results(drop_id,scan_id,fan_id,won)
  VALUES (drop_record.id,NEW.id,NEW.user_id,won_prize)
  ON CONFLICT (drop_id,fan_id) DO NOTHING;
  IF FOUND AND won_prize THEN
    UPDATE public.mystery_qr_drops SET remaining = remaining - 1 WHERE id = drop_record.id;
  END IF;
  RETURN NEW;
END;
$fn$;
