BEGIN;

-- Quiz keys, playback checkpoints and invite attribution live behind the RPCs.
CREATE TABLE public.campaign_quiz_settings (
  task_id uuid PRIMARY KEY REFERENCES public.missions(id) ON DELETE CASCADE,
  questions jsonb NOT NULL CHECK (jsonb_typeof(questions) = 'array' AND jsonb_array_length(questions) BETWEEN 1 AND 20),
  min_correct integer NOT NULL DEFAULT 0 CHECK (min_correct BETWEEN 0 AND 20),
  max_attempts integer NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 5)
);
ALTER TABLE public.campaign_quiz_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campaign_quiz_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.campaign_quiz_settings TO authenticated;
CREATE POLICY campaign_quiz_admin ON public.campaign_quiz_settings
  TO authenticated USING ((SELECT public.is_admin())) WITH CHECK ((SELECT public.is_admin()));

CREATE TABLE public.campaign_activity_sessions (
  task_id uuid REFERENCES public.missions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  position numeric NOT NULL DEFAULT 0,
  watched numeric NOT NULL DEFAULT 0,
  video_url text,
  last_tick timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_result jsonb,
  completed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (task_id, user_id)
);
ALTER TABLE public.campaign_activity_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campaign_activity_sessions FROM PUBLIC, anon, authenticated;

CREATE TABLE public.campaign_quiz_attempts (
  task_id uuid NOT NULL,
  user_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (task_id, user_id, attempt_id),
  FOREIGN KEY (task_id,user_id) REFERENCES public.campaign_activity_sessions(task_id,user_id) ON DELETE CASCADE
);
ALTER TABLE public.campaign_quiz_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campaign_quiz_attempts FROM PUBLIC, anon, authenticated;

CREATE TABLE public.campaign_invite_attributions (
  campaign_id uuid REFERENCES public.campaigns(id) ON DELETE CASCADE,
  fan_id uuid NOT NULL,
  inviter_id uuid NOT NULL CHECK (inviter_id <> fan_id),
  attributed_at timestamptz NOT NULL DEFAULT now(),
  qualified_at timestamptz,
  PRIMARY KEY (campaign_id, fan_id)
);
CREATE INDEX campaign_invite_attributions_inviter_idx ON public.campaign_invite_attributions (campaign_id, inviter_id);
ALTER TABLE public.campaign_invite_attributions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campaign_invite_attributions FROM PUBLIC, anon, authenticated;

INSERT INTO public.activity_event_types (id, code, description, is_important)
SELECT (first_id + item.ordinality)::smallint, item.code, item.description, true
FROM (SELECT coalesce(max(id), 0) AS first_id FROM public.activity_event_types) ids
CROSS JOIN unnest(
  ARRAY['trailer_watch_verified', 'quiz_submission_verified', 'engaged_referral_verified'],
  ARRAY['In-app trailer playback milestone', 'Server-scored movie quiz completion', 'Invited fan completed a campaign task']
) WITH ORDINALITY AS item(code, description, ordinality);

-- Preserve QR landing analytics, but join alone must never award referral credit.
DO $migration$
DECLARE
  definition text := pg_get_functiondef('public.record_qr_landing_event(text,text,uuid)'::regprocedure);
  block_start integer := strpos(definition, E'  if p_event_type in (''signup_completed'', ''campaign_joined'')\n     and v_user_id is not null');
  tail_offset integer;
BEGIN
  IF block_start = 0 OR strpos(definition, 'referral-qualified:') = 0 THEN
    RAISE EXCEPTION 'Review the existing QR landing referral implementation before installing engaged referrals.';
  END IF;
  tail_offset := strpos(substr(definition, block_start), E'\n  return true;');
  IF tail_offset = 0 THEN
    RAISE EXCEPTION 'Could not locate the QR landing referral boundary.';
  END IF;
  EXECUTE overlay(definition placing '' from block_start for tail_offset - 1);
END;
$migration$;

