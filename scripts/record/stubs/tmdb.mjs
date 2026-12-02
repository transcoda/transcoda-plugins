// A stand-in for TMDB's API, for recording Seerr (scripts/record/services/seerr.mjs). Seerr looks
// every title up on TMDB, and real TMDB answers would put real titles into the fixtures, so the
// recording answers Seerr from this small invented catalogue instead. It runs inside the
// recording's network as `api.themoviedb.org`, over HTTPS with a certificate the recorder made
// and Seerr trusts; nothing reaches the real TMDB.
//
//   node tmdb.mjs <cert.pem> <key.pem>   (listens on 443)
//
// It answers what Seerr asks for a title's page, a request and a search: /3/movie/<id>,
// /3/tv/<id> and /3/search/multi. Anything else is TMDB's own "not found".
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { pathToFileURL } from 'node:url';

export const CATALOGUE = {
  movies: [
    { id: 2000000001, title: 'The Glass Orchard', date: '2021-05-14', language: 'ja' },
    { id: 2000000002, title: 'Marrow Creek', date: '2019-09-20', language: 'en' },
  ],
  tv: [
    {
      id: 2000000003,
      title: 'Marrow Creek',
      date: '2024-01-01',
      language: 'en',
      tvdbId: 2000000002,
    },
    {
      id: 2000000004,
      title: 'The Larchwood Files',
      date: '2024-01-01',
      language: 'ja',
      tvdbId: 2000000001,
    },
  ],
};

const OVERVIEW = 'An invented title for recording tests.';

const common = (t) => ({
  id: t.id,
  adult: false,
  backdrop_path: null,
  poster_path: null,
  genres: [],
  homepage: '',
  original_language: t.language,
  overview: OVERVIEW,
  popularity: 1,
  production_companies: [],
  production_countries: [],
  spoken_languages: [],
  status: 'Released',
  tagline: '',
  vote_average: 0,
  vote_count: 0,
  videos: { results: [] },
  'watch/providers': { results: {} },
});

function movie(m) {
  return {
    ...common(m),
    title: m.title,
    original_title: m.title,
    release_date: m.date,
    budget: 0,
    revenue: 0,
    runtime: 100,
    video: false,
    imdb_id: null,
    belongs_to_collection: null,
    credits: { cast: [], crew: [] },
    external_ids: { imdb_id: null },
    keywords: { keywords: [] },
    release_dates: { results: [] },
  };
}

function tv(t) {
  return {
    ...common(t),
    name: t.title,
    original_name: t.title,
    first_air_date: t.date,
    last_air_date: t.date,
    in_production: false,
    languages: [t.language],
    origin_country: [],
    type: 'Scripted',
    episode_run_time: [30],
    number_of_episodes: 2,
    number_of_seasons: 1,
    created_by: [],
    networks: [],
    last_episode_to_air: null,
    next_episode_to_air: null,
    seasons: [
      {
        id: t.id + 100,
        air_date: t.date,
        episode_count: 2,
        name: 'Season 1',
        overview: '',
        poster_path: null,
        season_number: 1,
      },
    ],
    aggregate_credits: { cast: [] },
    credits: { crew: [] },
    content_ratings: { results: [] },
    keywords: { results: [] },
    external_ids: { tvdb_id: t.tvdbId, imdb_id: null },
  };
}

const hit = (t, mediaType) => ({
  id: t.id,
  media_type: mediaType,
  adult: false,
  backdrop_path: null,
  poster_path: null,
  genre_ids: [],
  original_language: t.language,
  overview: OVERVIEW,
  popularity: 1,
  vote_average: 0,
  vote_count: 0,
  ...(mediaType === 'movie'
    ? { title: t.title, original_title: t.title, release_date: t.date, video: false }
    : { name: t.title, original_name: t.title, first_air_date: t.date, origin_country: [] }),
});

function search(query) {
  const q = query.toLowerCase();
  const results = [
    ...CATALOGUE.movies
      .filter((m) => m.title.toLowerCase().includes(q))
      .map((m) => hit(m, 'movie')),
    ...CATALOGUE.tv.filter((t) => t.title.toLowerCase().includes(q)).map((t) => hit(t, 'tv')),
  ];
  return { page: 1, results, total_pages: 1, total_results: results.length };
}

const NOT_FOUND = {
  success: false,
  status_code: 34,
  status_message: 'The resource you requested could not be found.',
};

/** The answer to one request: `[status, body]`. */
export function answer(path, params) {
  const byId = /^\/3\/(movie|tv)\/(\d+)$/.exec(path);
  if (byId !== null) {
    const id = Number(byId[2]);
    const found =
      byId[1] === 'movie'
        ? CATALOGUE.movies.find((m) => m.id === id)
        : CATALOGUE.tv.find((t) => t.id === id);
    if (found === undefined) return [404, NOT_FOUND];
    return [200, byId[1] === 'movie' ? movie(found) : tv(found)];
  }
  if (path === '/3/search/multi') return [200, search(params.get('query') ?? '')];
  return [404, NOT_FOUND];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [cert, key] = process.argv.slice(2).map((f) => readFileSync(f));
  createServer({ cert, key }, (req, res) => {
    const url = new URL(req.url ?? '/', 'https://api.themoviedb.org');
    const [status, body] = answer(url.pathname, url.searchParams);
    res.writeHead(status, { 'content-type': 'application/json;charset=utf-8' });
    res.end(JSON.stringify(body));
  }).listen(443);
}
