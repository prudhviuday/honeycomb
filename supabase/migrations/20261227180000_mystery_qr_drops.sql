BEGIN;

CREATE TABLE public.mystery_qr_drops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.campaigns(id),
  qr_id uuid NOT NULL UNIQUE REFERENCES public.qr_codes(id),
  clue text NOT NULL CHECK (length(trim(clue)) BETWEEN 1 AND 350),
  prize text NOT NULL CHECK (length(trim(prize)) BETWEEN 1 AND 120),
  instructions text NOT NULL CHECK (length(trim(instructions)) BETWEEN 1 AND 600),
  remaining integer NOT NULL CHECK (remaining >= 0),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  active boolean NOT NULL DEFAULT true
);
CREATE INDEX mystery_qr_drops_campaign_idx ON public.mystery_qr_drops(campaign_id);
ALTER TABLE public.mystery_qr_drops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mystery_qr_drops FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE (active) ON public.mystery_qr_drops TO authenticated;
CREATE POLICY mystery_drop_admin_read ON public.mystery_qr_drops FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));
CREATE POLICY mystery_drop_admin_pause ON public.mystery_qr_drops FOR UPDATE TO authenticated
  USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));

CREATE TABLE public.mystery_qr_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  drop_id uuid NOT NULL REFERENCES public.mystery_qr_drops(id),
  scan_id uuid NOT NULL UNIQUE REFERENCES public.scans(id),
  fan_id uuid NOT NULL,
  won boolean NOT NULL,
  awarded_at timestamptz NOT NULL DEFAULT now(),
  fulfilled_at timestamptz,
  UNIQUE (drop_id, fan_id)
);
CREATE INDEX mystery_qr_results_fan_idx ON public.mystery_qr_results(fan_id, awarded_at DESC) WHERE won;
ALTER TABLE public.mystery_qr_results ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mystery_qr_results FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.create_mystery_qr_drop(p_campaign uuid,p_qr uuid,p_clue text,p_prize text,
  p_instructions text,p_stock integer,p_starts timestamptz,p_ends timestamptz)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE created uuid;
BEGIN
  IF public.is_admin() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Administrator access required.' USING ERRCODE = '42501'; END IF;
  PERFORM 1 FROM public.qr_codes q
    JOIN public.campaigns c ON c.id = q.campaign_id AND c.active
    LEFT JOIN public.interaction_sources s ON s.id = q.interaction_source_id
    WHERE c.id = p_campaign AND q.id = p_qr AND q.purpose = 'general'
      AND q.is_active AND q.venue_id IS NULL AND s.location_id IS NULL
    FOR UPDATE OF q;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose a dedicated active General QR for this campaign with no venue or map pin.'; END IF;
  IF EXISTS (SELECT 1 FROM public.scans WHERE qr_id = p_qr AND accepted_by_scan_rpc AND status = 'accepted') THEN
    RAISE EXCEPTION 'Choose an unused QR so every participant has a fair first scan.';
  END IF;
  IF p_stock IS NULL OR p_stock NOT BETWEEN 1 AND 100000 THEN RAISE EXCEPTION 'Enter stock between 1 and 100000.'; END IF;
  INSERT INTO public.mystery_qr_drops(campaign_id,qr_id,clue,prize,instructions,remaining,starts_at,ends_at)
  VALUES (p_campaign,p_qr,trim(p_clue),trim(p_prize),trim(p_instructions),p_stock,p_starts,p_ends)
  RETURNING id INTO created;
  RETURN created;
END;
$fn$;

CREATE FUNCTION public.reserve_mystery_qr_prize() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE drop_record public.mystery_qr_drops%ROWTYPE;
  won_prize boolean;
BEGIN
  IF NEW.accepted_by_scan_rpc IS DISTINCT FROM true OR NEW.status IS DISTINCT FROM 'accepted' THEN RETURN NEW; END IF;
  SELECT * INTO drop_record FROM public.mystery_qr_drops
  WHERE qr_id = NEW.qr_id AND campaign_id = NEW.campaign_id AND active
    AND starts_at <= statement_timestamp() AND ends_at > statement_timestamp()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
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
CREATE TRIGGER scans_reserve_mystery_qr_prize AFTER INSERT ON public.scans
  FOR EACH ROW EXECUTE FUNCTION public.reserve_mystery_qr_prize();

CREATE FUNCTION public.get_mystery_qr_clues(p_campaign uuid) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
  SELECT d.clue FROM public.mystery_qr_drops d JOIN public.campaigns c ON c.id = d.campaign_id
  WHERE c.id = p_campaign AND c.active AND d.active AND d.remaining > 0
    AND d.starts_at <= now() AND d.ends_at > now()
  ORDER BY d.starts_at,d.id;
$fn$;

CREATE FUNCTION public.get_mystery_qr_result(p_scan uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
  SELECT jsonb_build_object('won',r.won,'prize',CASE WHEN r.won THEN d.prize END)
  FROM public.mystery_qr_results r JOIN public.mystery_qr_drops d ON d.id=r.drop_id
  WHERE r.scan_id=p_scan AND r.fan_id=auth.uid();
$fn$;

CREATE FUNCTION public.get_my_mystery_prizes(p_campaign uuid)
RETURNS TABLE (id uuid, prize text, instructions text, fulfilled_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
  SELECT r.id,d.prize,d.instructions,r.fulfilled_at
  FROM public.mystery_qr_results r JOIN public.mystery_qr_drops d ON d.id=r.drop_id
  WHERE r.fan_id=auth.uid() AND d.campaign_id=p_campaign AND r.won
  ORDER BY r.awarded_at DESC;
$fn$;

CREATE FUNCTION public.fulfill_mystery_qr_prize(p_ticket uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $fn$
BEGIN
  IF public.is_admin() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Administrator access required.' USING ERRCODE = '42501'; END IF;
  UPDATE public.mystery_qr_results SET fulfilled_at=now()
  WHERE id=p_ticket AND won AND fulfilled_at IS NULL;
  RETURN FOUND;
END;
$fn$;

REVOKE ALL ON FUNCTION public.reserve_mystery_qr_prize() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_mystery_qr_clues(uuid), public.get_mystery_qr_result(uuid),
  public.get_my_mystery_prizes(uuid), public.fulfill_mystery_qr_prize(uuid),
  public.create_mystery_qr_drop(uuid,uuid,text,text,text,integer,timestamptz,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_mystery_qr_clues(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_mystery_qr_result(uuid), public.get_my_mystery_prizes(uuid),
  public.fulfill_mystery_qr_prize(uuid), public.create_mystery_qr_drop(uuid,uuid,text,text,text,integer,timestamptz,timestamptz)
  TO authenticated;

COMMIT;
