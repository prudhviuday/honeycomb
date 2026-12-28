BEGIN;

ALTER TABLE public.movies
  ADD COLUMN synopsis text CHECK (length(synopsis) <= 4000),
  ADD COLUMN genre text CHECK (length(genre) <= 120),
  ADD COLUMN directors text[] CHECK (cardinality(directors) <= 12),
  ADD COLUMN cast_names text[] CHECK (cardinality(cast_names) <= 40),
  ADD COLUMN still_urls text[] CHECK (cardinality(still_urls) <= 20);

COMMENT ON COLUMN public.movies.synopsis IS 'Public movie synopsis shown on the fan page. Internal notes are separate.';
COMMENT ON COLUMN public.movies.still_urls IS 'Ordered HTTPS URLs for public film stills, separate from the poster gallery.';

COMMIT;
