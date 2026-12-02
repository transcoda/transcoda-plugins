// Starts a Radarr container (the linuxserver image) with a small seeded library and hands its
// address and its own generated API key to the recorder.
//
// The library: root folder /movies with two invented movies. "The Glass Orchard (2021)"
// (Japanese) has a file on disk; "Marrow Creek (2019)" (English) has none. Radarr only adds a
// movie it can look up on its metadata server, which an invented title is not, so the movies are
// written into Radarr's database while it is stopped; a RescanMovie then imports the file the way
// it would for a real library.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { baseUrl, docker, http, ids, imageRef, remove, run, waitFor } from '../docker.mjs';

const PORT = 7878;

export const LIBRARY = {
  root: '/movies',
  movies: [
    {
      tmdbId: 2000000001,
      title: 'The Glass Orchard',
      year: 2021,
      sortTitle: 'glass orchard',
      cleanTitle: 'theglassorchard',
      originalLanguage: 8, // Japanese
      file: 'The Glass Orchard (2021) WEBDL-1080p.mkv',
    },
    {
      tmdbId: 2000000002,
      title: 'Marrow Creek',
      year: 2019,
      sortTitle: 'marrow creek',
      cleanTitle: 'marrowcreek',
      originalLanguage: 1, // English
      file: null,
    },
  ],
};

const folderOf = (m) => `${m.title} (${m.year})`;

function apiKeyOf(configDir) {
  const xml = readFileSync(join(configDir, 'config.xml'), 'utf8');
  const key = /<ApiKey>([^<]+)<\/ApiKey>/.exec(xml)?.[1];
  if (!key) throw new Error('Radarr wrote no API key yet');
  return key;
}

function seedDatabase(file) {
  const db = new DatabaseSync(file);
  const added = '2026-01-01 00:00:00Z';
  const insertMetadata = db.prepare(
    `INSERT INTO MovieMetadata (TmdbId, ImdbId, Images, Genres, Title, SortTitle, CleanTitle,
       OriginalTitle, CleanOriginalTitle, OriginalLanguage, Status, Runtime, Year, SecondaryYear,
       Ratings, Recommendations, Overview, Popularity, Keywords)
     VALUES (?, '', '[]', '[]', ?, ?, ?, ?, ?, ?, 3, 100, ?, NULL, '{}', '[]', '', 0, '[]')`,
  );
  const insertMovie = db.prepare(
    `INSERT INTO Movies (Path, Monitored, QualityProfileId, Added, Tags, MovieFileId,
       MinimumAvailability, MovieMetadataId)
     VALUES (?, 1, 1, ?, '[]', 0, 3, ?)`,
  );
  for (const m of LIBRARY.movies) {
    const { lastInsertRowid: metadataId } = insertMetadata.run(
      m.tmdbId,
      m.title,
      m.sortTitle,
      m.cleanTitle,
      m.title,
      m.cleanTitle,
      m.originalLanguage,
      m.year,
    );
    insertMovie.run(`${LIBRARY.root}/${folderOf(m)}`, added, metadataId);
  }
  db.close();
}

/**
 * Starts Radarr from `pin` in `workDir`; returns `{ url, apiKey, stop }`. `network`, when set, is a
 * network from `network()` in docker.mjs, where another recording's service reaches it by its hostname.
 */
export async function start({ image, pin, workDir, name, network }) {
  const config = join(workDir, 'config');
  const movies = join(workDir, 'movies');
  mkdirSync(config, { recursive: true });
  for (const m of LIBRARY.movies) {
    const folder = join(movies, folderOf(m));
    mkdirSync(folder, { recursive: true });
    // Radarr imports an existing file in the movie folder without reading it as video.
    if (m.file !== null) writeFileSync(join(folder, m.file), randomBytes(64 * 1024));
  }
  const { uid, gid } = ids();
  const ref = imageRef(image, pin);
  await docker('pull', '-q', ref);
  await run({
    name,
    image: ref,
    hostname: 'radarr',
    network,
    port: PORT,
    env: { PUID: uid, PGID: gid, TZ: 'Etc/UTC' },
    volumes: { [config]: '/config', [movies]: LIBRARY.root },
  });
  const up = async () => {
    const url = await baseUrl(name, PORT);
    await waitFor('Radarr to start', async () => ((await http(`${url}/ping`)) ? url : undefined));
    return url;
  };
  let url = await up();
  const apiKey = await waitFor('Radarr to write its API key', async () => apiKeyOf(config));
  const headers = { 'X-Api-Key': apiKey };
  await http(`${url}/api/v3/rootfolder`, { method: 'POST', headers, body: { path: LIBRARY.root } });

  await docker('stop', '-t', '30', name);
  seedDatabase(join(config, 'radarr.db'));
  await docker('start', name);
  url = await up();

  const seeded = await http(`${url}/api/v3/movie`, { headers });
  for (const m of seeded) {
    const cmd = await http(`${url}/api/v3/command`, {
      method: 'POST',
      headers,
      body: { name: 'RescanMovie', movieId: m.id },
    });
    await waitFor(`the rescan of ${m.title}`, async () => {
      const now = await http(`${url}/api/v3/command/${cmd.id}`, { headers });
      if (now.status === 'failed') throw new Error(`rescan of ${m.title} failed`);
      return now.status === 'completed' ? true : undefined;
    });
  }
  const expected = LIBRARY.movies.filter((m) => m.file !== null).length;
  let files = 0;
  for (const m of seeded) {
    files += (await http(`${url}/api/v3/moviefile?movieId=${m.id}`, { headers })).length;
  }
  if (files !== expected) throw new Error(`Radarr imported ${files} movie files, not ${expected}`);
  return { url, apiKey, stop: () => remove(name) };
}
