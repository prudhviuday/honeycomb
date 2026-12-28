-- Require every admin-created QR to resolve to one campaign-specific map pin.
-- Scan attribution already reads interaction_sources.location_id, so keep that as
-- the single source of truth rather than duplicating location_id on qr_codes.

drop function if exists public.create_promotion_qr(uuid, text, uuid, uuid, uuid, text);

create or replace function public.create_promotion_qr(
  p_campaign_id uuid,
  p_purpose text,
  p_venue_id uuid default null,
  p_hunt_id uuid default null,
  p_interaction_source_id uuid default null,
  p_source_name text default null,
  p_location_id uuid default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_code text := upper(replace(gen_random_uuid()::text, '-', ''));
  v_source_id uuid := p_interaction_source_id;
  v_source_type text;
  v_source_name text;
  v_location_name text;
  v_venue_id uuid;
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Admin access required to create promotion QR codes.';
  end if;

  if p_purpose not in ('vendor', 'mall', 'hunt_location', 'general') then
    raise exception 'Unsupported QR purpose. Use the friend-invite flow for friend_invite QR codes.';
  end if;

  if not exists (
    select 1 from public.campaigns c
    join public.movies m on m.id = c.movie_id and m.active = true
    where c.id = p_campaign_id and c.active = true
  ) then
    raise exception 'QR codes require an active campaign linked to an active movie.';
  end if;

  select l.name, l.venue_id
    into v_location_name, v_venue_id
  from public.locations l
  where l.id = p_location_id
    and l.campaign_id = p_campaign_id
    and l.is_active = true;

  if not found then
    raise exception 'Choose an active campaign location for every QR code.';
  end if;

  if p_venue_id is not null and p_venue_id is distinct from v_venue_id then
    raise exception 'The selected venue does not match the chosen campaign location.';
  end if;

  if p_purpose = 'hunt_location' and not exists (
    select 1 from public.missions m
    where m.id = p_hunt_id and m.campaign_id = p_campaign_id and m.is_active = true
  ) then
    raise exception 'A hunt-location QR must reference an active mission in the same campaign.';
  end if;

  if v_source_id is not null and not exists (
    select 1 from public.interaction_sources s
    where s.id = v_source_id
      and s.campaign_id = p_campaign_id
      and s.location_id = p_location_id
      and s.is_active = true
  ) then
    raise exception 'The interaction source must be active and belong to the selected campaign location.';
  end if;

  if v_source_id is null then
    v_source_type := case
      when p_purpose in ('vendor', 'mall', 'hunt_location') then 'location'
      else 'generic'
    end;

    insert into public.interaction_sources(
      campaign_id, source_type, name, description, location_id,
      points, reward_entries, metadata
    )
    values (
      p_campaign_id,
      v_source_type,
      coalesce(nullif(trim(p_source_name), ''), v_location_name, 'Movie promotion'),
      'Source created for a location-linked movie QR',
      p_location_id,
      10,
      0,
      jsonb_build_object(
        'qr_purpose', p_purpose,
        'location_id', p_location_id,
        'venue_id', v_venue_id,
        'hunt_id', p_hunt_id
      )
    )
    returning id into v_source_id;
  end if;

  insert into public.qr_codes(
    campaign_id, interaction_source_id, code_hash, public_code,
    qr_type, purpose, venue_id, hunt_id, is_active
  )
  values (
    p_campaign_id, v_source_id, md5(v_code), v_code,
    p_purpose, p_purpose, v_venue_id, p_hunt_id, true
  );

  return v_code;
end;
$function$;

revoke all on function public.create_promotion_qr(uuid, text, uuid, uuid, uuid, text, uuid) from public, anon;
grant execute on function public.create_promotion_qr(uuid, text, uuid, uuid, uuid, text, uuid) to authenticated, service_role;


drop function if exists public.admin_create_friend_invite_qr(uuid, uuid, text);

create or replace function public.admin_create_friend_invite_qr(
  p_campaign_id uuid,
  p_inviter_user_id uuid,
  p_referral_code text default null,
  p_location_id uuid default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_code text := upper(replace(gen_random_uuid()::text, '-', ''));
  v_referral_code text := nullif(trim(p_referral_code), '');
  v_source_id uuid;
  v_location_name text;
  v_venue_id uuid;
begin
  if not public.is_admin() then
    raise exception using errcode = '42501', message = 'Admin access required.';
  end if;

  if p_inviter_user_id is null or not exists (
    select 1 from auth.users u where u.id = p_inviter_user_id
  ) then
    raise exception 'Choose a valid Honeybadger user.';
  end if;

  if not exists (
    select 1 from public.campaigns c
    join public.movies m on m.id = c.movie_id and m.active = true
    where c.id = p_campaign_id and c.active = true
  ) then
    raise exception 'QR codes require an active campaign linked to an active movie.';
  end if;

  select l.name, l.venue_id
    into v_location_name, v_venue_id
  from public.locations l
  where l.id = p_location_id
    and l.campaign_id = p_campaign_id
    and l.is_active = true;

  if not found then
    raise exception 'Choose an active campaign location for every QR code.';
  end if;

  if v_referral_code is null then
    select rc.code into v_referral_code
    from public.referral_codes rc
    where rc.campaign_id = p_campaign_id
      and rc.user_id = p_inviter_user_id
      and rc.is_active = true
    order by rc.created_at
    limit 1;
  end if;

  if v_referral_code is null then
    v_referral_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
    insert into public.referral_codes(campaign_id, user_id, code, is_active)
    values (p_campaign_id, p_inviter_user_id, v_referral_code, true);
  end if;

  select s.id into v_source_id
  from public.interaction_sources s
  where s.campaign_id = p_campaign_id
    and s.source_type = 'referral'
    and s.location_id = p_location_id
    and s.is_active = true
  order by s.created_at
  limit 1;

  if v_source_id is null then
    insert into public.interaction_sources(
      campaign_id, source_type, name, description, location_id,
      points, reward_entries, metadata
    )
    values (
      p_campaign_id,
      'referral',
      'Friend invitation · ' || v_location_name,
      'Admin-created friend invitation QR at a campaign location',
      p_location_id,
      0,
      0,
      jsonb_build_object(
        'created_for', 'admin_friend_invite_qr',
        'location_id', p_location_id,
        'venue_id', v_venue_id
      )
    )
    returning id into v_source_id;
  end if;

  insert into public.qr_codes(
    campaign_id, interaction_source_id, code_hash, public_code,
    qr_type, purpose, venue_id, inviter_user_id, referral_code, is_active
  )
  values (
    p_campaign_id, v_source_id, md5(v_code), v_code,
    'referral', 'friend_invite', v_venue_id, p_inviter_user_id, v_referral_code, true
  );

  return v_code;
end;
$function$;

revoke all on function public.admin_create_friend_invite_qr(uuid, uuid, text, uuid) from public, anon;
grant execute on function public.admin_create_friend_invite_qr(uuid, uuid, text, uuid) to authenticated, service_role;
