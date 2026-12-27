alter table public.locations
  add column if not exists google_place_id text,
  add column if not exists google_maps_url text;

create index if not exists locations_google_place_id_idx
  on public.locations (google_place_id)
  where google_place_id is not null;
