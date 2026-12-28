import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { formatMovieReleaseDate, movieStillUrls, movieTextList } from '../src/modules/campaigns/logic/moviePresentation.ts';

test('movie release dates are calendar dates and reject malformed values', () => {
  assert.equal(formatMovieReleaseDate('2026-02-01'), '1 February 2026');
  assert.equal(formatMovieReleaseDate('2024-02-29'), '29 February 2024');
  assert.equal(formatMovieReleaseDate('2026-02-29'), null);
  assert.equal(formatMovieReleaseDate(null), null);
});

test('ordered cast names and HTTPS stills are cleaned and deduplicated', () => {
  assert.deepEqual(movieTextList([' A ', '', false, 'B', 'A']), ['A', 'B']);
  assert.deepEqual(movieStillUrls(['https://example.com/a.jpg', 'http://example.com/old.jpg',
    'https://name:pass@example.com/private.jpg', 'javascript:alert(1)', ' https://example.com/a.jpg ']),
  ['https://example.com/a.jpg']);
});

test('movie details migration preserves existing films and keeps notes separate', async () => {
  const db = new PGlite();
  try {
    await db.exec("CREATE TABLE public.movies (title text, notes text); INSERT INTO public.movies VALUES ('Film', 'Internal');");
    await db.exec(await readFile(new URL('../supabase/migrations/20261227190000_movie_page_public_details.sql', import.meta.url), 'utf8'));
    assert.deepEqual((await db.query('SELECT title, synopsis, still_urls FROM public.movies')).rows,
      [{ title: 'Film', synopsis: null, still_urls: null }]);
    await db.exec("UPDATE public.movies SET synopsis = 'Public', still_urls = ARRAY['https://example.com/still.jpg'];");
    assert.deepEqual((await db.query('SELECT synopsis, notes, still_urls FROM public.movies')).rows,
      [{ synopsis: 'Public', notes: 'Internal', still_urls: ['https://example.com/still.jpg'] }]);
  } finally { await db.close(); }
});
