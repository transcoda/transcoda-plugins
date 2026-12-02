import assert from 'node:assert/strict';
import { it } from 'node:test';
import { answer, CATALOGUE } from './stubs/tmdb.mjs';

const params = (q = {}) => new URLSearchParams(q);

it('the TMDB stand-in answers a movie and a show from its catalogue', () => {
  const [movieStatus, movie] = answer('/3/movie/2000000001', params());
  assert.equal(movieStatus, 200);
  assert.equal(movie.title, 'The Glass Orchard');
  assert.equal(movie.release_date, '2021-05-14');
  const [tvStatus, tv] = answer('/3/tv/2000000004', params());
  assert.equal(tvStatus, 200);
  assert.equal(tv.name, 'The Larchwood Files');
  assert.equal(tv.external_ids.tvdb_id, 2000000001);
});

it('the TMDB stand-in searches movies and shows by title', () => {
  const [, found] = answer('/3/search/multi', params({ query: 'marrow creek', page: '1' }));
  assert.deepEqual(
    found.results.map((r) => [r.media_type, r.id]),
    [
      ['movie', 2000000002],
      ['tv', 2000000003],
    ],
  );
  const [, none] = answer('/3/search/multi', params({ query: 'nothing like it' }));
  assert.equal(none.total_results, 0);
});

it('the TMDB stand-in answers anything else with TMDB not found', () => {
  assert.equal(answer('/3/movie/2000000099', params())[0], 404);
  assert.equal(answer('/3/tv/2000000001', params())[0], 404);
  assert.equal(answer('/3/configuration', params())[0], 404);
});

it('the TMDB stand-in has invented ids only', () => {
  for (const t of [...CATALOGUE.movies, ...CATALOGUE.tv]) assert.ok(t.id >= 2000000000);
});
