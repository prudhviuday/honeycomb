-- Keep scan rewards in process_scan and return the accepted scan as task evidence.
-- An existing accepted scan can be retried without re-awarding scan points.
BEGIN;

ALTER TABLE public.scans
  ADD COLUMN IF NOT EXISTS accepted_by_scan_rpc boolean NOT NULL DEFAULT false;
ALTER TABLE public.scans ENABLE ROW LEVEL SECURITY;

-- Older schemas allow fan-owned scan writes. Only the trusted scan RPC may
-- create or modify a scan marked as accepted evidence.
DROP POLICY IF EXISTS scan_evidence_insert ON public.scans;
CREATE POLICY scan_evidence_insert ON public.scans AS RESTRICTIVE
  FOR INSERT TO anon, authenticated WITH CHECK (NOT accepted_by_scan_rpc);
DROP POLICY IF EXISTS scan_evidence_update ON public.scans;
CREATE POLICY scan_evidence_update ON public.scans AS RESTRICTIVE
  FOR UPDATE TO anon, authenticated USING (NOT accepted_by_scan_rpc) WITH CHECK (NOT accepted_by_scan_rpc);
DROP POLICY IF EXISTS scan_evidence_delete ON public.scans;
CREATE POLICY scan_evidence_delete ON public.scans AS RESTRICTIVE
  FOR DELETE TO anon, authenticated USING (NOT accepted_by_scan_rpc);

DO $migration$
DECLARE
  scan_function regprocedure := to_regprocedure('public.process_scan(uuid,text)');
  scan_definition text;
  duplicate_check constant text := $old$  if exists (
    select 1 from scans
    where campaign_id = p_campaign_id and user_id = v_user_id and qr_id = v_qr.id
  ) then
    return jsonb_build_object('success', false, 'message', 'You already scanned this QR code.',
      'pointsAwarded', 0, 'sourceName', '', 'sourceType', '', 'isNew', false, 'campaignId', p_campaign_id);
  end if;

$old$;
  duplicate_with_evidence constant text := $new$  select case when status = 'accepted' and accepted_by_scan_rpc then id end into v_scan_id
  from scans
  where campaign_id = p_campaign_id and user_id = v_user_id and qr_id = v_qr.id
  order by (status = 'accepted' and accepted_by_scan_rpc) desc nulls last, id
  limit 1;

  if found then
    return jsonb_build_object('success', false, 'message', 'You already scanned this QR code.',
      'pointsAwarded', 0, 'sourceName', '', 'sourceType', '', 'isNew', false,
      'campaignId', p_campaign_id, 'scanId', v_scan_id);
  end if;

$new$;
  validity_check constant text := '  if v_qr.starts_at is not null and v_qr.starts_at > now() then';
  success_flag constant text := E'    ''isNew'', true,\n';
  scan_columns constant text := E'    campaign_id, user_id, qr_id, interaction_source_id, location_id, status\n';
  scan_values constant text := E'    v_location_id, ''accepted''\n';
  trusted_columns constant text := E'    campaign_id, user_id, qr_id, interaction_source_id, location_id, status, accepted_by_scan_rpc\n';
  trusted_values constant text := E'    v_location_id, ''accepted'', true\n';
  scan_id_field constant text := E'    ''scanId'', v_scan_id,\n';
BEGIN
  IF scan_function IS NULL THEN
    RAISE EXCEPTION 'Install process_scan before adding accepted scan evidence.';
  END IF;

  scan_definition := pg_get_functiondef(scan_function);
  IF strpos(scan_definition, duplicate_with_evidence || validity_check) > 0
     AND strpos(scan_definition, success_flag || scan_id_field) > 0
     AND strpos(scan_definition, trusted_columns) > 0
     AND strpos(scan_definition, trusted_values) > 0 THEN
    RETURN;
  END IF;

  -- Preserve the installed scan implementation and grants. Check both insertion
  -- points before making any changes, including the configured-task routing guard.
  IF strpos(scan_definition, 'verification_action') = 0
     OR length(scan_definition) - length(replace(scan_definition, duplicate_check, '')) <> length(duplicate_check)
     OR length(scan_definition) - length(replace(scan_definition, validity_check, '')) <> length(validity_check)
     OR length(scan_definition) - length(replace(scan_definition, scan_columns, '')) <> length(scan_columns)
     OR length(scan_definition) - length(replace(scan_definition, scan_values, '')) <> length(scan_values)
     OR length(scan_definition) - length(replace(scan_definition, success_flag, '')) <> length(success_flag) THEN
    RAISE EXCEPTION 'Unexpected process_scan definition. Apply QR task routing and review the accepted scan evidence migration.';
  END IF;

  scan_definition := replace(scan_definition, duplicate_check, '');
  scan_definition := replace(scan_definition, validity_check, duplicate_with_evidence || validity_check);
  scan_definition := replace(scan_definition, scan_columns, trusted_columns);
  scan_definition := replace(scan_definition, scan_values, trusted_values);
  scan_definition := replace(scan_definition, success_flag, success_flag || scan_id_field);
  EXECUTE scan_definition;
END;
$migration$;

COMMIT;
