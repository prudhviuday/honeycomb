-- Keep accepted scan recording and legacy hunt rewards in process_scan.
-- Configured verifiers own their mission progress and enforce their evidence rules.
DO $migration$
DECLARE
  scan_function regprocedure := to_regprocedure('public.process_scan(uuid,text)');
  scan_definition text;
  general_filter constant text := E'      and mission_type = ''scan_count''\n';
  hunt_filter constant text := E'    where id = v_qr.hunt_id\n      and campaign_id = p_campaign_id\n';
  legacy_only constant text := E'      and verification_action = ''event_progress''\n';
BEGIN
  IF scan_function IS NULL OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'missions'
      AND column_name = 'verification_action'
  ) THEN
    RAISE EXCEPTION 'Install the scan RPC and configurable task schema before routing QR tasks.';
  END IF;

  scan_definition := pg_get_functiondef(scan_function);
  IF strpos(scan_definition, general_filter || legacy_only) > 0
     AND strpos(scan_definition, hunt_filter || legacy_only) > 0 THEN
    RETURN;
  END IF;

  -- Preserve the deployed scan function's other behavior and its grants.
  -- The two predicates are shared by the checked-in QR-purpose and first-bonus versions.
  IF strpos(scan_definition, 'verification_action') > 0
     OR length(scan_definition) - length(replace(scan_definition, general_filter, '')) <> length(general_filter)
     OR length(scan_definition) - length(replace(scan_definition, hunt_filter, '')) <> length(hunt_filter) THEN
    RAISE EXCEPTION 'Unexpected process_scan definition. Review both mission paths before applying QR task routing.';
  END IF;

  scan_definition := replace(scan_definition, general_filter, general_filter || legacy_only);
  scan_definition := replace(scan_definition, hunt_filter, hunt_filter || legacy_only);
  EXECUTE scan_definition;
END;
$migration$;
