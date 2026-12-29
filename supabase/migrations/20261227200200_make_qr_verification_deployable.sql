-- The old hosted app populated these QR fields before they were tracked in Git.
ALTER TABLE public.qr_codes
  ADD COLUMN IF NOT EXISTS short_code text,
  ADD COLUMN IF NOT EXISTS display_name text;

-- New Supabase projects require explicit Data API grants.
-- Only the server-side verifier needs to read these rows across accounts.
GRANT SELECT ON TABLE public.missions, public.campaigns, public.campaign_users,
  public.scans, public.qr_codes, public.locations, public.activity_event_types
  TO service_role;
