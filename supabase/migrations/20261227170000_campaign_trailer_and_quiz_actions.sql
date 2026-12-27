BEGIN;

CREATE FUNCTION public.run_campaign_activity(p_task_id uuid, p_action text, p_payload jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  fan uuid := auth.uid();
  task public.missions%ROWTYPE;
  quiz public.campaign_quiz_settings%ROWTYPE;
  state public.campaign_activity_sessions%ROWTYPE;
  event_id smallint;
  current_video_url text;
  threshold integer;
  safe_questions jsonb;
  question jsonb;
  answer jsonb;
  ordinal integer;
  score integer := 0;
  attempt uuid;
  position_value numeric;
  elapsed numeric;
  tick_time timestamptz := clock_timestamp();
  result jsonb;
BEGIN
  IF fan IS NULL THEN RAISE EXCEPTION 'Sign in to continue.' USING ERRCODE = '42501'; END IF;
  IF octet_length(p_payload::text) > 8192 OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid activity submission.';
  END IF;
  SELECT * INTO task FROM public.missions
  WHERE id = p_task_id AND is_active AND target_value = 1
    AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at >= now())
    AND verification_action IN ('trailer_watch','movie_quiz')
  FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This movie activity is unavailable.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.campaign_users cu
    WHERE cu.campaign_id = task.campaign_id AND cu.user_id = fan AND cu.status = 'active') THEN
    RAISE EXCEPTION 'Join the movie campaign to start this activity.' USING ERRCODE = '42501';
  END IF;
  SELECT m.trailer_url INTO current_video_url FROM public.campaigns c
  JOIN public.movies m ON m.id = c.movie_id AND m.active
  WHERE c.id = task.campaign_id AND c.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'This movie campaign is unavailable.'; END IF;

  SELECT id INTO event_id FROM public.activity_event_types WHERE code =
    CASE task.verification_action WHEN 'trailer_watch' THEN 'trailer_watch_verified' ELSE 'quiz_submission_verified' END;
  IF event_id IS NULL OR task.progress_event_type_id IS DISTINCT FROM event_id THEN
    RAISE EXCEPTION 'This activity needs its matching verification category.';
  END IF;
  IF task.verification_action = 'trailer_watch' THEN
    IF coalesce(current_video_url, '') !~* '^https://[^/@?#[:space:]]+(/[^?#[:space:]]*)[.](mp4|webm|ogg)([?#].*)?$' THEN
      RAISE EXCEPTION 'This trailer has no supported in-app video file for watch credit.';
    END IF;
    IF coalesce(task.verification_config ->> 'watch_seconds', '30') !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'The trailer watch duration is invalid.';
    END IF;
    threshold := (coalesce(task.verification_config ->> 'watch_seconds', '30'))::integer;
    IF threshold NOT BETWEEN 10 AND 600 THEN RAISE EXCEPTION 'The trailer watch duration must be 10 to 600 seconds.'; END IF;
  ELSE
    SELECT * INTO quiz FROM public.campaign_quiz_settings WHERE task_id = p_task_id FOR SHARE;
    IF NOT FOUND OR quiz.min_correct > jsonb_array_length(quiz.questions) THEN
      RAISE EXCEPTION 'This quiz has not been configured.';
    END IF;
    SELECT jsonb_agg(jsonb_build_object('prompt', q -> 'prompt', 'options', q -> 'options') ORDER BY n)
    INTO safe_questions FROM jsonb_array_elements(quiz.questions) WITH ORDINALITY AS questions(q, n);
  END IF;

  INSERT INTO public.campaign_activity_sessions(task_id,user_id) VALUES (p_task_id,fan)
  ON CONFLICT (task_id,user_id) DO NOTHING;
  SELECT * INTO state FROM public.campaign_activity_sessions
  WHERE task_id = p_task_id AND user_id = fan FOR UPDATE;
  IF task.verification_action = 'trailer_watch' AND NOT state.completed
     AND state.video_url IS DISTINCT FROM current_video_url THEN
    UPDATE public.campaign_activity_sessions SET video_url = current_video_url, position = 0, watched = 0, last_tick = NULL
    WHERE task_id = p_task_id AND user_id = fan RETURNING * INTO state;
  END IF;

  IF p_action = 'open' THEN
    RETURN jsonb_build_object('kind',task.verification_action,'title',task.name,'completed',state.completed,
      'videoUrl',CASE WHEN task.verification_action = 'trailer_watch' THEN current_video_url END,
      'threshold',threshold,'position',state.position,'watched',state.watched,
      'questions',safe_questions,'attemptsLeft',quiz.max_attempts - state.attempts);
  END IF;
  IF state.completed AND task.verification_action = 'trailer_watch' THEN RETURN state.last_result; END IF;

  IF task.verification_action = 'trailer_watch' THEN
    IF p_action = 'start' THEN
      UPDATE public.campaign_activity_sessions SET last_tick = tick_time WHERE task_id = p_task_id AND user_id = fan;
      RETURN jsonb_build_object('position',state.position,'watched',state.watched,'completed',false);
    END IF;
    IF p_action <> 'tick' OR coalesce(p_payload ->> 'position', '') !~ '^[0-9]{1,5}([.][0-9]{1,3})?$' THEN
      RAISE EXCEPTION 'Invalid trailer playback checkpoint.';
    END IF;
    position_value := (p_payload ->> 'position')::numeric;
    elapsed := extract(epoch FROM tick_time - state.last_tick);
    IF elapsed IS NULL OR elapsed < 0.3 OR elapsed > 15 OR position_value <= state.position
       OR position_value - state.position > elapsed + 0.75 THEN
      RETURN jsonb_build_object('position',state.position,'watched',state.watched,'completed',false,'resync',true);
    END IF;
    state.watched := state.watched + least(elapsed, position_value - state.position);
    UPDATE public.campaign_activity_sessions SET position = position_value, watched = state.watched, last_tick = tick_time
    WHERE task_id = p_task_id AND user_id = fan;
    IF state.watched < threshold THEN
      RETURN jsonb_build_object('position',position_value,'watched',state.watched,'completed',false);
    END IF;
  ELSE
    IF p_action <> 'submit' OR jsonb_typeof(p_payload -> 'answers') IS DISTINCT FROM 'array'
        OR jsonb_array_length(p_payload -> 'answers') <> jsonb_array_length(quiz.questions)
        OR coalesce(p_payload ->> 'attempt_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'Answer every quiz question before submitting.';
    END IF;
    attempt := (p_payload ->> 'attempt_id')::uuid;
    SELECT qa.result INTO result FROM public.campaign_quiz_attempts qa
    WHERE qa.task_id = p_task_id AND qa.user_id = fan AND qa.attempt_id = attempt;
    IF FOUND THEN RETURN result; END IF;
    IF state.completed THEN RETURN state.last_result; END IF;
    IF state.attempts >= quiz.max_attempts THEN RAISE EXCEPTION 'No quiz attempts remain.'; END IF;
    FOR question, ordinal IN SELECT q, n::integer FROM jsonb_array_elements(quiz.questions) WITH ORDINALITY AS qs(q,n)
    LOOP
      answer := (p_payload -> 'answers') -> (ordinal - 1);
      IF jsonb_typeof(answer) IS DISTINCT FROM 'number' OR answer::text !~ '^[0-7]$'
         OR jsonb_typeof(question -> 'options') IS DISTINCT FROM 'array'
         OR (answer::text)::integer >= jsonb_array_length(question -> 'options') THEN
        RAISE EXCEPTION 'A selected answer is invalid.';
      END IF;
      IF answer = question -> 'correct_option' THEN score := score + 1; END IF;
    END LOOP;
    state.attempts := state.attempts + 1;
    result := jsonb_build_object('completed',false,'score',score,'attemptsLeft',quiz.max_attempts - state.attempts);
    UPDATE public.campaign_activity_sessions SET attempts = state.attempts, last_result = result
    WHERE task_id = p_task_id AND user_id = fan;
    IF score < quiz.min_correct THEN
      INSERT INTO public.campaign_quiz_attempts VALUES (p_task_id,fan,attempt,result);
      RETURN result;
    END IF;
  END IF;

  result := public.record_verified_task_activity(p_task_id, fan, event_id,
    'campaign-activity:' || p_task_id::text || ':' || fan::text, 'mission', p_task_id)
    || jsonb_build_object('watched',state.watched,'score',CASE WHEN task.verification_action = 'movie_quiz' THEN score END);
  UPDATE public.campaign_activity_sessions SET completed = true, last_result = result
  WHERE task_id = p_task_id AND user_id = fan;
  IF attempt IS NOT NULL THEN INSERT INTO public.campaign_quiz_attempts VALUES (p_task_id,fan,attempt,result); END IF;
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION public.run_campaign_activity(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_campaign_activity(uuid,text,jsonb) TO authenticated;

CREATE FUNCTION public.save_movie_quiz_task(p_task_id uuid, p_task jsonb, p_quiz jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path = ''
AS $function$
DECLARE
  task public.missions%ROWTYPE := jsonb_populate_record(NULL::public.missions, p_task);
  settings public.campaign_quiz_settings%ROWTYPE := jsonb_populate_record(NULL::public.campaign_quiz_settings, p_quiz);
  q jsonb;
  saved uuid;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'Administrator access required.' USING ERRCODE = '42501'; END IF;
  IF task.verification_action IS DISTINCT FROM 'movie_quiz' OR task.target_value IS DISTINCT FROM 1
     OR NOT EXISTS (SELECT 1 FROM public.activity_event_types WHERE id = task.progress_event_type_id AND code = 'quiz_submission_verified') THEN
    RAISE EXCEPTION 'Choose the movie quiz verifier, quiz activity category and target 1.';
  END IF;
  IF octet_length(p_quiz::text) > 32000 OR jsonb_typeof(settings.questions) IS DISTINCT FROM 'array'
    OR jsonb_array_length(settings.questions) NOT BETWEEN 1 AND 20
    OR settings.min_correct IS NULL OR settings.min_correct NOT BETWEEN 0 AND jsonb_array_length(settings.questions)
    OR settings.max_attempts IS NULL OR settings.max_attempts NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Set one to twenty questions, a valid pass score and one to five attempts.';
  END IF;
  FOR q IN SELECT value FROM jsonb_array_elements(settings.questions)
  LOOP
    IF jsonb_typeof(q -> 'prompt') IS DISTINCT FROM 'string' OR length(trim(q ->> 'prompt')) NOT BETWEEN 1 AND 300
       OR jsonb_typeof(q -> 'options') IS DISTINCT FROM 'array' OR jsonb_array_length(q -> 'options') NOT BETWEEN 2 AND 8
       OR jsonb_typeof(q -> 'correct_option') IS DISTINCT FROM 'number' OR (q ->> 'correct_option') !~ '^[0-7]$'
       OR (q ->> 'correct_option')::integer >= jsonb_array_length(q -> 'options')
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(q -> 'options') AS o(value)
                  WHERE jsonb_typeof(o.value) <> 'string' OR length(trim(o.value #>> '{}')) NOT BETWEEN 1 AND 200) THEN
      RAISE EXCEPTION 'Each question needs a prompt, two to eight text choices and a valid zero-based correct option.';
    END IF;
  END LOOP;
  IF p_task_id IS NULL THEN
    INSERT INTO public.missions (campaign_id,name,description,mission_type,target_value,reward_points,reward_entries,
      starts_at,ends_at,is_active,progress_event_type_id,progress_mode,verification_action,verification_config,ui_component,ui_config)
    VALUES (task.campaign_id,task.name,task.description,task.mission_type,1,task.reward_points,task.reward_entries,
      task.starts_at,task.ends_at,true,task.progress_event_type_id,task.progress_mode,'movie_quiz','{}','movie_quiz',task.ui_config)
    RETURNING id INTO saved;
  ELSE
    UPDATE public.missions SET campaign_id = task.campaign_id, name = task.name, description = task.description,
      mission_type = task.mission_type, target_value = 1, reward_points = task.reward_points, reward_entries = task.reward_entries,
      starts_at = task.starts_at, ends_at = task.ends_at, progress_event_type_id = task.progress_event_type_id,
      progress_mode = task.progress_mode, verification_config = '{}', ui_component = 'movie_quiz', ui_config = task.ui_config
    WHERE id = p_task_id AND verification_action = 'movie_quiz' RETURNING id INTO saved;
  END IF;
  IF saved IS NULL THEN RAISE EXCEPTION 'The movie quiz task could not be saved.'; END IF;
  INSERT INTO public.campaign_quiz_settings(task_id,questions,min_correct,max_attempts)
  VALUES (saved,settings.questions,settings.min_correct,settings.max_attempts)
  ON CONFLICT (task_id) DO UPDATE SET questions = excluded.questions, min_correct = excluded.min_correct, max_attempts = excluded.max_attempts;
  RETURN saved;
END;
$function$;
REVOKE ALL ON FUNCTION public.save_movie_quiz_task(uuid,jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_movie_quiz_task(uuid,jsonb,jsonb) TO authenticated;

COMMIT;