CREATE FUNCTION public.join_movie_from_invite(p_campaign_id uuid, p_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  fan uuid := auth.uid();
  inviter uuid;
  membership public.campaign_users%ROWTYPE;
BEGIN
  IF fan IS NULL THEN RAISE EXCEPTION 'Sign in to join this campaign.' USING ERRCODE = '42501'; END IF;
  SELECT q.inviter_user_id INTO inviter
  FROM public.qr_codes q
  JOIN public.campaigns c ON c.id = q.campaign_id AND c.active
  JOIN public.movies m ON m.id = c.movie_id AND m.active
  JOIN public.campaign_users cu ON cu.campaign_id = c.id AND cu.user_id = q.inviter_user_id AND cu.status = 'active'
  WHERE c.id = p_campaign_id AND q.purpose = 'friend_invite' AND q.is_active
    AND q.inviter_user_id <> fan AND q.referral_code IS NOT NULL
    AND (q.public_code = upper(trim(p_code)) OR q.short_code = upper(trim(p_code)))
    AND (q.starts_at IS NULL OR q.starts_at <= now()) AND (q.expires_at IS NULL OR q.expires_at >= now())
    AND (q.max_uses IS NULL OR q.use_count < q.max_uses)
  LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO public.campaign_users(campaign_id, user_id)
  VALUES (p_campaign_id, fan) ON CONFLICT (campaign_id, user_id) DO NOTHING
  RETURNING * INTO membership;
  IF FOUND THEN
    INSERT INTO public.campaign_invite_attributions(campaign_id, fan_id, inviter_id)
    VALUES (p_campaign_id, fan, inviter);
  ELSE
    SELECT * INTO membership FROM public.campaign_users WHERE campaign_id = p_campaign_id AND user_id = fan;
  END IF;
  RETURN to_jsonb(membership) || jsonb_build_object('points', coalesce(membership.points_balance, 0));
END;
$function$;
REVOKE ALL ON FUNCTION public.join_movie_from_invite(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_movie_from_invite(uuid,text) TO authenticated;

CREATE FUNCTION public.get_engaged_referral_counts(p_campaign_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT jsonb_build_object('joined', count(*), 'qualified', count(qualified_at))
  FROM public.campaign_invite_attributions
  WHERE campaign_id = p_campaign_id AND inviter_id = auth.uid();
$function$;
REVOKE ALL ON FUNCTION public.get_engaged_referral_counts(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_engaged_referral_counts(uuid) TO authenticated;

-- Wrap the existing award transaction so first completions can qualify an invite.
-- The inviter had an active membership before the fan joined. That ordering
-- prevents self/cyclic attribution and keeps all reward locks in one direction.
ALTER FUNCTION public.record_verified_task_activity(uuid,uuid,smallint,text,text,uuid,jsonb)
  RENAME TO apply_verified_task_activity;
REVOKE ALL ON FUNCTION public.apply_verified_task_activity(uuid,uuid,smallint,text,text,uuid,jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.record_verified_task_activity(
  p_mission_id uuid, p_user_id uuid, p_event_type_id smallint, p_event_key text,
  p_entity_type text, p_entity_id uuid, p_metadata jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  result jsonb;
  mission public.missions%ROWTYPE;
  inviter uuid;
  referral_event smallint;
  referral_task uuid;
BEGIN
  result := public.apply_verified_task_activity(p_mission_id,p_user_id,p_event_type_id,p_event_key,p_entity_type,p_entity_id,p_metadata);
  IF jsonb_array_length(coalesce(result -> 'tasksCompleted', '[]'::jsonb)) = 0 THEN RETURN result; END IF;
  SELECT * INTO mission FROM public.missions WHERE id = p_mission_id;
  IF mission.verification_action NOT IN ('recorded_qr_scan','trailer_watch','movie_quiz') THEN RETURN result; END IF;

  UPDATE public.campaign_invite_attributions
  SET qualified_at = now()
  WHERE campaign_id = mission.campaign_id AND fan_id = p_user_id AND qualified_at IS NULL
  RETURNING inviter_id INTO inviter;
  IF NOT FOUND THEN RETURN result; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.campaign_users WHERE campaign_id = mission.campaign_id AND user_id = inviter AND status = 'active') THEN
    RETURN result;
  END IF;

  SELECT id INTO referral_event FROM public.activity_event_types WHERE code = 'engaged_referral_verified';
  FOR referral_task IN
    SELECT id FROM public.missions
    WHERE campaign_id = mission.campaign_id AND verification_action = 'engaged_referral'
      AND progress_mode = 'distinct_entities' AND progress_event_type_id = referral_event AND is_active
      AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at >= now())
    ORDER BY id
  LOOP
    PERFORM public.apply_verified_task_activity(referral_task, inviter, referral_event,
      'engaged-referral:' || referral_task::text || ':' || p_user_id::text,
      'referred_user', p_user_id, jsonb_build_object('qualification_task_id', p_mission_id));
  END LOOP;
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.record_verified_task_activity(uuid,uuid,smallint,text,text,uuid,jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_verified_task_activity(uuid,uuid,smallint,text,text,uuid,jsonb) TO service_role;

COMMIT;
